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

const KEY_STORAGE = 'ppp_gemini_api_key';
const MODEL_STORAGE = 'ppp_gemini_model';

const LANG_NAMES = {
  auto: 'Auto-detect source language',
  ...Object.fromEntries(LANGUAGES_19.map((l) => [l.code, l.label]))
};

const DOMAIN_NAMES = {
  'cs-ai': 'Computer Science & Artificial Intelligence',
  biomed: 'Biomedical Sciences & Clinical Medicine',
  education: 'Educational Sciences & Pedagogy',
  economics: 'Economics, Econometrics & Finance',
  engineering: 'Engineering & Applied Physics',
  law: 'Law & Public Policy'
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

async function callGemini(prompt, { expectJson = true, apiKeyOverride = null, modelOverride = null } = {}) {
  const apiKey = (apiKeyOverride ?? getSavedApiKey()).trim();
  if (!apiKey) throw new Error('Chưa cấu hình Google AI Studio API Key.');

  const primaryModel = modelOverride || getSavedModel();
  const modelsToTry = primaryModel === 'gemini-2.0-flash'
    ? ['gemini-2.0-flash', 'gemini-2.5-flash']
    : [primaryModel, 'gemini-2.0-flash'];

  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.1,
      ...(expectJson ? { responseMimeType: 'application/json' } : {})
    }
  };

  let lastError = null;

  for (const model of modelsToTry) {
    const urls = getEndpointCandidates(apiKey, model);
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = data?.error?.message || `HTTP ${res.status}`;
          lastError = new Error(msg);
          continue;
        }

        const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        if (!text) {
          lastError = new Error('Mô hình không trả về nội dung.');
          continue;
        }

        return expectJson ? extractJsonText(text) : text.trim();
      } catch (err) {
        lastError = err;
      }
    }
  }

  throw lastError || new Error('Không thể kết nối tới Google Gemini API.');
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
    b.type === 'masthead' ||
    b.type === 'authors' ||
    (b.type === 'meta' && isPureId(b.source));
  const translatable = blocks.filter((b) => !isSkipped(b));
  if (translatable.length === 0) return blocks;

  const glossaryRules = (glossary || [])
    .map((g) => `- "${g.source}" => ${g.mode === 'keep' ? `KEEP EXACTLY "${g.source}"` : `TRANSLATE FIXED AS "${g.target}"`}`)
    .join('\n');

  const translatedMap = new Map();
  const CHUNK_SIZE = 16;
  const styleGuide = getStyleGuideForLanguage(targetLang);

  for (let i = 0; i < translatable.length; i += CHUNK_SIZE) {
    const rawChunk = translatable.slice(i, i + CHUNK_SIZE);

    const maskLookup = new Map();
    const maskedChunk = rawChunk.map((b) => {
      if (b.type === 'table' && b.source && typeof b.source === 'object') {
        return { id: b.id, type: b.type, source: b.source };
      }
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
      '',
      'STRICT ISOLATION & LAYOUT RULES:',
      '1. Every token wrapped in ⟦...⟧ (such as ⟦MATH_1⟧, ⟦DMATH_2⟧, ⟦CITE_3⟧, ⟦REF_4⟧, ⟦URL_5⟧) is a protected placeholder. Keep EVERY ⟦...⟧ token 100% verbatim in the exact grammatical position.',
      '2. NEVER add new LaTeX $...$ or \\% around plain numbers, percentages, means, or sample sizes (write 88.2%, 4.35, n = 68 in plain text unless the input already had $...$).',
      '3. For blocks with type "table", keep the exact JSON shape {"headers": [...], "rows": [[...]]}, translating labels while keeping numbers/units intact.',
      '4. Strictly obey the user Glossary below:',
      glossaryRules || '(No custom glossary rules)',
      '',
      'OUTPUT FORMAT:',
      'Return ONLY a valid JSON array where each element has {"id": string, "translated": string | {"headers": string[], "rows": string[][]}} matching the input ids.',
      '',
      'INPUT SHEET BLOCKS:',
      JSON.stringify(maskedChunk)
    ].join('\n');

    // Retry each chunk up to 2 times with backoff so transient 429s never abort the whole paper
    let result = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) await new Promise((r) => setTimeout(r, attempt * 2000));
        result = await callGemini(prompt, { expectJson: true });
        if (Array.isArray(result)) break;
      } catch (err) {
        if (attempt === 2) console.warn('Gemini chunk failed after retries:', err.message);
      }
    }

    if (Array.isArray(result)) {
      for (const item of result) {
        if (!item || !item.id) continue;
        const map = maskLookup.get(item.id);
        let restored =
          typeof item.translated === 'string' && map
            ? restoreAcademicPlaceholders(item.translated, map)
            : item.translated;
        const origBlk = rawChunk.find((b) => b.id === item.id);
        if (typeof restored === 'string') {
          if (typeof origBlk?.source === 'string' && !origBlk.source.includes('$')) {
            restored = restored.replace(/\$([^$\n]{1,35})\$/g, (_, inner) =>
              inner.replace(/\{,\}/g, ',').replace(/\\%/g, '%').replace(/\\mathrm\{([^}]+)\}/g, '$1').trim()
            );
          }
          if (origBlk?.pdfLayout?.isAllCaps) {
            restored = restored.toUpperCase();
          }
        }
        translatedMap.set(item.id, restored);
      }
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
