/**
 * Safe Client-Side Google AI Studio / Vertex AI Gemini Client (BYOK)
 * - Stores API key strictly in the user's own browser localStorage (never committed to GitHub).
 * - Supports both Google AI Studio keys (AIza...) and Vertex AI Express keys (AQ....).
 * - Powers Academic Translation (LaTeX + Citations + Tables + Glossary), AI Summary, and Term Lookup.
 */

import {
  LANGUAGES_19,
  getStyleGuideForLanguage,
  maskAcademicPlaceholders,
  restoreAcademicPlaceholders
} from './rosettex-pipeline.js';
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

async function callGemini(prompt, { expectJson = true, apiKeyOverride = null, modelOverride = null, images = [] } = {}) {
  const apiKey = (apiKeyOverride ?? getSavedApiKey()).trim();
  if (!apiKey) throw new Error('Chưa cấu hình Google AI Studio API Key.');

  const primaryModel = modelOverride || getSavedModel();
  const modelsToTry = primaryModel === 'gemini-2.0-flash'
    ? ['gemini-2.0-flash', 'gemini-2.5-flash']
    : [primaryModel, 'gemini-2.0-flash'];

  const baseGenConfig = {
    temperature: 0.1,
    maxOutputTokens: 8192,
    ...(expectJson ? { responseMimeType: 'application/json' } : {})
  };

  let lastError = null;

  for (const model of modelsToTry) {
    const urls = getEndpointCandidates(apiKey, model);
    const supportsThinking = /2\.5/i.test(model);
    for (const url of urls) {
      const configs = supportsThinking
        ? [{ ...baseGenConfig, thinkingConfig: { thinkingBudget: 0 } }, baseGenConfig]
        : [baseGenConfig];
      for (const generationConfig of configs) {
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  role: 'user',
                  parts: [
                    ...images.map((im) => ({ inline_data: { mime_type: im.mime, data: im.data } })),
                    { text: prompt }
                  ]
                }
              ],
              generationConfig
            })
          });

          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const msg = data?.error?.message || `HTTP ${res.status}`;
            lastError = new Error(msg);
            if (res.status === 400 && generationConfig.thinkingConfig) continue;
            break;
          }

          const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
          if (!text) {
            lastError = new Error('Mô hình không trả về nội dung.');
            break;
          }

          return expectJson ? extractJsonText(text) : text.trim();
        } catch (err) {
          lastError = err;
        }
      }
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

export async function testGeminiConnection(apiKey, model) {
  const reply = await callGemini('Reply with the single word: OK', {
    expectJson: false,
    apiKeyOverride: apiKey,
    modelOverride: model
  });
  return { ok: true, reply };
}

export async function translateBlocksWithGemini(blocks, { sourceLang = 'auto', targetLang = 'vi', domain = 'cs-ai', tone = 'formal', glossary = [] }) {
  const isPureId = (s) => /^(ISSN:|DOI:|Journal Homepage:|https?:\/\/|www\.|E-?mail:)/i.test(String(s || '').trim());
  const isSkipped = (b) =>
    b.type === 'math' ||
    b.type === 'figure' ||
    b.type === 'table' ||
    b.type === 'masthead' ||
    b.type === 'authors' ||
    (b.type === 'meta' && isPureId(b.source)) ||
    typeof b.source !== 'string' ||
    !b.source.trim();
  const translatable = blocks.filter((b) => !isSkipped(b));
  if (translatable.length === 0) return blocks;

  const glossaryRules = (glossary || [])
    .map((g) => `- "${g.source}" => ${g.mode === 'keep' ? `KEEP EXACTLY "${g.source}"` : `TRANSLATE FIXED AS "${g.target}"`}`)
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

  const translateChunkList = async (list, maxBlocks, maxChars, strictRetry = false) => {
    const chunks = buildChunks(list, maxBlocks, maxChars);
    for (const rawChunk of chunks) {
      const maskLookup = new Map();
      const maskedChunk = rawChunk.map((b) => {
        const { masked, map } = maskAcademicPlaceholders(b.source);
        maskLookup.set(b.id, map);
        return { id: b.id, type: b.type, source: masked };
      });

      const prompt = [
        'You are an expert scientific paper translator (RosetTeX-grade layout & notation fidelity).',
        `Source language: ${LANG_NAMES[sourceLang] || sourceLang}.`,
        `Target language: ${LANG_NAMES[targetLang] || targetLang}.`,
        `Academic field: ${DOMAIN_NAMES[domain] || domain}.`,
        `Style & Tone: ${TONE_INSTRUCTIONS[tone] || TONE_INSTRUCTIONS.formal}`,
        `Language-specific academic style guide: ${styleGuide}`,
        strictRetry
          ? 'URGENT RETRY: Translate 100% of EVERY SINGLE sentence and heading below completely — leave ZERO untranslated sentences!'
          : '',
        '',
        'STRICT ISOLATION & LAYOUT RULES:',
        '1. Translate 100% of EVERY input item and EVERY sentence inside each item (including short headings like "Abstract", "Keywords", "1. Introduction", "References", captions, bullets, affiliations & notes).',
        '2. Every token wrapped in ⟦...⟧ (such as ⟦MATH_1⟧, ⟦DMATH_2⟧, ⟦CITE_3⟧, ⟦REF_4⟧, ⟦URL_5⟧) is a protected placeholder. Keep EVERY ⟦...⟧ token 100% verbatim in the exact grammatical position.',
        '3. NEVER add new LaTeX $...$ or \\% around plain numbers, percentages, means, or sample sizes (write 88.2%, 4.35, n = 68 in plain text unless the input already had $...$).',
        '4. Strictly obey the user Glossary below:',
        glossaryRules || '(No custom glossary rules)',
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
