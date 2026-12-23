/**
 * Safe Client-Side Google AI Studio / Vertex AI Gemini Client (BYOK)
 * - Stores API key strictly in the user's own browser localStorage (never committed to GitHub).
 * - Supports both Google AI Studio keys (AIza...) and Vertex AI Express keys (AQ....).
 * - Powers Academic Translation (LaTeX + Citations + Tables + Glossary), AI Summary, and Term Lookup.
 */

import { suggestTerms, mergeGlossary } from './vocab.mjs';
import { glossaryForText, pickNameSample, buildNamesPrompt, namesToGlossary, lockedBlocksText } from './glossary-tools.mjs';
import { suggestGlossarySoon } from './wikimedia.mjs';
import {
  LANGUAGES_19,
  getStyleGuideForLanguage,
  maskAcademicPlaceholders,
  restoreAcademicPlaceholders
} from './rosettex-pipeline.js';
import { checkTranslation, blockingIssues, issueNote, GRAMMAR_FIDELITY, getDomainStyleNote, getSourceLangNote } from './translation-checks.mjs';
import { DOMAIN_NAMES } from './domains.js';

const KEY_STORAGE = 'ppp_gemini_api_key';
const MODEL_STORAGE = 'ppp_gemini_model';

const LANG_NAMES = {
  auto: 'Auto-detect source language',
  ...Object.fromEntries(LANGUAGES_19.map((l) => [l.code, l.label]))
};

const TONE_INSTRUCTIONS = {
  formal: 'Formal Academic style: rigorous, scholarly, precise domain terminology suitable for peer-reviewed journals.',
  concise: 'Concise Abstract style: compact, high information density, removing filler words while preserving every finding and metric.',
  accessible: 'Accessible Academic style: clear, intuitive explanation for readers entering the field while keeping technical accuracy.'
};

export function getSavedApiKey() {
  try {
    return (localStorage.getItem(KEY_STORAGE) || localStorage.getItem('scholarlingo_gemini_api_key') || '').trim();
  } catch {
    return '';
  }
}

export function saveApiKey(key) {
  try {
    const clean = (key || '').trim();
    if (clean) localStorage.setItem(KEY_STORAGE, clean);
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    // ignore
  }
}

export function getSavedModel() {
  try {
    return localStorage.getItem(MODEL_STORAGE) || 'gemini-2.5-flash';
  } catch {
    return 'gemini-2.5-flash';
  }
}

export function saveModel(model) {
  try {
    if (model) localStorage.setItem(MODEL_STORAGE, model);
  } catch {
    // ignore
  }
}

export function hasConfiguredApiKey() {
  return Boolean(getSavedApiKey());
}

function getEndpointCandidates(apiKey, model) {
  const m = encodeURIComponent(model || 'gemini-2.5-flash');
  const k = encodeURIComponent(apiKey);
  const aiStudio = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`;
  const vertexExpress = `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`;

  if (apiKey.startsWith('AQ.')) {
    return [vertexExpress, aiStudio];
  }
  return [aiStudio, vertexExpress];
}

function extractJsonText(rawText) {
  const trimmed = String(rawText || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

// ---- Rate-limit protection (free tier ≈ few requests/min): one request gate, no stacked retries, quota cooldown ----
const RETIRED_MODELS = new Set(['gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-flash', 'gemini-1.5-pro']);
const deadEndpoints = new Map(); // url-host -> until (403 API disabled / 404 not found: stop retrying that host)
let nextSlotAt = 0;
let minGapMs = 1200;
const FREE_TIER_GAP_MS = 6500; // free tier ≈ 10 requests/min: once we see a 429, pace to that for the rest of the session
/** Set when a translation call ran into the Gemini quota: the caller reads it to warn the user instead of silently showing source text */
export const geminiRunState = { quotaHit: false };
let quotaBlockedUntil = 0;
let quotaBlockedIsDaily = false;

async function waitForSlot() {
  const now = Date.now();
  const start = Math.max(now, nextSlotAt);
  nextSlotAt = start + minGapMs;
  if (start > now) await new Promise((r) => setTimeout(r, start - now));
}

function quotaError(msg, retryMs) {
  const err = new Error(msg || 'Đã hết hạn mức Gemini (429). Vui lòng chờ ít phút hoặc nâng gói.');
  err.status = 429;
  err.quota = true;
  err.retryAfterMs = retryMs;
  return err;
}

export function isQuotaError(err) {
  return Boolean(err && (err.quota || err.status === 429));
}

async function callGemini(prompt, { expectJson = true, apiKeyOverride = null, modelOverride = null, images = [] } = {}) {
  const apiKey = (apiKeyOverride ?? getSavedApiKey()).trim();
  if (!apiKey) throw new Error('Chưa cấu hình Google AI Studio API Key.');

  if (Date.now() < quotaBlockedUntil) {
    // Daily quota: fail fast. Per-minute limit: wait the cooldown out so no text is skipped.
    if (quotaBlockedIsDaily) throw quotaError(undefined, quotaBlockedUntil - Date.now());
    await new Promise((r) => setTimeout(r, quotaBlockedUntil - Date.now()));
  }

  let model = modelOverride || getSavedModel();
  if (RETIRED_MODELS.has(model)) model = 'gemini-2.5-flash'; // retired models only return 404

  const baseGenConfig = {
    temperature: 0.1,
    maxOutputTokens: 8192,
    ...(expectJson ? { responseMimeType: 'application/json' } : {})
  };
  const supportsThinking = /2\.5/i.test(model);
  const body = (generationConfig) =>
    JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [...images.map((im) => ({ inline_data: { mime_type: im.mime, data: im.data } })), { text: prompt }]
        }
      ],
      generationConfig
    });

  let lastError = null;
  let rateLimitWaits = 0;
  for (const url of getEndpointCandidates(apiKey, model)) {
    const host = new URL(url).host;
    if ((deadEndpoints.get(host) || 0) > Date.now()) continue;

    // Thinking off first (faster/cheaper); only a 400 falls back to the plain config on the SAME endpoint
    const configs = supportsThinking ? [{ ...baseGenConfig, thinkingConfig: { thinkingBudget: 0 } }, baseGenConfig] : [baseGenConfig];
    for (let ci = 0; ci < configs.length; ci++) {
      const generationConfig = configs[ci];
      await waitForSlot();
      let res;
      let data = {};
      try {
        res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(generationConfig) });
        data = await res.json().catch(() => ({}));
      } catch (err) {
        lastError = err; // network error: try the next endpoint, never loop on the same one
        break;
      }

      if (res.ok) {
        const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        if (!text) {
          lastError = new Error('Mô hình không trả về nội dung.');
          break;
        }
        minGapMs = Math.max(1200, minGapMs * 0.9); // recover speed after a clean success
        return expectJson ? extractJsonText(text) : text.trim();
      }

      const msg = data?.error?.message || `HTTP ${res.status}`;
      lastError = new Error(msg);
      lastError.status = res.status;
      if (res.status === 429) {
        const isDaily = /PerDay|per day|daily/i.test(JSON.stringify(data?.error || msg));
        minGapMs = Math.max(minGapMs, FREE_TIER_GAP_MS);
        const hintMs = Number((String(JSON.stringify(data?.error || msg)).match(/retry(?: in|Delay"?:?\s*")\s*"?([\d.]+)s/i) || [])[1]) * 1000;
        // Daily quota (or a very long wait) will not clear soon: stop and tell the user.
        // Per-minute limit: WAIT for the window to reopen and retry THIS request, so no text is left untranslated.
        if (isDaily || (hintMs && hintMs > 90000) || rateLimitWaits >= 4) {
          quotaBlockedIsDaily = isDaily;
          quotaBlockedUntil = Date.now() + (isDaily ? 10 * 60 * 1000 : 60000);
          throw quotaError(isDaily ? 'Đã hết hạn mức Gemini trong ngày (gói miễn phí). Hãy thử lại vào ngày mai hoặc bật thanh toán.' : msg, quotaBlockedUntil - Date.now());
        }
        rateLimitWaits += 1;
        await new Promise((r) => setTimeout(r, Math.min(Math.max(hintMs || 0, 15000), 70000)));
        ci -= 1; // retry the very same config
        continue;
      }
      if (res.status === 403 || res.status === 404) {
        deadEndpoints.set(host, Date.now() + 10 * 60 * 1000); // API disabled / model gone: skip this host for 10 min
        break;
      }
      if (res.status === 400 && generationConfig.thinkingConfig) continue;
      break;
    }
  }

  throw lastError || new Error('Không thể kết nối tới Google Gemini API.');
}

/**
 * Gemini Vision OCR for raster figures (photos / scans / screenshots whose text is baked into pixels).
 * Returns labels with normalized boxes: [{ text, box: [ymin, xmin, ymax, xmax] (0-1000), lines, bold }]
 */
export async function ocrFigureWithGemini(imageDataUrl) {
  const m = String(imageDataUrl || '').match(/^data:(image\/[a-z+.-]+);base64,(.+)$/i);
  if (!m) return [];
  const prompt = [
    'You are an OCR engine for figures in academic papers (charts, diagrams, screenshots, scanned pages).',
    'Find EVERY piece of readable text in the image: titles, axis names, legends, node/box labels, annotations, callouts, table cells.',
    'Return ONLY a JSON array. Each item: {"text": string, "box_2d": [ymin, xmin, ymax, xmax], "lines": number, "bold": boolean}.',
    'Rules:',
    '- box_2d is a TIGHT box around that label, coordinates normalized to 0-1000 (top-left origin).',
    '- A label that wraps over several lines is ONE item (join its words with single spaces) and "lines" is its line count.',
    '- Copy the text EXACTLY as printed, in its original language. Do not translate, correct or invent text.',
    '- Skip pure numbers, tick values and decorative symbols. Skip text you cannot read confidently.',
    '- Skip logos, organization / brand wordmarks, watermarks, signatures and page furniture. They must never be translated.',
    '- If there is no text, return [].'
  ].join('\n');
  const raw = await callGemini(prompt, { images: [{ mime: m[1], data: m[2] }] });
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  return arr
    .map((it) => (it && Array.isArray(it.box_2d) && Array.isArray(it.box_2d[0]) ? { ...it, box_2d: it.box_2d[0] } : it)) // tolerate [[y0,x0,y1,x1]]
    .filter((it) => it && typeof it.text === 'string' && it.text.trim() && Array.isArray(it.box_2d) && it.box_2d.length === 4)
    .map((it) => ({
      text: it.text.replace(/\s+/g, ' ').trim(),
      box: it.box_2d.map((v) => Math.max(0, Math.min(1000, Number(v) || 0))),
      lines: Math.max(1, Math.round(Number(it.lines) || 1)),
      bold: Boolean(it.bold)
    }));
}

const PAGE_OCR_PROMPT = "You are an OCR engine for scanned pages of documents and academic papers.\nRead the WHOLE page and return its text as blocks in natural reading order (multi-column pages: finish the left column before the right one).\nReturn ONLY a JSON object: {\"blocks\": [{\"type\": \"title\"|\"heading\"|\"paragraph\"|\"list\"|\"caption\"|\"table\"|\"reference\", \"text\": string}]}.\nRules:\n- One block per paragraph / heading / list item / caption. Join the lines of a paragraph with single spaces and join words hyphenated across lines.\n- A \"table\" block holds the table as plain text, one row per line, cells separated by \" | \".\n- Copy the text EXACTLY as printed, in its original language. Do not translate, correct, summarise or invent text.\n- Write inline formulas as $...$ LaTeX; a displayed equation is its own paragraph block written as $$...$$.\n- Skip running headers, running footers, page numbers, watermarks, logos and stamps.\n- Skip text you cannot read confidently. If the page has no text, return {\"blocks\": []}.";

/** Gemini Vision OCR of one scanned page with the user's own key. Returns [{ type, text }] in reading order. */
export async function ocrPageWithGemini(imageDataUrl) {
  const m = String(imageDataUrl || '').match(/^data:(image\/[a-z+.-]+);base64,(.+)$/i);
  if (!m) return [];
  const raw = await callGemini(PAGE_OCR_PROMPT, { images: [{ mime: m[1], data: m[2] }] });
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.blocks) ? raw.blocks : [];
  const ok = new Set(['title', 'heading', 'paragraph', 'list', 'caption', 'table', 'reference']);
  return arr
    .filter((b) => b && typeof b.text === 'string' && b.text.trim())
    .map((b) => ({ type: ok.has(b.type) ? b.type : 'paragraph', text: b.type === 'table' ? b.text.trim() : b.text.replace(/\s+/g, ' ').trim() }));
}

function buildMathPrompt(items) {
  const lines = items.map((it, i) => {
    const hint = String(it.hint || '').replace(/\s+/g, ' ').slice(0, 700);
    return `Image ${i + 1}: kind=${it.kind === 'display' ? 'display' : 'text'}${hint ? '; PDF text layer (may be wrong or have missing symbols): ' + JSON.stringify(hint) : ''}`;
  });
  return [
    'You transcribe mathematics from page crops of academic papers. The images are given in order, Image 1 first.',
    ...lines,
    'Return ONLY JSON: {"items": [{"n": 1, "latex": "..."}, {"n": 2, "text": "..."}]} with one entry per image.',
    'kind=display: the image is ONE displayed equation (it may end with its number in parentheses). Put the equation in "latex" as LaTeX that KaTeX can render.',
    '  - Do NOT include the equation number, \\tag, \\label or \\begin{equation}. Several lines: \\begin{aligned} ... \\end{aligned}. Cases: \\begin{cases}.',
    '  - Use \\mathcal, \\mathbb, \\hat, \\left( \\right), \\text{...} for words. Copy exactly what is printed: never simplify, complete, correct or rename symbols.',
    'kind=text: the image is a paragraph of prose containing inline formulas. Put the full paragraph in "text", exactly as printed and in reading order, wrapping EVERY inline formula or symbol in $...$ with LaTeX. Join hyphenated line breaks. Keep citations such as [12] as they are. Do not translate.',
    'If an image is unreadable, return an empty string for it. Never invent content.'
  ].join('\n');
}

/**
 * Transcribe equation crops (kind=display -> latex) and damaged paragraphs (kind=text -> text) with Gemini Vision.
 * items: [{ id, kind, imageUrl, hint }]; returns [{ n, latex?, text? }] (n is 1-based, in item order).
 */
export async function transcribeMathWithGemini(items) {
  const images = [];
  for (const it of items) {
    const m = String(it.imageUrl || '').match(/^data:(image\/[a-z+.-]+);base64,(.+)$/i);
    if (!m) return [];
    images.push({ mime: m[1], data: m[2] });
  }
  const raw = await callGemini(buildMathPrompt(items), { images });
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  return arr.filter((r) => r && Number.isFinite(Number(r.n)));
}

export async function testGeminiConnection(apiKey, model) {
  const reply = await callGemini('Reply with the single word: OK', {
    expectJson: false,
    apiKeyOverride: apiKey,
    modelOverride: model
  });
  return { ok: true, reply };
}

/**
 * Document-wide proper-name pass with the user's own key (the server has its own copy for the shared key):
 * one call fixes the target spelling of every person / place / organization. Returns glossary entries, [] on any trouble.
 */
export async function extractNamesWithGemini(blocks, { sourceLang = 'auto', targetLang = 'vi' } = {}) {
  try {
    const sample = pickNameSample(blocks);
    if (sample.length < 400) return [];
    const prompt = buildNamesPrompt(sample, {
      sourceName: sourceLang && sourceLang !== 'auto' ? LANG_NAMES[sourceLang] || sourceLang : '',
      targetName: LANG_NAMES[targetLang] || targetLang
    });
    const raw = await callGemini(prompt, { expectJson: true });
    return namesToGlossary(raw, sample, lockedBlocksText(blocks));
  } catch {
    return [];
  }
}

export async function translateBlocksWithGemini(blocks, { sourceLang = 'auto', targetLang = 'vi', domain = 'cs-ai', tone = 'formal', glossary = [] }) {
  const isPureId = (s) => /^(ISSN:|DOI:|Journal Homepage:|https?:\/\/|www\.|E-?mail:)/i.test(String(s || '').trim());
  const isSkipped = (b) =>
    b.type === 'math' ||
    b.type === 'figure' ||
    b.type === 'table' ||
    b.type === 'masthead' ||
    b.type === 'authors' || b.type === 'pagenote' ||
    (b.type === 'meta' && isPureId(b.source)) ||
    typeof b.source !== 'string' ||
    !b.source.trim();
  const translatable = blocks.filter((b) => !isSkipped(b));
  if (translatable.length === 0) return blocks;

  // Domain term hints from the vocabulary lists (only the terms that actually occur in this call)
  const termHints = await suggestTerms(translatable.map((b) => b.source).join('\n'), domain, sourceLang, targetLang);
  // Wikipedia: terms that have an article in both languages (best effort, short timeout)
  const joinedSource = translatable.map((b) => b.source).join('\n');
  const wikiSl = sourceLang && sourceLang !== 'auto' ? sourceLang : /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff]/.test(joinedSource) ? '' : 'en';
  const takenTerms = new Set([...(glossary || []), ...termHints].map((g) => String(g.source || '').toLowerCase()));
  const wikiTerms = wikiSl ? (await suggestGlossarySoon(joinedSource, wikiSl, targetLang).catch(() => [])).filter((h) => !takenTerms.has(h.source)) : [];
  const fullGlossary = mergeGlossary(glossary, [...termHints, ...wikiTerms]);
  // Only the entries whose term occurs in the chunk being translated go into its prompt
  const glossaryRulesFor = (chunkBlocks) =>
    glossaryForText(fullGlossary, chunkBlocks.map((b) => b.source).join('\n'))
      .map((g) =>
        g.mode === 'keep'
          ? `- "${g.source}" => KEEP EXACTLY "${g.source}"`
          : g.mode === 'prefer'
            ? `- "${g.source}" => PREFERRED "${g.target}" (domain term list: use it when it fits the context, otherwise translate naturally)`
            : `- "${g.source}" => TRANSLATE FIXED AS "${g.target}"`
      )
      .join('\n');

  const translatedMap = new Map();
  const styleGuide = getStyleGuideForLanguage(targetLang);

  const buildChunks = (list, maxBlocks, maxChars) => {
    const chunks = [];
    let cur = [];
    let curChars = 0;
    for (const b of list) {
      const len = String(b.source || '').length;
      if (cur.length > 0 && (cur.length >= maxBlocks || curChars + len > maxChars)) {
        chunks.push(cur);
        cur = [];
        curChars = 0;
      }
      cur.push(b);
      curChars += len;
    }
    if (cur.length > 0) chunks.push(cur);
    return chunks;
  };

  const viGuess = (() => {
    const all = joinedSource;
    return (all.match(/[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/gi) || []).length > all.length / 40 ? 'vi' : 'auto';
  })();
  const translateChunkList = async (list, maxBlocks, maxChars, strictRetry = false) => {
    const chunks = buildChunks(list, maxBlocks, maxChars);
    for (const rawChunk of chunks) {
      const maskLookup = new Map();
      const maskedChunk = rawChunk.map((b) => {
        const { masked, map } = maskAcademicPlaceholders(b.source);
        maskLookup.set(b.id, map);
        return b.note ? { id: b.id, type: b.type, source: masked, fix: b.note } : { id: b.id, type: b.type, source: masked };
      });

      const prompt = [
        'You are an expert scientific paper translator (RosetTeX-grade layout & notation fidelity).',
        `Source language: ${LANG_NAMES[sourceLang] || sourceLang}.`,
        `Target language: ${LANG_NAMES[targetLang] || targetLang}.`,
        `Academic field: ${DOMAIN_NAMES[domain] || domain}.`,
        `Style & Tone: ${TONE_INSTRUCTIONS[tone] || TONE_INSTRUCTIONS.formal}`,
        `Language-specific academic style guide: ${styleGuide}`,
        getDomainStyleNote(domain) ? `Field conventions: ${getDomainStyleNote(domain)}` : '',
        getSourceLangNote(sourceLang === 'auto' ? viGuess : sourceLang, targetLang),
        GRAMMAR_FIDELITY,
        strictRetry
          ? 'URGENT RETRY: Translate 100% of EVERY SINGLE sentence and heading below completely — leave ZERO untranslated sentences!'
          : '',
        '',
        'STRICT ISOLATION & LAYOUT RULES:',
        '1. Translate 100% of EVERY input item and EVERY sentence inside each item (including short headings like "Abstract", "Keywords", "1. Introduction", "References", captions, bullets, affiliations & notes).',
        '2. Every token wrapped in ⟦...⟧ (such as ⟦MATH_1⟧, ⟦DMATH_2⟧, ⟦CITE_3⟧, ⟦REF_4⟧, ⟦URL_5⟧) is a protected placeholder. Keep EVERY ⟦...⟧ token 100% verbatim in the exact grammatical position.',
        '3. NEVER add new LaTeX $...$ or \\% around plain numbers, percentages, means, or sample sizes (write 88.2%, 4.35, n = 68 in plain text unless the input already had $...$).',
        '3b. Keep Unicode mathematical letters (𝑁, 𝑝, 𝑡, 𝑑, 𝑇, 𝑔 …), superscripts/subscripts (¹²³⁴⁵⁶, ₀₁₂₃₄₅₆₇₈₉, ²⁺, ³⁺, ⁻¹), chemical formulas (NiFe₂O₄, H₂O, CO₂), Greek letters and symbols (μ_B, ≤ ≥ ± × ∑ …) EXACTLY as in the source; never flatten them into plain digits or insert spaces inside formulas.',
        '3c. Preserve inline typography markers EXACTLY on the corresponding translated words/phrases: keep **bold** as **...**, *italic* as *...*, and ***bold italic*** as ***...***. Never strip bold/italic markers and never add them where the source had none.',
        '4. Strictly obey the user Glossary below:',
        glossaryRulesFor(rawChunk) || '(No glossary entries for this passage)',
        '',
        'If an item has a "fix" field, your previous translation had that problem: correct it.',
        '',
        'OUTPUT FORMAT:',
        'Return ONLY a valid JSON array where each element has {"id": string, "translated": string} containing EVERY input id.',
        '',
        'INPUT SHEET BLOCKS:',
        JSON.stringify(maskedChunk)
      ]
        .filter(Boolean)
        .join('\n');

      let result = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (attempt > 0) await new Promise((r) => setTimeout(r, attempt * 1500));
          result = await callGemini(prompt, { expectJson: true });
          if (Array.isArray(result)) break;
        } catch (err) {
          if (isQuotaError(err)) {
            console.warn('Gemini quota reached, skipping remaining retries:', err.message);
            geminiRunState.quotaHit = true;
            break;
          }
          if (attempt === 2) console.warn('Gemini chunk failed after retries:', err.message);
        }
      }

      if (Array.isArray(result)) {
        for (const item of result) {
          if (!item || !item.id || typeof item.translated !== 'string' || !item.translated.trim()) continue;
          const map = maskLookup.get(item.id);
          let restored = map ? restoreAcademicPlaceholders(item.translated, map) : item.translated;
          const origBlk = rawChunk.find((b) => b.id === item.id);
          if (typeof origBlk?.source === 'string' && !origBlk.source.includes('$')) {
            restored = restored.replace(/\$([^$\n]{1,35})\$/g, (_, inner) =>
              inner.replace(/\{,\}/g, ',').replace(/\\%/g, '%').replace(/\\mathrm\{([^}]+)\}/g, '$1').trim()
            );
          }
          if (origBlk?.pdfLayout?.isAllCaps) {
            restored = restored.toUpperCase();
          }
          translatedMap.set(item.id, restored);
        }
      }
    }
  };

  await translateChunkList(translatable, 10, 3800, false);

  // Automatic retry pass for any missed or echoed blocks
  const missed = translatable.filter((b) => {
    const val = translatedMap.get(b.id);
    if (!val || !val.trim()) return true;
    if (sourceLang !== targetLang && val.trim().toLowerCase() === String(b.source || '').trim().toLowerCase()) {
      return /[a-z]{3,}/i.test(b.source);
    }
    return false;
  });
  if (missed.length > 0) {
    await translateChunkList(missed, 4, 2000, true);
  }

  // Rule-based validation (numbers, digits, placeholders, length): re-ask only the blocks that fail, keep the better answer.
  const bad = [];
  for (const b of translatable) {
    const val = translatedMap.get(b.id);
    if (!val) continue;
    const iss = blockingIssues(checkTranslation({ source: b.source, translated: val, type: b.type }, targetLang));
    if (iss.length) bad.push({ b, count: iss.length, note: issueNote(iss), prev: val });
  }
  if (bad.length > 0 && bad.length <= 40) {
    for (const x of bad) translatedMap.delete(x.b.id);
    await translateChunkList(bad.map((x) => ({ ...x.b, note: x.note })), 4, 2000, true);
    for (const x of bad) {
      const nv = translatedMap.get(x.b.id);
      const nc = nv ? blockingIssues(checkTranslation({ source: x.b.source, translated: nv, type: x.b.type }, targetLang)).length : 99;
      if (!nv || nc >= x.count) translatedMap.set(x.b.id, x.prev);
    }
  }

  return blocks.map((b) => {
    if (isSkipped(b)) {
      return { ...b, translated: b.source, edited: false };
    }
    return {
      ...b,
      translated: translatedMap.has(b.id) ? translatedMap.get(b.id) : (b.translated || b.source),
      edited: false
    };
  });
}

export async function summarizeDocumentWithGemini(doc) {
  const fullText = (doc?.blocks || [])
    .map((b) => {
      if (b.type === 'table' && b.source) {
        return [...(b.source.headers || []), ...(b.source.rows || []).flat()].join(' | ');
      }
      return b.source || '';
    })
    .join('\n\n')
    .slice(0, 14000);

  const prompt = [
    'Bạn là chuyên gia phân tích bài báo khoa học. Hãy đọc tài liệu dưới đây và trả về bản tóm tắt cấu trúc bằng tiếng Việt học thuật chuẩn xác.',
    'Trả về DUY NHẤT một JSON object theo cấu trúc:',
    '{',
    '  "objective": "Mục tiêu nghiên cứu chính (2-3 câu súc tích)",',
    '  "methodology": "Phương pháp / kiến trúc / thiết kế thực nghiệm (2-3 câu)",',
    '  "findings": "Kết quả định lượng nổi bật nhất (2-3 câu)",',
    '  "limitations": "Hạn chế và hướng nghiên cứu mở rộng (1-2 câu)",',
    '  "keywords": ["từ khóa 1", "từ khóa 2", "từ khóa 3", "từ khóa 4"]',
    '}',
    '',
    `Tiêu đề: ${doc?.title || 'Academic Paper'}`,
    `Nội dung:\n${fullText}`
  ].join('\n');

  return callGemini(prompt, { expectJson: true });
}

export async function explainTermWithGemini(phrase, domain = 'cs-ai') {
  const prompt = [
    `Giải thích ngắn gọn, chuẩn xác thuật ngữ học thuật "${phrase}" trong chuyên ngành ${DOMAIN_NAMES[domain] || domain} bằng tiếng Việt.`,
    'Trả về DUY NHẤT một JSON object:',
    '{',
    '  "term": "Tên thuật ngữ chuẩn (kèm tiếng Anh nếu cần)",',
    '  "domain": "Tên chuyên ngành tiếng Việt",',
    '  "definition": "Định nghĩa học thuật dễ hiểu nhưng chính xác (2-3 câu)",',
    '  "usage": "Gợi ý nên giữ nguyên tiếng Anh hay dịch cố định trong bài báo khoa học (1 câu)"',
    '}'
  ].join('\n');

  const res = await callGemini(prompt, { expectJson: true });
  return { phrase, ...res, matchedDictionary: true };
}
