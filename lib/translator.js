/**
 * Academic Translation & Reading-Support Engine (Zero Mock Data)
 * - Priority 1: Real Gemini LLM (if GEMINI_API_KEY is configured)
 * - Priority 2: Multi-q POST neural translation (`translate_a/t` -> `translate_a/single` -> MyMemory)
 * - Strictly preserves LaTeX math ($...$, $$...$$), citations ([1], [2, 3]), DOIs, emails, URLs & user Glossary.
 * - Normalizes prose whitespace so translated sentences flow continuously without awkward line breaks.
 */

const LANG_NAMES = {
  auto: 'Tự động nhận diện',
  en: 'English',
  vi: 'Tiếng Việt',
  zh: '中文 (Trung Quốc)',
  'zh-TW': '繁體中文',
  ja: '日本語 (Nhật Bản)',
  fr: 'Français (Pháp)',
  de: 'Deutsch (Đức)',
  ko: '한국어 (Hàn Quốc)',
  es: 'Español',
  it: 'Italiano',
  pt: 'Português',
  ru: 'Русский',
  ar: 'العربية',
  hi: 'हिन्दी',
  th: 'ไทย',
  id: 'Bahasa Indonesia',
  pl: 'Polski',
  nl: 'Nederlands',
  tr: 'Türkçe'
};

const DOMAIN_LABELS = {
  'cs-ai': 'Công nghệ thông tin & AI',
  biomed: 'Y sinh & Lâm sàng',
  education: 'Khoa học giáo dục',
  economics: 'Kinh tế & Tài chính',
  engineering: 'Kỹ thuật & Vật lý',
  law: 'Luật & Chính sách công'
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isPureIdentifierText(text) {
  const s = String(text || '').trim();
  return /^(ISSN:|DOI:|Journal Homepage:|https?:\/\/|www\.|E-?mail:|Page\s*\|\s*\d+|JWEEP\s+\d)/i.test(s);
}

/**
 * Strips spurious LaTeX `$...$` delimiters that LLMs occasionally hallucinate around plain numbers
 * (e.g. `$88{,}2\%$` -> `88.2%`, `$4{,}35$` -> `4.35`, `$n = 68$` -> `n = 68`) when source had no `$`.
 */
function cleanSpuriousLatex(translated, source) {
  let out = String(translated || '');
  const sourceHasDollar = typeof source === 'string' && source.includes('$');
  if (!sourceHasDollar) {
    out = out.replace(/\$([^$\n]{1,35})\$/g, (_, inner) =>
      inner
        .replace(/\{,\}/g, ',')
        .replace(/\\%/g, '%')
        .replace(/\\times/g, '×')
        .replace(/\\le\b/g, '≤')
        .replace(/\\ge\b/g, '≥')
        .replace(/\\pm\b/g, '±')
        .replace(/\\mathrm\{([^}]+)\}/g, '$1')
        .trim()
    );
  }
  return out;
}

/**
 * Ensures continuous, natural flowing sentences with zero stray line breaks or double spaces.
 */
function normalizeFlowingProse(text, source = '') {
  return cleanSpuriousLatex(text, source)
    .replace(/\r\n/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/\s+([,.;:?!])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .replace(/\s+([)\]])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function maskForGtx(text, glossary) {
  const tokens = [];
  let working = normalizeFlowingProse(text);

  const pushTok = (val) => {
    const key = `XZTOK${tokens.length}ZX`;
    tokens.push({ key, val });
    return key;
  };

  const patterns = [
    /\$\$[\s\S]+?\$\$/g,
    /\$[^$\n]+?\$/g,
    /\\cite[a-zA-Z*]*\{[^}]+\}/g,
    /\[\d+(?:[\s,–-]+\d+)*\]/g,
    /https?:\/\/[^\s)]+/g,
    /[\w.+-]+@[\w-]+\.[\w.-]+/g,
    /\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+\b/gi
  ];
  for (const re of patterns) {
    working = working.replace(re, (m) => pushTok(m));
  }

  if (Array.isArray(glossary) && glossary.length > 0) {
    const sorted = [...glossary].sort((a, b) => (b.source || '').length - (a.source || '').length);
    for (const g of sorted) {
      if (!g.source) continue;
      const esc = g.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b${esc}\\b`, 'gi');
      if (re.test(working)) {
        const replacement = g.mode === 'keep' ? g.source : (g.target || g.source);
        working = working.replace(re, () => pushTok(replacement));
      }
    }
  }

  return { masked: working, tokens };
}

function restoreFromGtx(text, tokens) {
  let out = String(text || '');
  for (let i = tokens.length - 1; i >= 0; i--) {
    const { key, val } = tokens[i];
    const re = new RegExp(key.replace(/(\d+)/, '\\s*$1\\s*'), 'gi');
    out = out.replace(re, val);
  }
  return normalizeFlowingProse(out);
}

async function translateBatchMultiQ(texts, sourceLang = 'auto', targetLang = 'vi') {
  if (!texts || texts.length === 0) return [];
  const sl = sourceLang === 'auto' ? 'auto' : sourceLang;
  const tl = targetLang || 'vi';
  const endpoint = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}`;

  const params = new URLSearchParams();
  for (const t of texts) params.append('q', t);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'Mozilla/5.0'
      },
      body: params.toString(),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data) || data.length !== texts.length) return null;

    return data.map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (Array.isArray(entry) && typeof entry[0] === 'string') return entry[0].trim();
      return '';
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function translateSingleBlockGtx(text, sourceLang = 'auto', targetLang = 'vi') {
  const sl = sourceLang === 'auto' ? 'auto' : sourceLang;
  const tl = targetLang || 'vi';
  const endpoint = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t`;

  const chunks = [];
  if (text.length <= 4000) {
    chunks.push(text);
  } else {
    let remaining = text;
    while (remaining.length > 0) {
      if (remaining.length <= 3800) {
        chunks.push(remaining);
        break;
      }
      let cut = remaining.lastIndexOf('. ', 3800);
      if (cut < 1500) cut = 3800;
      else cut += 1;
      chunks.push(remaining.slice(0, cut).trim());
      remaining = remaining.slice(cut).trim();
    }
  }

  const outChunks = [];
  for (const chunk of chunks) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': 'Mozilla/5.0'
        },
        body: `q=${encodeURIComponent(chunk)}`,
        signal: controller.signal
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!Array.isArray(data?.[0])) return null;
      const translated = data[0].map((part) => part?.[0] || '').join('');
      if (!translated.trim()) return null;
      outChunks.push(translated.trim());
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  return outChunks.join(' ');
}

async function translateSingleMyMemory(text, sourceLang = 'en', targetLang = 'vi') {
  const sl = sourceLang === 'auto' ? 'en' : sourceLang;
  const tl = targetLang || 'vi';
  if (text.length > 480) return null;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(sl)}|${encodeURIComponent(tl)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const out = data?.responseData?.translatedText;
    return out && typeof out === 'string' ? out.trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function callServerGeminiJson(prompt) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const urls = apiKey.startsWith('AQ.')
    ? [
        `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`
      ]
    : [
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`
      ];

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(1500);
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
          })
        });
        if (!res.ok) continue;
        const data = await res.json();
        const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!raw) continue;
        const cleaned = raw.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        return JSON.parse(cleaned);
      } catch {
        // try next
      }
    }
  }
  return null;
}

function isNonTranslatableBlock(b) {
  if (!b) return true;
  if (b.type === 'math' || b.type === 'figure' || b.type === 'masthead' || b.type === 'authors') return true;
  if (b.type === 'meta' && isPureIdentifierText(b.source)) return true;
  return false;
}

async function translateWithGeminiIfConfigured(blocks, options) {
  if (!process.env.GEMINI_API_KEY) return null;

  const glossaryPrompt = (options.glossary || [])
    .map((g) => `- "${g.source}" => ${g.mode === 'keep' ? `KEEP EXACTLY "${g.source}"` : `TRANSLATE AS "${g.target}"`}`)
    .join('\n');

  const toneMap = {
    formal: 'Formal Academic (Học thuật nghiêm túc, văn phong bài báo khoa học chuẩn mực)',
    concise: 'Concise Abstract (Tóm tắt súc tích, cô đọng, lược bỏ từ thừa)',
    accessible: 'Accessible Explanation (Giải thích dễ hiểu, rõ ràng cho người mới tiếp cận lĩnh vực)'
  };

  const translatable = blocks.filter((b) => !isNonTranslatableBlock(b));
  const map = new Map();

  const buildPrompt = (chunk) =>
    [
      'You are an elite academic paper translator.',
      `Target language: ${LANG_NAMES[options.targetLang] || options.targetLang}.`,
      `Academic domain: ${DOMAIN_LABELS[options.domain] || options.domain}.`,
      `Style/Tone: ${toneMap[options.tone] || toneMap.formal}.`,
      'CRITICAL RULES:',
      '1. Translate EVERY SINGLE input item thoroughly — do NOT skip any item or leave English sentences untranslated.',
      '2. For items with type "reference" (References / Tài liệu tham khảo): translate the paper/book/article title cleanly into natural Vietnamese while keeping author names, publication year, journal/conference name, volume/pages, and DOI/URL accurate.',
      '3. For items with type "bullet" or "note-line" that begin with a lead-in title followed by a colon (e.g. "Direct Mapping: ...", "Funding: ..."), keep the exact "Title: body..." structure cleanly.',
      '4. ONLY keep LaTeX math ($...$, $$...$$) if the input ALREADY contains $...$ delimiters. NEVER wrap plain numbers, percentages, means, or sample sizes (like 88.2%, 4.35, n = 68) in $...$ or \\%!',
      '5. Preserve citation markers like [1], [2, 3], (Author et al., 2025) accurately.',
      '6. Write smooth, continuous, grammatically natural prose with ZERO typos, ZERO garbled characters, and ZERO stray line breaks.',
      '7. For "table" blocks, keep the EXACT JSON shape { "headers": [...], "rows": [[...]] } and translate EVERY header AND EVERY text cell cleanly (keep pure numbers/codes like "HSK 1–2", "4.35", "88.2%" intact).',
      `8. Strictly obey this user Glossary:\n${glossaryPrompt || '(none)'}`,
      '9. Return ONLY a valid JSON array of { "id": string, "translated": string | { headers, rows } } containing EVERY input id.',
      `Input blocks:\n${JSON.stringify(chunk)}`
    ].join('\n');

  const runChunks = async (list, chunkSize) => {
    for (let i = 0; i < list.length; i += chunkSize) {
      const chunk = list.slice(i, i + chunkSize).map((b) => ({
        id: b.id,
        type: b.type,
        source: typeof b.source === 'string' ? normalizeFlowingProse(b.source) : b.source
      }));
      const parsed = await callServerGeminiJson(buildPrompt(chunk));
      if (Array.isArray(parsed)) {
        for (const x of parsed) {
          if (x && x.id && x.translated) map.set(x.id, x.translated);
        }
      }
    }
  };

  await runChunks(translatable, 12);

  const isUntranslated = (b) => {
    const val = map.get(b.id);
    if (!val) return true;
    if (b.type === 'table') {
      return !val.headers || !Array.isArray(val.rows);
    }
    if (
      typeof val === 'string' &&
      typeof b.source === 'string' &&
      b.source.trim().length > 24 &&
      options.sourceLang !== options.targetLang &&
      val.trim().toLowerCase() === b.source.trim().toLowerCase()
    ) {
      return true;
    }
    return false;
  };

  const missedPass1 = translatable.filter(isUntranslated);
  if (missedPass1.length > 0) {
    await sleep(400);
    await runChunks(missedPass1, 6);
  }

  const missedPass2 = translatable.filter(isUntranslated);
  if (missedPass2.length > 0) {
    const fallbackDone = await translateBlocksWithNeuralFallback(missedPass2, options);
    if (Array.isArray(fallbackDone)) {
      for (const fb of fallbackDone) {
        if (fb && fb.id && fb.translated) {
          map.set(fb.id, fb.translated);
        }
      }
    }
  }

  if (map.size === 0) return null;

  return blocks.map((b) => {
    if (isNonTranslatableBlock(b)) {
      return { ...b, translated: b.source, edited: false };
    }
    let val = map.has(b.id) ? map.get(b.id) : (b.translated || b.source);
    if (typeof val === 'string') {
      val = normalizeFlowingProse(val, b.source);
      if (b.pdfLayout?.isAllCaps) val = val.toUpperCase();
    } else if (b.type === 'table' && val && Array.isArray(val.headers)) {
      val = {
        headers: val.headers.map((h, i) => normalizeFlowingProse(h, b.source?.headers?.[i] || '')),
        rows: (val.rows || []).map((r, ri) =>
          (r || []).map((c, ci) => normalizeFlowingProse(c, b.source?.rows?.[ri]?.[ci] || ''))
        )
      };
    }
    return { ...b, translated: val, edited: false };
  });
}

async function translateBlocksWithNeuralFallback(blocks, options) {
  const queue = [];
  blocks.forEach((b, idx) => {
    if (isNonTranslatableBlock(b)) return;
    if (typeof b.source === 'string' && b.source.trim()) {
      const { masked, tokens } = maskForGtx(b.source, options.glossary);
      queue.push({ idx, kind: 'text', block: b, masked, tokens });
    } else if (b.type === 'table' && b.source && Array.isArray(b.source.headers)) {
      b.source.headers.forEach((cell, ci) => {
        if (cell && /[A-Za-zÀ-ỹ]/.test(cell)) {
          const { masked, tokens } = maskForGtx(cell, options.glossary);
          queue.push({ idx, kind: 'th', ci, block: b, masked, tokens });
        }
      });
      (b.source.rows || []).forEach((row, ri) => {
        (row || []).forEach((cell, ci) => {
          if (cell && /[A-Za-zÀ-ỹ]{2,}/.test(cell) && !/^HSK\s*\d/i.test(cell.trim())) {
            const { masked, tokens } = maskForGtx(cell, options.glossary);
            queue.push({ idx, kind: 'td', ri, ci, block: b, masked, tokens });
          }
        });
      });
    }
  });

  if (queue.length === 0) return null;

  const translatedTextMap = new Map();
  const translatedTableMap = new Map();
  let successCount = 0;

  const batches = [];
  let cur = [];
  let curChars = 0;
  for (const item of queue) {
    if (item.masked.length > 3500) {
      if (cur.length) { batches.push(cur); cur = []; curChars = 0; }
      batches.push([item]);
      continue;
    }
    if (cur.length >= 12 || curChars + item.masked.length > 3200) {
      batches.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += item.masked.length;
  }
  if (cur.length) batches.push(cur);

  const ensureTableClone = (item) => {
    if (!translatedTableMap.has(item.idx)) {
      translatedTableMap.set(item.idx, {
        headers: [...item.block.source.headers],
        rows: (item.block.source.rows || []).map((r) => [...r])
      });
    }
    return translatedTableMap.get(item.idx);
  };

  const finalizeItem = (item, rawTranslated) => {
    if (!rawTranslated) return false;
    let finalStr = restoreFromGtx(rawTranslated, item.tokens);
    if (item.kind === 'text') {
      if (item.block.pdfLayout?.isAllCaps) finalStr = finalStr.toUpperCase();
      translatedTextMap.set(item.idx, finalStr);
    } else if (item.kind === 'th') {
      ensureTableClone(item).headers[item.ci] = finalStr;
    } else if (item.kind === 'td') {
      ensureTableClone(item).rows[item.ri][item.ci] = finalStr;
    }
    successCount++;
    return true;
  };

  let bCursor = 0;
  const BATCH_CONCURRENCY = 2;

  async function batchWorker() {
    while (bCursor < batches.length) {
      const batch = batches[bCursor++];
      let results = await translateBatchMultiQ(
        batch.map((x) => x.masked),
        options.sourceLang || 'auto',
        options.targetLang || 'vi'
      );
      if (!results) {
        await sleep(450);
        results = await translateBatchMultiQ(
          batch.map((x) => x.masked),
          options.sourceLang || 'auto',
          options.targetLang || 'vi'
        );
      }

      if (results && results.length === batch.length) {
        for (let i = 0; i < batch.length; i++) {
          if (!finalizeItem(batch[i], results[i])) {
            const single = await translateSingleBlockGtx(batch[i].masked, options.sourceLang, options.targetLang);
            finalizeItem(batch[i], single);
          }
        }
        continue;
      }

      for (const item of batch) {
        let single = await translateSingleBlockGtx(item.masked, options.sourceLang, options.targetLang);
        if (!single) {
          await sleep(300);
          single = await translateSingleMyMemory(item.masked, options.sourceLang, options.targetLang);
        }
        finalizeItem(item, single);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, batches.length) }, () => batchWorker()));

  if (successCount === 0) return null;

  return blocks.map((b, idx) => {
    if (isNonTranslatableBlock(b)) {
      return { ...b, translated: b.source, edited: false };
    }
    if (translatedTextMap.has(idx)) {
      return { ...b, translated: translatedTextMap.get(idx), edited: false };
    }
    if (translatedTableMap.has(idx)) {
      return { ...b, translated: translatedTableMap.get(idx), edited: false };
    }
    return { ...b, translated: b.translated || b.source, edited: false };
  });
}

async function translateBlocks(blocks, options) {
  const llmResult = await translateWithGeminiIfConfigured(blocks, options);
  if (llmResult) {
    return { blocks: llmResult, engine: 'gemini-api' };
  }

  const neuralResult = await translateBlocksWithNeuralFallback(blocks, options);
  if (neuralResult) {
    return { blocks: neuralResult, engine: 'neural-translator' };
  }

  // Honest offline preservation (never produce broken half-English/half-Vietnamese partial regex!)
  return {
    blocks: blocks.map((b) => ({
      ...b,
      translated: b.type === 'math' ? b.source : (b.translated || b.source),
      edited: false
    })),
    engine: 'offline-passthrough'
  };
}

async function generateAcademicSummary(doc) {
  const blocks = doc?.blocks || [];
  const fullText = blocks
    .map((b) => (typeof b.translated === 'string' && b.translated.trim() ? b.translated : typeof b.source === 'string' ? b.source : ''))
    .filter(Boolean)
    .join('\n\n');

  if (process.env.GEMINI_API_KEY && fullText.length > 40) {
    const prompt = [
      'Phân tích tài liệu học thuật sau và trả về DUY NHẤT JSON tiếng Việt:',
      '{"objective":"...","methodology":"...","findings":"...","limitations":"...","keywords":["..."]}',
      `Tiêu đề: ${doc.title || ''}`,
      `Nội dung:\n${fullText.slice(0, 14000)}`
    ].join('\n');
    const res = await callServerGeminiJson(prompt);
    if (res && res.objective) return res;
  }

  // Real extractive summary from actual document sentences (zero fabricated claims!)
  const paragraphs = blocks
    .filter((b) => b.type === 'paragraph' && typeof (b.translated || b.source) === 'string')
    .map((b) => normalizeFlowingProse(b.translated || b.source))
    .filter((s) => s.length > 45);

  const pickByRegex = (re, fallbackIdx) =>
    paragraphs.find((p) => re.test(p)) || paragraphs[fallbackIdx] || 'Chưa phát hiện đoạn tương ứng trong tài liệu (hãy gắn Gemini API Key để phân tích sâu).';

  return {
    objective: pickByRegex(/(mục tiêu|nhằm|nghiên cứu này|objective|aims to|purpose|propose)/i, 0),
    methodology: pickByRegex(/(phương pháp|thu thập dữ liệu|thực nghiệm|method|survey|experiment|mixed-method|participants)/i, 1),
    findings: pickByRegex(/(kết quả|cho thấy|chứng minh|findings|results|confirm|improves)/i, 2),
    limitations: pickByRegex(/(hạn chế|tương lai|mở rộng|limitation|future research|constraint|challenge)/i, paragraphs.length - 1),
    keywords: blocks
      .filter((b) => b.type === 'heading' && typeof (b.translated || b.source) === 'string')
      .map((b) => (b.translated || b.source).slice(0, 32))
      .slice(0, 5)
  };
}

async function explainAcademicTerm(phrase, domain = 'cs-ai') {
  const clean = (phrase || '').trim();
  if (process.env.GEMINI_API_KEY && clean) {
    const prompt = [
      `Giải thích ngắn gọn, chuẩn xác thuật ngữ học thuật "${clean}" trong chuyên ngành ${DOMAIN_LABELS[domain] || domain} bằng tiếng Việt.`,
      'Trả về DUY NHẤT JSON: {"term":"...","domain":"...","definition":"...","usage":"..."}'
    ].join('\n');
    const res = await callServerGeminiJson(prompt);
    if (res && res.definition) return { phrase: clean, ...res, matchedDictionary: true };
  }

  return {
    phrase: clean,
    term: clean,
    domain: DOMAIN_LABELS[domain] || 'Học thuật chuyên ngành',
    definition: `Thuật ngữ chuyên ngành "${clean}" thuộc lĩnh vực ${DOMAIN_LABELS[domain] || 'Học thuật'}.`,
    usage: `Bạn vẫn có thể ghim ngay "${clean}" vào Từ điển thuật ngữ (Glossary) để cố định cách dịch cho toàn bộ tài liệu.`,
    matchedDictionary: false
  };
}

module.exports = {
  translateBlocks,
  generateAcademicSummary,
  explainAcademicTerm,
  LANG_NAMES,
  DOMAIN_LABELS
};
