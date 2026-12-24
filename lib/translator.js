/**
 * Academic Translation & Reading-Support Engine (99.9%+ Prose Coverage, Zero Mock Data)
 * - Preserves figures, charts, diagrams, tables, display LaTeX math, mastheads & author lists verbatim.
 * - Aims at complete translation of EVERY prose sentence, heading, title, section tag,
 *   caption, affiliation, info bar, bullet, note-line, footnote, copyright & reference via:
 *     Pass 1: Gemini in big chunks, over a chain of models (public/js/gemini-core.mjs: each model has its own free quota)
 *     Pass 2: Strict completeness audit (catches short skipped headings, identical echoes,
 *             missing target diacritics & single untranslated English sentences inside paragraphs)
 *             -> Targeted smaller Gemini retry
 *     Pass 3: Sentence-aware Neural fallback (translate_a/t -> translate_a/single -> sentence split -> MyMemory)
 * - Strictly preserves LaTeX math ($...$, $$...$$), citations ([1], [2, 3]), DOIs, emails, URLs & user Glossary.
 */

const crypto = require('crypto');
const {
  shouldSkipPdf2zhBlock,
  maskFormulasPdf2zh,
  unmaskFormulasPdf2zh,
  getCachedTranslation,
  getCachedTranslationsBatch,
  setCachedTranslation
} = require('./pdf2zh-core');

// Multi-key API pool rotation (supports comma/newline-separated GEMINI_API_KEYS / GEMINI_API_KEY & GROQ_API_KEYS / GROQ_API_KEY)
const keyCooldowns = new Map();
let geminiKeyIdx = 0;
let groqKeyIdx = 0;

function parseKeyPool(multiEnv, singleEnv) {
  const raw = [multiEnv || '', singleEnv || ''].filter(Boolean).join(',');
  return [...new Set(raw.split(/[\s,;]+/).map((k) => k.trim()).filter(Boolean))];
}

function pickPoolKey(provider) {
  const pool =
    provider === 'groq'
      ? parseKeyPool(process.env.GROQ_API_KEYS, process.env.GROQ_API_KEY)
      : parseKeyPool(process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY);
  if (!pool.length) return '';
  const now = Date.now();
  const start = provider === 'groq' ? groqKeyIdx++ : geminiKeyIdx++;
  for (let i = 0; i < pool.length; i++) {
    const k = pool[(start + i) % pool.length];
    if ((keyCooldowns.get(k) || 0) <= now) return k;
  }
  // All keys cooling -> pick the one whose cooldown expires earliest
  return pool.sort((a, b) => (keyCooldowns.get(a) || 0) - (keyCooldowns.get(b) || 0))[0];
}

function markPoolKeyCooldown(key, ms = 60000) {
  if (key) keyCooldowns.set(key, Date.now() + ms);
}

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

const { DOMAIN_LABELS, getDomainLabel, getDomainPromptName } = require('./domains');

const VI_DIACRITIC_RE = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;
const VI_FUNCTION_WORD_RE = /\b(?:của|và|các|trong|được|với|không|cho|là|một|từ|này|về|để|trên|tại|theo|khi|đã|sẽ|những|người|nghiên|cứu|bài|báo|hình|bảng|tóm|tắt|kết|quả|phương|pháp)\b/i;
const EN_STOPWORD_SET = new Set([
  'the', 'of', 'and', 'in', 'to', 'that', 'is', 'are', 'for', 'with', 'was', 'were',
  'which', 'this', 'these', 'those', 'from', 'have', 'has', 'been', 'their', 'through',
  'using', 'between', 'however', 'therefore', 'results', 'study', 'findings', 'also',
  'such', 'into', 'than', 'more', 'while', 'although', 'based', 'showed', 'found'
]);
const LETTERS_ANY_SCRIPT_RE = /[A-Za-zÀ-ỹ\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0400-\u04FF\u0600-\u06FF\u0E00-\u0E7F]{2,}/;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isPureIdentifierText(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (/^(ISSN:|DOI:|Journal Homepage:|https?:\/\/|www\.|E-?mail:|Page\s*\|\s*\d+|JWEEP\s+\d)/i.test(s)) {
    return true;
  }
  // Strip URLs, emails, DOIs, numbers, punctuation and check if any real translatable words remain
  const stripped = s
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ')
    .replace(/\b10\.\d{4,9}\/\S+/gi, ' ')
    // bare web addresses and groups of author-year citations carry nothing to translate
    .replace(/\b(?:[a-z0-9-]+\.)+(?:org|com|net|edu|gov|int|io|ac|vn|uk|au|info)\b(?:\/\S*)?/gi, ' ')
    .replace(/\((?:[^()]{0,60}?,\s*(?:19|20)\d{2}[a-z]?\s*;?\s*)+\)/g, ' ')
    .replace(/\b(?:ISSN|ISBN|DOI|ORCID|Vol|No|pp)\b\.?:?/gi, ' ')
    .replace(/[\d.,:;()[\]{}\-–—/\\|+%$@#*^~`"'!?]+/g, ' ')
    .trim();
  return !LETTERS_ANY_SCRIPT_RE.test(stripped);
}

/**
 * Non-translatable visual/structural blocks preserved verbatim:
 * figures, charts, diagrams, tables, display LaTeX equations, journal mastheads & author lists.
 */
function isNonTranslatableBlock(b) {
  if (!b) return true;
  if (
    b.type === 'math' ||
    b.type === 'figure' ||
    b.type === 'table' ||
    b.type === 'masthead' ||
    b.type === 'authors' || b.type === 'pagenote'
  ) {
    return true;
  }
  if (typeof b.source !== 'string' || !b.source.trim()) return true;
  if (isPureIdentifierText(b.source)) return true;
  return false;
}

/**
 * Strips spurious LaTeX `$...$` delimiters that LLMs occasionally hallucinate around plain numbers
 * (e.g. `$88{,}2\%$` -> `88,2%`, `$4{,}35$` -> `4,35`, `$n = 68$` -> `n = 68`) when source had no `$`.
 */
function cleanSpuriousLatex(translated, source) {
  let out = String(translated || '');
  const sourceHasDollar = typeof source === 'string' && source.includes('$');
  if (!sourceHasDollar) {
    out = out.replace(/\$([^$\n]{1,35})\$/g, (_, inner) =>
      inner
        .replace(/\{,\}/g, ',')
        .replace(/\{\.\}/g, '.')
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
 * Keeps inline Markdown typography (***bold italic***, **bold**, *italic*) tidy:
 * - Fixes stray inner spaces around emphasis delimiters introduced by MT engines (e.g. "** word **" -> "**word**").
 * - Removes hallucinated **bold** markers if the source block had NO emphasis markers at all.
 */
function repairEmphasisMarkers(text, source = '') {
  let out = String(text || '');
  const srcHasBold = typeof source === 'string' && /\*\*[^*\n]+\*\*/.test(source);
  const srcHasItalic = typeof source === 'string' && /(?:^|[^*])\*[^*\s][^*\n]*\*(?:[^*]|$)/.test(source);
  if (source && !srcHasBold && !srcHasItalic && !source.includes('*')) {
    out = out.replace(/\*\*\*(?=\S)([^*\n]*?\S)\*\*\*/g, '$1').replace(/\*\*(?=\S)([^*\n]*?\S)\*\*/g, '$1');
    return out;
  }
  out = out
    .replace(/\*\*\*\s+([^*\n]+?)\s+\*\*\*/g, '***$1***')
    .replace(/\*\*\s+([^*\n]+?)\s+\*\*/g, '**$1**')
    .replace(/\*\*\s+([^*\n]+?)\*\*/g, '**$1**')
    .replace(/\*\*([^*\n]+?)\s+\*\*/g, '**$1**');
  return out;
}

/**
 * Ensures continuous, natural flowing sentences with zero stray line breaks or double spaces.
 */
function normalizeFlowingProse(text, source = '') {
  let out = repairEmphasisMarkers(cleanSpuriousLatex(text, source), source)
    .replace(/\r\n/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/\s+([,.;:?!])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .replace(/\s+([)\]])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // Fix classic MT mistranslation of "Fig. 1" -> "Quả sung. 1" (fruit fig!) in Vietnamese captions & prose
  if (typeof source === 'string' && /\bFigs?\.\s*\d+/i.test(source)) {
    out = out.replace(/\bQuả sung\.?\s*(\d+)/gi, 'Hình $1');
  }
  return out;
}

function normCompare(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s\u00A0]+/g, ' ')
    .replace(/^[\s|•\-–—.,:;!?()[\]"']+|[\s|•\-–—.,:;!?()[\]"']+$/g, '')
    .trim();
}

// languages written in their own letters: a block with none of them ("Science and Technology" in a Vietnamese paper) is not
// waiting for a translation, and asking again only costs requests
const OWN_LETTERS = {
  vi: VI_DIACRITIC_RE,
  zh: /\p{Script=Han}/u,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  ko: /\p{Script=Hangul}/u,
  ru: /\p{Script=Cyrillic}/u,
  uk: /\p{Script=Cyrillic}/u,
  th: /\p{Script=Thai}/u,
  ar: /\p{Script=Arabic}/u,
  hi: /\p{Script=Devanagari}/u
};
function hasNoSourceLetters(text, sourceLang) {
  const own = OWN_LETTERS[String(sourceLang || '').split('-')[0]];
  return Boolean(own) && !own.test(String(text || '').normalize('NFC'));
}

// words English uses all the time and the other Latin-script languages of papers do not (strong), and ones they may share (weak).
// The same rule as public/js/untranslated.mjs (a test keeps the two alike).
const EN_STRONG = new Set('the and are with that which from this these their were only between would should'.split(' '));
const EN_WEAK = new Set('of is to in for by as on an be it we our not or may was than such each both will can have has been'.split(' '));
// everyday words of other Latin-script languages: two of them and the passage is not English, whatever title it quotes
const FOREIGN_WORDS = new Set('der die das und ist nicht mit von dem ein eine wird sind le la les est une dans pour avec que qui sur du au el los las del por para una os uma não com il che della sono de het een van niet voor dat'.split(' '));
const NOT_LATIN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Arabic}\p{Script=Devanagari}]/u;
function isAlreadyEnglish(text) {
  const s = String(text || '').normalize('NFC');
  if (OWN_LETTERS.vi.test(s) || NOT_LATIN.test(s)) return false;
  const words = s.toLowerCase().match(/\p{L}+(?:['’]\p{L}+)?/gu) || [];
  if (words.length < 5 || new Set(words.filter((w) => FOREIGN_WORDS.has(w))).size >= 2) return false;
  // English prose is full of function words; a foreign sentence that only quotes an English title is not
  if (words.filter((w) => EN_STRONG.has(w) || EN_WEAK.has(w)).length < words.length * 0.15) return false;
  const strong = new Set(words.filter((w) => EN_STRONG.has(w)));
  const weak = new Set(words.filter((w) => EN_WEAK.has(w)));
  return (strong.has('the') && strong.size + weak.size >= 2) || strong.size >= 2 || (strong.size === 1 && weak.size >= 2);
}

function isSourceAlreadyTargetLanguage(src, targetLang) {
  const s = String(src || '');
  if (String(targetLang || '').split('-')[0] === 'en') return isAlreadyEnglish(s);
  if (targetLang === 'vi') {
    const viChars = (s.match(/[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/gi) || []).length;
    return viChars >= 3 && VI_FUNCTION_WORD_RE.test(s);
  }
  if (targetLang === 'zh' || targetLang === 'zh-TW') {
    const cjk = (s.match(/[\u4E00-\u9FFF]/g) || []).length;
    return cjk >= Math.max(3, s.length * 0.35);
  }
  if (targetLang === 'ja') {
    return /[\u3040-\u30FF]/.test(s);
  }
  if (targetLang === 'ko') {
    return /[\uAC00-\uD7AF]/.test(s);
  }
  return false;
}

/**
 * Detects whether a translated Vietnamese paragraph still hides an untranslated English sentence
 * (>= 10 consecutive plain-ASCII words containing >= 3 common English stop words).
 */
function hasEmbeddedUntranslatedEnglishRun(translated) {
  // Strip quoted titles/terms, parenthetical citations, URLs & math before scanning
  const cleaned = String(translated || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ')
    .replace(/\([^()]{1,90}\)/g, ' ')
    .replace(/"[^"\n]{1,90}"/g, ' ')
    .replace(/“[^”\n]{1,90}”/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ');

  const words = cleaned.split(/\s+/).filter(Boolean);
  let asciiStreak = 0;
  let enStopHits = 0;

  for (const rawWord of words) {
    const w = rawWord.replace(/^[^A-Za-zÀ-ỹ]+|[^A-Za-zÀ-ỹ]+$/g, '');
    if (!w) continue;
    if (VI_DIACRITIC_RE.test(w)) {
      asciiStreak = 0;
      enStopHits = 0;
      continue;
    }
    if (/^[A-Za-z'-]{2,}$/.test(w)) {
      asciiStreak++;
      if (EN_STOPWORD_SET.has(w.toLowerCase())) enStopHits++;
      if (asciiStreak >= 10 && enStopHits >= 3) return true;
    } else {
      asciiStreak = 0;
      enStopHits = 0;
    }
  }
  return false;
}

/**
 * Strict completeness detector: catches missing blocks, short skipped headings,
 * identical source echoes, missing Vietnamese diacritics, high verbatim English retention,
 * and hidden untranslated English sentences inside longer paragraphs.
 */
// one person's name with an initial or an affiliation mark ("Gloria M. Mulenga¹,²"): right to stay as it is
const NAME_LINE = /^(?:(?:\p{Lu}[\p{Ll}'’-]+|\p{Lu}{1,2}\.)\s*){1,3}\p{Lu}[\p{Ll}'’-]+\s*[¹²³⁴⁵⁶⁷⁸⁹⁰*†‡\d,]*\s*[;,]?$/u;
const isNameLine = (t) => t.length <= 80 && NAME_LINE.test(t) && /\p{Lu}\.|[¹²³⁴⁵⁶⁷⁸⁹⁰*†‡]/u.test(t) && !/^(?:fig|figure|table|appendix|section|part|chapter|annex)\b/i.test(t);

function isBlockUnderTranslated(block, translatedVal, options = {}) {
  if (isNonTranslatableBlock(block)) return false;
  const targetLang = options.targetLang || 'vi';
  const sourceLang = options.sourceLang || 'auto';
  if (sourceLang !== 'auto' && sourceLang === targetLang) return false;

  const src = normalizeFlowingProse(block.source || '');
  if (!src || isPureIdentifierText(src)) return false;
  if (isSourceAlreadyTargetLanguage(src, targetLang)) return false;

  if (typeof translatedVal !== 'string' || !translatedVal.trim()) return true;
  const val = normalizeFlowingProse(translatedVal, src);
  if (!val) return true;

  // 1. Exact/near-exact echo of source (catches short headings like "Abstract", "Keywords", "1. Introduction", "References"!)
  const nSrc = normCompare(src);
  const nVal = normCompare(val);
  if (nSrc.length >= 4 && nVal === nSrc) {
    if (isNameLine(src) || hasNoSourceLetters(src, sourceLang)) return false;
    // Allow staying unchanged ONLY if source has no recognizable multi-letter prose words (e.g. pure code "HSK 1–4")
    const realWords = nSrc
      .replace(/\b(?:hsk|tam|gbl|lms|html|pdf|doi|issn|isbn|ai|ml|nlp|cnn|rnn|llm|api|url)\b/gi, '')
      .match(/[a-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{3,}/gi);
    if (realWords && realWords.length >= 1) return true;
  }

  // 1b. Vietnamese source: a translation that still reads as Vietnamese is unfinished
  if (targetLang !== 'vi' && block.type !== 'reference') {
    const dia = (s) => (s.match(new RegExp(VI_DIACRITIC_RE.source, 'gi')) || []).length;
    const lets = (s) => (s.match(/\p{L}/gu) || []).length || 1;
    if (dia(src) / lets(src) > 0.03 && dia(val) >= 6 && dia(val) / lets(val) > 0.05) return true;
  }

  // 2. Target Vietnamese quality & leak checks
  if (targetLang === 'vi') {
    const keepTerms = new Set(
      (options.glossary || [])
        .filter((g) => g.mode === 'keep' && g.source)
        .map((g) => g.source.toLowerCase())
    );

    const srcWords = src
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ')
      .replace(/\([^()]{1,60}\)/g, ' ')
      .match(/[A-Za-z]{3,}/g) || [];

    // References legitimately retain author names, journal names & publication info in English,
    // so only flag references if virtually nothing was translated (already caught by #1 above) or
    // if a long reference has zero Vietnamese diacritics and > 60% English stop words.
    if (block.type === 'reference') {
      return false;
    }

    // Any genuine Vietnamese phrase of >= 4 English source words will contain Vietnamese diacritics (kept below)
    if (srcWords.length >= 4 && !VI_DIACRITIC_RE.test(val)) {
      return true;
    }

    // Check excessive verbatim English word retention (catches half-translated paragraphs!)
    const longSrcWords = srcWords
      // capitalised words are mostly names, places and products that stay in English: only ordinary words count
      .filter((w) => w.length >= 5 && /^[a-z]/.test(w) && !keepTerms.has(w));

    if (longSrcWords.length >= 6) {
      const valLower = val.toLowerCase();
      let retained = 0;
      for (const w of longSrcWords) {
        if (valLower.includes(w)) retained++;
      }
      if (retained / longSrcWords.length >= 0.55) {
        return true;
      }
    }

    // Catch a single untranslated English sentence hiding inside a translated Vietnamese paragraph
    if (srcWords.length >= 12 && hasEmbeddedUntranslatedEnglishRun(val)) {
      return true;
    }
  }

  // 3. Severe truncation check: translated output dropped > 65% of a long paragraph's length
  if (src.length >= 160 && val.length < src.length * 0.32 && targetLang !== 'zh' && targetLang !== 'ja') {
    return true;
  }

  return false;
}

/** Build character-aware chunks so Gemini never truncates long academic paragraphs */
function buildCharAwareChunks(list, maxBlocks = 10, maxChars = 3800) {
  const chunks = [];
  let cur = [];
  let curChars = 0;

  for (const b of list) {
    const len = typeof b.source === 'string' ? b.source.length : 200;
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
}

function maskForGtx(text, glossary) {
  const tokens = [];
  // the source's own $...$ formulas must survive: passing the text as its own source switches the spurious-$ cleanup off
  // Expand "Fig. 1" / "Figs. 1-2" before GTX so free MT never translates "Fig." as the fruit "Quả sung."!
  let working = normalizeFlowingProse(text, text)
    .replace(/\bFigs\.\s*(\d+)/g, 'Figures $1')
    .replace(/\bFig\.\s*(\d+)/g, 'Figure $1');

  const pushTok = (val, term = false) => {
    const key = `§${tokens.length}§`; // survives the free engine (letter tokens such as XZTOK0ZX came back mangled)
    tokens.push({ key, val, term });
    return key;
  };

  const patterns = [
    /\$\$[\s\S]+?\$\$/g,
    /\$[^$\n]+?\$/g,
    /⟦[^⟧\n]{0,30}⟧/g, // the ⟦F1⟧ formatting and ⟦N1⟧ footnote markers of a Word paragraph
    /(?:(?<![\p{L}\p{M}\p{N}])[\p{L}\p{M}\p{N}]{1,4})?[_^]\{[^{}\s]{1,4}\}/gu, // D_{R}, x^{T}: scripts from the PDF reader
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
        working = working.replace(re, (hit) => {
          if (g.mode === 'keep' || !g.target) return pushTok(hit);
          return pushTok(/^\p{Lu}/u.test(hit) ? capitalised(g.target) : g.target, true);
        });
      }
    }
  }

  return { masked: working, tokens };
}

/** "lưng vòm" → "Lưng vòm"; "mRNA" and "pH" are left as they are. */
function capitalised(term) {
  return /^\p{Ll}(?!\p{Lu})/u.test(term) ? term[0].toUpperCase() + term.slice(1) : term;
}

function restoreFromGtx(text, tokens) {
  let out = String(text || '');
  for (let i = tokens.length - 1; i >= 0; i--) {
    const { key, val, term } = tokens[i];
    const held = key.replace(/(\d+)/, '\\s*$1\\s*');
    if (!term) {
      out = out.replace(new RegExp(held, 'gi'), () => val); // function form: the formula text contains $ characters that a replacement string would interpret
      continue;
    }
    // "tỷ lệ §0§" for "tỷ lệ hiện mắc": the engine wrote the term's first two words itself
    if (/^t[ỷỉ] /i.test(val)) out = out.replace(new RegExp(`(?<![\\p{L}])t[ỷỉ]\\s+(?:lệ|số|suất)\\s+(?=${held})`, 'giu'), '');
    // The engine may write the term's first word itself ("nhóm §0§" for "nhóm đối chứng"), and a term that
    // ends up opening a sentence needs the capital the engine cannot give a held piece.
    out = out.replace(new RegExp(`(?:(?<![\\p{L}])(\\p{L}+)\\s+)?${held}`, 'giu'), (m, word, at, whole) => {
      // only these: a word such as "tích" also ends compounds ("phân tích tích phân" is right)
      const repeated = word && /^(nhóm|các)$/i.test(word) && val.toLowerCase().startsWith(`${word.toLowerCase()} `);
      const before = word && !repeated ? m.slice(0, m.indexOf('§')) : '';
      const opens = !before && /(?:^|[.!?])\s*$/.test(whole.slice(0, at));
      return before + (opens || (repeated && /^\p{Lu}/u.test(word)) ? capitalised(val) : val);
    });
  }
  return normalizeFlowingProse(out, tokens.some((t) => String(t.val).includes('$')) ? '$' : '');
}

/** Split text into clean sentences for guaranteed sentence-by-sentence fallback */
function splitIntoSentences(text) {
  const clean = normalizeFlowingProse(text);
  if (clean.length <= 420) return [clean];
  // Split at sentence endings while avoiding common academic abbreviations (e.g., et al., Fig., Dr., i.e., e.g.)
  const rawParts = clean.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ỹ0-9"“(])/);
  const merged = [];
  for (const p of rawParts) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      (/(?:et al|e\.g|i\.e|Fig|Tab|Eq|Dr|Prof|Mr|Mrs|Ms|vs|No|Vol|pp)\.$/i.test(prev) || prev.length < 35)
    ) {
      merged[merged.length - 1] = `${prev} ${p}`;
    } else {
      merged.push(p);
    }
  }
  return merged.filter(Boolean);
}

async function translateBatchMultiQ(texts, sourceLang = 'auto', targetLang = 'vi') {
  if (!texts || texts.length === 0) return [];
  const sl = sourceLang === 'auto' ? 'auto' : sourceLang;
  const tl = targetLang || 'vi';
  const endpoint = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}`;

  const params = new URLSearchParams();
  for (const t of texts) params.append('q', t);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 14000);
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
  if (text.length <= 3600) {
    chunks.push(text);
  } else {
    let remaining = text;
    while (remaining.length > 0) {
      if (remaining.length <= 3400) {
        chunks.push(remaining);
        break;
      }
      let cut = remaining.lastIndexOf('. ', 3400);
      if (cut < 1200) cut = 3400;
      else cut += 1;
      chunks.push(remaining.slice(0, cut).trim());
      remaining = remaining.slice(cut).trim();
    }
  }

  const outChunks = [];
  for (const chunk of chunks) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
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
  const timeout = setTimeout(() => controller.abort(), 7000);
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

/** Sentence-by-sentence guaranteed fallback when a full paragraph fails or leaks English */
async function translateSentenceBySentence(maskedText, sourceLang = 'auto', targetLang = 'vi') {
  const sentences = splitIntoSentences(maskedText);
  if (sentences.length <= 1) {
    const one = await translateSingleBlockGtx(maskedText, sourceLang, targetLang);
    if (one) return one;
    return translateSingleMyMemory(maskedText, sourceLang, targetLang);
  }

  const batchOut = await translateBatchMultiQ(sentences, sourceLang, targetLang);
  const done = [];
  for (let i = 0; i < sentences.length; i++) {
    let sOut = batchOut?.[i] || '';
    if (!sOut) sOut = (await translateSingleBlockGtx(sentences[i], sourceLang, targetLang)) || '';
    if (!sOut) sOut = (await translateSingleMyMemory(sentences[i], sourceLang, targetLang)) || sentences[i];
    done.push(sOut);
  }
  return done.join(' ');
}

function parseJsonResilient(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // Attempt extracting outermost JSON array or object if surrounded by stray text
    const arrStart = cleaned.indexOf('[');
    const arrEnd = cleaned.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
      try {
        return JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
      } catch {
        // continue
      }
    }
    const objStart = cleaned.indexOf('{');
    const objEnd = cleaned.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      return JSON.parse(cleaned.slice(objStart, objEnd + 1));
    }
    throw new Error('Invalid JSON response from Gemini');
  }
}

// ---- Rate-limit protection for the SHARED server key: serialized gate, quota cooldown ----
let serverNextSlotAt = 0;
let serverQuotaBlockedUntil = 0;
const SERVER_MIN_GAP_MS = 1000;

async function serverWaitForSlot() {
  const now = Date.now();
  const start = Math.max(now, serverNextSlotAt);
  serverNextSlotAt = start + SERVER_MIN_GAP_MS;
  if (start > now) await sleep(start - now);
}

async function callOllamaJson(prompt) {
  const baseUrl = String(process.env.OLLAMA_URL || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return null;
  const model = String(process.env.OLLAMA_MODEL || 'qwen2.5:7b').trim();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        options: { temperature: 0.1 },
        messages: [{ role: 'user', content: prompt }]
      }),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    const raw = data?.message?.content || data?.response || '';
    if (!raw) return null;
    return parseJsonResilient(raw);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// Groq's free tier gives each model 8K tokens a minute and 100 requests a day (console.groq.com/docs/rate-limits,
// 2026-12); llama-3.3-70b-versatile was shut down for free accounts on 2026-08-16.
const GROQ_MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];
const GROQ_REQUEST_TOKENS = 8000;

async function callGroqJson(prompt) {
  const apiKey = pickPoolKey('groq');
  if (!apiKey) return null;
  // the limit counts the prompt and the reply asked for, and a larger request is refused outright.
  // The reply is the blocks (the JSON at the end of the prompt) in the other language, plus a little reasoning.
  const promptTokens = Math.ceil(Buffer.byteLength(prompt, 'utf8') / 3.5);
  const room = GROQ_REQUEST_TOKENS - promptTokens - 200;
  const blocksAt = prompt.lastIndexOf('\n[');
  if (room < Math.ceil((blocksAt < 0 ? prompt.length : prompt.length - blocksAt) / 2.2) + 500) return null; // too big: the retry pass sends it again in smaller pieces
  let limited = 0;
  const models = [...new Set([String(process.env.GROQ_MODEL || '').trim(), ...GROQ_MODELS].filter(Boolean))];
  for (const model of models) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_completion_tokens: Math.min(room, 6000),
          ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low', include_reasoning: false } : {}),
          ...(model.startsWith('qwen/') ? { reasoning_format: 'hidden' } : {}),
          messages: [{ role: 'user', content: prompt }]
        }),
        signal: controller.signal
      });
      if (res.status === 429) {
        limited += 1; // this model's quota is used up: the next model has its own
        continue;
      }
      if (res.status === 404 || res.status === 400) continue; // the model is gone or refuses a setting
      if (!res.ok) return null;
      const data = await res.json();
      const parsed = parseJsonResilient(data?.choices?.[0]?.message?.content || '');
      if (parsed) {
        lastServerModel = model;
        return parsed;
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
  if (limited === models.length) markPoolKeyCooldown(apiKey, 60000);
  return null;
}

// The model list, the request and the quota handling live in public/js/gemini-core.mjs (shared with the browser)
let _geminiCore = null;
async function loadGeminiCore() {
  if (!_geminiCore) {
    const mod = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'gemini-core.mjs')).href);
    _geminiCore = { mod, state: mod.createModelState(), dead: mod.createModelState() };
  }
  return _geminiCore;
}
let lastServerModel = '';

let _headingMod = null;
async function loadHeadingTerms() {
  if (!_headingMod) _headingMod = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'heading-terms.mjs')).href);
  return _headingMod;
}

let _termsMod = null;
async function loadAcademicTerms() {
  if (!_termsMod) _termsMod = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'academic-terms.mjs')).href);
  return _termsMod;
}

let _freeRulesMod = null;
async function loadFreeRules() {
  if (!_freeRulesMod) _freeRulesMod = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'free-engine-rules.mjs')).href);
  return _freeRulesMod;
}

let _grammarMod = null;
async function loadViGrammar() {
  if (!_grammarMod) _grammarMod = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'vi-grammar.mjs')).href);
  return _grammarMod;
}

async function callServerGeminiJson(prompt, { images = [], light = false, salvage = false, maxOutputTokens = 8192, timeoutMs = 90000, backup = true } = {}) {
  const pref = String(process.env.LLM_PROVIDER || 'auto').toLowerCase();
  const textOnly = !images || images.length === 0;

  // Allow explicitly prioritizing 100% free self-hosted Ollama or Groq Free tier for text tasks
  if (textOnly && pref === 'ollama' && process.env.OLLAMA_URL) {
    const r = await callOllamaJson(prompt);
    if (r) return r;
  }
  if (textOnly && pref === 'groq' && process.env.GROQ_API_KEY) {
    const r = await callGroqJson(prompt);
    if (r) return r;
  }

  const apiKey = pickPoolKey('gemini');
  if (apiKey && Date.now() >= serverQuotaBlockedUntil) {
    const core = await loadGeminiCore();
    const keys = [apiKey, ...parseKeyPool(process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY).filter((k) => k !== apiKey)];
    let exhausted = 0;
    for (const key of keys) {
      try {
        const { value, model } = await core.mod.generateContent({
          apiKey: key,
          models: core.mod.modelChain(process.env.GEMINI_MODEL, { light }),
          prompt,
          images,
          salvage,
          maxOutputTokens,
          timeoutMs,
          state: core.state,
          dead: core.dead,
          gate: serverWaitForSlot
        });
        lastServerModel = model;
        return value;
      } catch (err) {
        if (err.kind === 'daily' || err.kind === 'minute') {
          exhausted += 1; // another key of the pool may still have quota
          continue;
        }
        if (err.kind !== 'auth') break;
      }
    }
    if (exhausted === keys.length) serverQuotaBlockedUntil = Date.now() + 60000;
  }

  // Automatic 100% free fallback chain for text tasks: Self-hosted Ollama -> Groq Free API
  if (textOnly && backup) {
    if (pref !== 'ollama' && process.env.OLLAMA_URL) {
      const r = await callOllamaJson(prompt);
      if (r) return fromBackup(r);
    }
    if (pref !== 'groq' && process.env.GROQ_API_KEY) {
      const r = await callGroqJson(prompt);
      if (r) return fromBackup(r);
    }
  }
  return null;
}

/** Marks an answer that came from a backup model (used, but not saved in the cache every user shares). */
function fromBackup(answer) {
  if (answer && typeof answer === 'object') Object.defineProperty(answer, 'fromBackup', { value: true });
  return answer;
}

function hasAnyTextLlm() {
  return Boolean(process.env.GEMINI_API_KEY || process.env.OLLAMA_URL || process.env.GROQ_API_KEY);
}

function isServerQuotaBlocked() {
  return Date.now() < serverQuotaBlockedUntil && !process.env.OLLAMA_URL && !process.env.GROQ_API_KEY;
}

let _vocabMod = null;
let _glossaryTools = null;
async function loadGlossaryTools() {
  if (!_glossaryTools) _glossaryTools = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'glossary-tools.mjs')).href);
  return _glossaryTools;
}

async function loadVocabMod() {
  if (!_vocabMod) _vocabMod = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'vocab.mjs')).href);
  return _vocabMod;
}

let _wikiMod = null;
/** Wikipedia term hints (best effort, never blocks a translation for long); set WIKIMEDIA_HINTS=0 to switch off. */
async function wikiHints(text, options, taken) {
  if (process.env.WIKIMEDIA_HINTS === '0') return [];
  try {
    if (!_wikiMod) _wikiMod = (await require('./lookup').loadLookup()).wiki; // shares the MongoDB-backed cache
    let sl = options.sourceLang;
    if (!sl || sl === 'auto') sl = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff]/.test(text) ? '' : 'en';
    if (!sl) return [];
    if (sl === 'en' && (text.match(new RegExp(VI_DIACRITIC_RE.source, 'gi')) || []).length > text.length / 40) sl = 'vi';
    const have = new Set((taken || []).map((g) => String(g.source || '').toLowerCase()));
    return (await _wikiMod.suggestGlossarySoon(text, sl, options.targetLang || 'vi')).filter((h) => !have.has(h.source));
  } catch {
    return [];
  }
}

let _checksMod = null;
async function loadChecks() {
  if (!_checksMod) _checksMod = await import(require('url').pathToFileURL(require('path').join(__dirname, '..', 'public', 'js', 'translation-checks.mjs')).href);
  return _checksMod;
}

const openingWords = (text, length) => String(text || '').replace(/\*+/g, '').replace(/\s+/g, ' ').trim().slice(0, length);
// the labelled parts of a structured abstract ("Methods: …")
const ABSTRACT_PART_RE = /^(?:background|introduction|objectives?|aims?|methods?|results?|findings|conclusions?|mục tiêu|đặt vấn đề|đối tượng|phương pháp|kết quả|kết luận)(?!\p{L})[^:：]{0,40}[:：]/iu;

/**
 * The title and the abstract among the blocks of one request: blocks typed as a title, the blocks the app read the paper's
 * title and abstract from (it sends both with every request), and the labelled parts that follow a structured abstract.
 * A handful at most, so reviewing them costs one request.
 */
function frontMatterBlocks(blocks, docContext) {
  const title = openingWords(docContext?.title, 40);
  const abstract = openingWords(docContext?.abstract, 40);
  const found = new Set();
  blocks.forEach((b, i) => {
    const start = openingWords(b.source, 40);
    if (b.type === 'title' || (title.length >= 12 && start === title)) found.add(b);
    else if (abstract.length >= 40 && start === abstract) {
      found.add(b);
      for (let j = i + 1; j <= i + 4 && ABSTRACT_PART_RE.test(openingWords(blocks[j]?.source, 80)); j++) found.add(blocks[j]);
    }
  });
  return [...found].slice(0, 8);
}

const AUTO_REVIEW_WAIT_MS = 45000;

const CJK_MARK = /[。，、：；！？]/;
/** Chinese punctuation slipped into another language ("[5]。" in Hindi): the language's own mark back. */
function ownMarks(text, source, targetLang) {
  const tl = String(targetLang || 'vi').split('-')[0];
  if (tl === 'zh' || tl === 'ja' || CJK_MARK.test(source)) return text;
  return text
    .replace(/[。，、：；！？](?=[\p{L}\p{N}])/gu, '$& ')
    .replace(/[。，、：；！？]/g, (m) => (m === '。' ? (tl === 'hi' ? '।' : '.') : m === '、' ? ',' : m.normalize('NFKC')));
}

/**
 * The reviewer reads drafts against their sources and returns better ones: [block, text] for the answers worth keeping.
 * `careful` (title and abstract, run without being asked) changes only what is wrong and is never waited for long.
 */
async function reviewDrafts(batch, drafts, { options, checks, styleRules, careful = false }) {
  const targetName = LANG_NAMES[options.targetLang] || options.targetLang || 'Tiếng Việt';
  const domainName = getDomainPromptName(options.domain || 'general');
  const glossList = Array.isArray(options.glossary) && options.glossary.length
    ? options.glossary.slice(0, 60).map((g) => `"${g.source}" -> "${g.target}"`).join('; ')
    : 'none';
  const faultsOf = (b, text) => (checks ? checks.blockingIssues(checks.checkTranslation({ source: b.source, translated: text, type: b.type }, options.targetLang)) : []);
  const payload = batch.map((b, j) => {
    const draft = drafts.get(b.id);
    const found = faultsOf(b, draft); // what the rule checks still hold against it: told to the reviewer, not left to be found again
    return { id: String(j + 1), type: b.type, source: b.source, draft, ...(found.length ? { fix: checks.issueNote(found) } : {}) };
  });
  const prompt = [
    `You are a senior academic peer reviewer & editor in "${domainName}" performing Andrew Ng's Reflection step (Critique -> Final Polish) into ${targetName}.`,
    'For each item {id, source, draft}:',
    '1) Critically check the draft against the source for: domain terminology precision, awkward literal translationese/calques, negation/modality accuracy, and formal scholarly flow.',
    'Also check, word by word: nothing of the source left out (titles especially), spelling, agreement of number, gender and case, and that no quantifier changed its scope.',
    careful
      ? "2) These are a paper's title and abstract. Correct only what is wrong (a word of the source left out, a wrong term, a changed meaning, grammar, spelling), add nothing the source does not say, and give a draft that is already right back exactly as it is."
      : '2) Rewrite into a natural, publication-grade final translation.',
    payload.some((p) => p.fix) ? 'An item with a "fix" field has that problem in its draft: correct it.' : '',
    styleRules ? `Language-specific academic style guide: ${styleRules}` : '',
    checks ? checks.GRAMMAR_FIDELITY : '',
    'STRICT RULES:',
    '- Keep ALL LaTeX formulas ($...$, $$...$$), citations ([1], (Author, 2023)), inline **bold** / *italic* / ***bold italic*** typography markers, numbers, units, URLs, and DOIs 100% intact.',
    `- Honor fixed glossary terms strictly: ${glossList}.`,
    '- Never summarize or omit clauses. Return ONLY valid JSON: {"items":[{"id":"...","final":"..."}]}.',
    `INPUT:\n${JSON.stringify(payload)}`
  ].filter(Boolean).join('\n');

  // unasked, so it may only improve: no backup model proofreads, and none of its per-minute allowance is spent on this
  const call = callServerGeminiJson(prompt, careful ? { maxOutputTokens: 8192, timeoutMs: 30000, backup: false } : { maxOutputTokens: 32768 }).catch(() => null);
  let timer;
  const res = careful ? await Promise.race([call, new Promise((give) => { timer = setTimeout(give, AUTO_REVIEW_WAIT_MS, null); })]) : await call;
  clearTimeout(timer);

  const kept = [];
  for (const it of Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : []) {
    if (!it || !it.id || typeof it.final !== 'string' || !it.final.trim()) continue;
    const orig = batch[Number(it.id) - 1];
    if (!orig) continue;
    const draft = drafts.get(orig.id);
    const candidate = ownMarks(normalizeFlowingProse(it.final, orig.source), orig.source, options.targetLang);
    if (checks?.isRunawayTranslation(orig.source, candidate) || isBlockUnderTranslated(orig, candidate, options)) continue;
    // a proofread keeps the length: an answer that drops or adds much is a rewrite gone wrong
    if (careful && (candidate.length < draft.length * 0.7 || candidate.length > draft.length * 1.5)) continue;
    // the review must not make things worse: an answer that fails more checks than the draft is dropped
    if (faultsOf(orig, candidate).length <= faultsOf(orig, draft).length) kept.push([orig, candidate]);
  }
  return kept;
}

async function translateWithGeminiIfConfigured(blocks, options) {
  if (!hasAnyTextLlm()) return null;
  const checks = await loadChecks().catch(() => null);
  const styleRules = checks ? checks.getLangStyleRules(options.targetLang) : '';

  const vocab = await loadVocabMod().catch(() => null);
  const termHints = vocab
    ? await vocab.suggestTerms(blocks.map((b) => (typeof b.source === 'string' ? b.source : '')).join('\n'), options.domain, options.sourceLang, options.targetLang)
    : [];
  const allSource = blocks.map((b) => (typeof b.source === 'string' ? b.source : '')).join('\n');
  const wikiTerms = await wikiHints(allSource, options, [...(options.glossary || []), ...termHints]);
  const hintList = [...termHints, ...wikiTerms];
  const fullGlossary = vocab ? vocab.mergeGlossary(options.glossary, hintList) : [...(options.glossary || []), ...hintList];
  const glossaryTools = await loadGlossaryTools().catch(() => null);
  // Only the entries whose term occurs in THIS request go into the prompt (a short, relevant list is followed much better)
  const glossaryPromptFor = (chunk) =>
    (glossaryTools ? glossaryTools.glossaryForText(fullGlossary, chunk.map((c) => c.source).join('\n')) : fullGlossary)
      .map((g) =>
        g.mode === 'keep'
          ? `- "${g.source}" => KEEP EXACTLY "${g.source}"`
          : g.mode === 'prefer'
            ? `- "${g.source}" => PREFERRED "${g.target}" (domain term list: use it when it fits the context, otherwise translate naturally)`
            : `- "${g.source}" => TRANSLATE AS "${g.target}"`
      )
      .join('\n');

  const toneMap = {
    formal: 'Formal Academic (Học thuật nghiêm túc, văn phong bài báo khoa học chuẩn mực)',
    concise: 'Concise Abstract (Tóm tắt súc tích, cô đọng, lược bỏ từ thừa)',
    accessible: 'Accessible Explanation (Giải thích dễ hiểu, rõ ràng cho người mới tiếp cận lĩnh vực)'
  };

  const translatable = blocks.filter((b) => !isNonTranslatableBlock(b));
  const map = new Map();
  // Standard section headings come from a table: exact, and no request or token spent on them
  const headingTerms = await loadHeadingTerms().catch(() => null);
  const pending = translatable.filter((b) => {
    const heading = headingTerms ? headingTerms.translateStandardHeading(b.source, options.sourceLang, options.targetLang, options.domain) : null;
    if (heading === null) return true;
    map.set(b.id, heading);
    return false;
  });
  // blocks the free machine-translation engine filled in (not the model): the caller must not cache them as model output
  const fallbackIds = new Set();
  const keptIds = new Set(); // journal names, references, addresses: handed back as printed, not to be checked or polished
  const backupIds = new Set(); // translated by a backup model

  const sourceGuess = (() => {
    const all = translatable.map((b) => (typeof b.source === 'string' ? b.source : '')).join(' ');
    return (all.match(new RegExp(VI_DIACRITIC_RE.source, 'gi')) || []).length > all.length / 40 ? 'vi' : 'auto';
  })();
  const buildPrompt = (chunk, strictRetry = false) =>
    [
      'You are an elite academic paper translator.',
      `Target language: ${LANG_NAMES[options.targetLang] || options.targetLang}.`,
      `Academic domain: ${getDomainPromptName(options.domain)}.`,
      options.docContext ? `The paper these blocks come from (context only, never output it): "${options.docContext.title}". ${options.docContext.abstract}` : '',
      `Style/Tone: ${toneMap[options.tone] || toneMap.formal}.`,
      styleRules ? `Language-specific academic style guide: ${styleRules}` : '',
      checks && checks.getDomainStyleNote(options.domain) ? `Field conventions: ${checks.getDomainStyleNote(options.domain)}` : '',
      checks && checks.getSourceLangNote ? checks.getSourceLangNote(options.sourceLang === 'auto' || !options.sourceLang ? sourceGuess : options.sourceLang, options.targetLang) : '',
      checks ? checks.GRAMMAR_FIDELITY : '',
      'If an item has a "fix" field, your previous translation had that problem: correct it.',
      strictRetry
        ? 'URGENT RETRY: Previous pass missed or only partially translated these items. You MUST translate 100% of EVERY sentence and EVERY heading completely into the target language — leaving ZERO untranslated English sentences!'
        : '',
      'CRITICAL RULES:',
      '1. Translate 100% of EVERY SINGLE input item and EVERY SINGLE sentence inside each item — including short headings ("Abstract", "Keywords", "1. Introduction", "5. Conclusion", "References"), section tags ("RESEARCH ARTICLE", "ARTICLE INFORMATION"), captions ("Figure 1...", "Table 1..."), affiliations, bullets, note lines, and copyright notices.',
      '1b. Each item is translated on its own, even when it is only the end of a sentence: never complete it with, or move into it, the text of other items.',
      '1c. A title or heading is translated completely: every noun and qualifier of the source appears in the translation ("air quality" is never just "air").',
      '2. NEVER leave any sentence or clause untranslated in the source language. Only keep proper names, standard acronyms (HSK, TAM, GBL, LMS, HTML), DOIs, URLs, emails, and user glossary "keep" terms verbatim.',
      '3. An entry of the reference list is returned exactly as printed (never translate its title, journal or authors); an item with type "reference" that is ordinary prose is translated in full.',
      '4. For items with type "bullet" or "note-line" that begin with a lead-in title followed by a colon (e.g. "Direct Mapping: ...", "Funding: ..."), translate both the lead-in title and body while keeping the exact "Title: body..." structure.',
      '5. ONLY keep LaTeX math ($...$, $$...$$) if the input ALREADY contains $...$ delimiters. NEVER wrap plain numbers, percentages, means, or sample sizes (like 88.2%, 4.35, n = 68) in $...$ or \\%!',
      '5b. Keep Unicode mathematical letters (𝑁, 𝑝, 𝑡, 𝑑, 𝑇, 𝑔 …), superscripts/subscripts (¹²³⁴⁵⁶, ₀₁₂₃₄₅₆₇₈₉, ²⁺, ³⁺, ⁻¹), chemical formulas (NiFe₂O₄, H₂O, CO₂), Greek letters and symbols (μ_B, ≤ ≥ ± × ∑ …) and script marks such as D_{R} or x^{T} EXACTLY as in the source; never flatten them into plain digits or insert spaces inside formulas.',
      '6. Preserve citation markers like [1], [2, 3], (Author et al., 2025) accurately.',
      '6a. Keep every abbreviation as written; never expand or explain one unless the source does.',
      '6b. Preserve inline typography markers EXACTLY on the corresponding translated words/phrases: keep **bold** as **...**, *italic* as *...*, and ***bold italic*** as ***...***. Keep regular text regular — NEVER strip existing bold/italic markers and NEVER invent bold/italic markers where the source had none.',
      // the ⟦F1⟧ formatting and ⟦N1⟧ footnote markers of a Word paragraph
      /⟦/.test(chunk.map((b) => b.source).join('')) ? '6c. Keep every ⟦...⟧ token exactly as written, each once, at the matching place of the translation.' : '',
      '7. Write smooth, continuous, grammatically natural prose with ZERO typos, ZERO garbled characters, and ZERO stray line breaks.',
      `8. Strictly obey this Glossary (only the entries relevant to this passage are listed):\n${glossaryPromptFor(chunk) || '(none)'}`,
      '9. Return ONLY a valid JSON array of { "id": string, "translated": string } containing EVERY SINGLE input id in the exact same count.',
      `Input blocks:\n${JSON.stringify(chunk)}`
    ]
      .filter(Boolean)
      .join('\n');

  const runChunks = async (list, maxBlocks, maxChars, strictRetry = false, concurrency = 2) => {
    const chunks = buildCharAwareChunks(list, maxBlocks, maxChars);
    let cursor = 0;

    const worker = async () => {
      while (cursor < chunks.length) {
        const rawSlice = chunks[cursor++];
        // Short ids ("1", "2", …) instead of the long block ids: they are sent and returned with every block
        const byShortId = new Map();
        const payload = rawSlice.map((b, j) => {
          const id = String(j + 1);
          byShortId.set(id, b);
          return {
            id,
            ...(b.type && b.type !== 'paragraph' ? { type: b.type } : {}),
            source: normalizeFlowingProse(b.source),
            ...(b.note ? { fix: b.note } : {})
          };
        });
        const parsed = await callServerGeminiJson(buildPrompt(payload, strictRetry), { salvage: true, maxOutputTokens: 32768 });
        const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
        for (const x of items) {
          const orig = byShortId.get(String(x?.id));
          if (!orig || typeof x.translated !== 'string' || !x.translated.trim()) continue;
          const cleaned = normalizeFlowingProse(x.translated, orig.source || '');
          // other items written into a short one: treated as not returned, so it is asked for again (alone, or by the fallback)
          if (checks?.isRunawayTranslation(orig.source || '', cleaned)) continue;
          // Only overwrite an existing translation if the new one is valid (or if none existed yet)
          if (!map.has(orig.id) || !isBlockUnderTranslated(orig, cleaned, options)) {
            map.set(orig.id, cleaned);
            fallbackIds.delete(orig.id);
            if (parsed.fromBackup) backupIds.add(orig.id);
            else backupIds.delete(orig.id);
          }
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, () => worker()));
  };

  // PASS 1: big chunks (<= 40 blocks & <= 12,000 chars): the free tier counts requests, not words
  await runChunks(pending, 40, 12000, false, 2);

  // PASS 2: Strict completeness check -> smaller Gemini retry for ANY missed or partially-English block
  const missedPass1 = pending.filter((b) => isBlockUnderTranslated(b, map.get(b.id), options));
  if (missedPass1.length > 0) {
    await sleep(300);
    // without Gemini only Groq is left, and a request has to fit under its per-minute limit
    const noGemini = !process.env.GEMINI_API_KEY || Date.now() < serverQuotaBlockedUntil;
    await runChunks(missedPass1, 20, noGemini ? 4500 : 6000, true, 1);
  }

  // PASS 3: Guaranteed sentence-aware neural fallback for ANY stubborn remaining missed/leaked block
  const missedPass2 = pending.filter((b) => isBlockUnderTranslated(b, map.get(b.id), options));
  if (missedPass2.length > 0) {
    const fallbackDone = await translateBlocksWithNeuralFallback(missedPass2, options);
    if (Array.isArray(fallbackDone)) {
      for (const fb of fallbackDone) {
        if (fb && fb.id && typeof fb.translated === 'string' && fb.translated.trim()) {
          const orig = missedPass2.find((item) => item.id === fb.id);
          // Accept fallback whenever it fixes the missed/under-translated block
          if (checks?.isRunawayTranslation(orig?.source, fb.translated)) continue;
          if (!map.has(fb.id) || !isBlockUnderTranslated(orig, fb.translated, options)) {
            map.set(fb.id, fb.translated);
            fallbackIds.add(fb.id);
            if (fb.kept) keptIds.add(fb.id);
          }
        }
      }
    }
  }

  // PASS 4: rule-based validation (numbers / digits / length). Re-ask only failing blocks, keep the better answer.
  if (checks && map.size > 0) {
    const bad = [];
    for (const b of pending) {
      const val = map.get(b.id);
      if (!val || keptIds.has(b.id)) continue;
      const iss = checks.blockingIssues(checks.checkTranslation({ source: b.source, translated: val, type: b.type }, options.targetLang));
      if (iss.length) bad.push({ b, count: iss.length, note: checks.issueNote(iss), prev: val, ...checks.repairRank(iss) });
    }
    // a paper full of mentioned words must not push the number / length repairs over the limit
    const redo = checks.pickRepairs(bad);
    if (redo.length > 0 && !isServerQuotaBlocked()) {
      for (const x of redo) map.delete(x.b.id);
      await runChunks(redo.map((x) => ({ ...x.b, note: x.note })), 20, 6000, true, 1);
      for (const x of redo) {
        const nv = map.get(x.b.id);
        const nc = nv ? checks.blockingIssues(checks.checkTranslation({ source: x.b.source, translated: nv, type: x.b.type }, options.targetLang)).length : 99;
        if (!nv || nc >= x.count) map.set(x.b.id, x.prev);
      }
    }
  }

  // PASS 5: the reviewer's pass (Andrew Ng's translation-agent reflection). With the switch on, over the whole text; without
  // it, over the title and the abstract only: what a reader judges a paper by, and where small free models slip most.
  if (map.size > 0 && !isServerQuotaBlocked()) {
    const careful = !options.reflection;
    const reviewable = (b, least) =>
      map.get(b.id) && !keptIds.has(b.id) && b.type !== 'reference' && b.type !== 'copyright' && String(b.source || '').length >= least;
    const targets = !careful
      ? pending.filter((b) => reviewable(b, 35))
      : process.env.AUTO_REVIEW === '0'
        ? []
        : frontMatterBlocks(pending, options.docContext).filter((b) => reviewable(b, 12));
    if (targets.length > 0) {
      const batches = buildCharAwareChunks(targets, 30, 9000);
      let cursor = 0;
      const reviewWorker = async () => {
        while (cursor < batches.length && !isServerQuotaBlocked()) {
          for (const [b, text] of await reviewDrafts(batches[cursor++], map, { options, checks, styleRules, careful })) {
            map.set(b.id, text);
            fallbackIds.delete(b.id);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(2, batches.length) }, reviewWorker));
    }
  }

  if (map.size === 0) return null;

  return blocks.map((b) => {
    if (isNonTranslatableBlock(b)) {
      return { ...b, translated: b.source, edited: false };
    }
    // nothing new for this block: what it held before, unless that is one of those runaway answers
    let val = map.has(b.id) ? map.get(b.id) : (b.translated && !checks?.isRunawayTranslation(b.source, b.translated) ? b.translated : b.source);
    if (typeof val === 'string') {
      val = normalizeFlowingProse(val, b.source);
      if (b.pdfLayout?.isAllCaps) val = val.toUpperCase();
    }
    return { ...b, translated: val, edited: false, translatedBy: fallbackIds.has(b.id) ? 'fallback' : undefined, kept: keptIds.has(b.id) || undefined, uncached: backupIds.has(b.id) || undefined };
  });
}

/**
 * One model call per document: every person / place / organization name gets a fixed target-language spelling, so chunks that
 * are translated in separate requests agree with each other. Returns glossary entries ({source,target,mode}) or [].
 */
async function extractNames(blocks, options) {
  const gt = await loadGlossaryTools();
  const sample = gt.pickNameSample(blocks);
  if (sample.length < 400) return [];
  const sl = options.sourceLang && options.sourceLang !== 'auto' ? LANG_NAMES[options.sourceLang] || options.sourceLang : '';
  const locked = gt.lockedBlocksText(blocks);
  // remembered, so that the same paper gets the same spellings (they enter the glossary, which is part of the cache key)
  const memoKey = JSON.stringify([sample, locked]);
  const memoOpts = { sourceLang: options.sourceLang, targetLang: options.targetLang, domain: 'names' };
  const known = (await getCachedTranslationsBatch([{ idx: 0, text: memoKey }], memoOpts)).get(0);
  if (known) {
    try {
      return JSON.parse(known);
    } catch {
      // unreadable entry: ask the model again
    }
  }
  if (!process.env.GEMINI_API_KEY || isServerQuotaBlocked()) return [];
  const raw = await callServerGeminiJson(gt.buildNamesPrompt(sample, { sourceName: sl, targetName: LANG_NAMES[options.targetLang] || options.targetLang }), { light: true });
  const names = gt.namesToGlossary(raw, sample, locked);
  if (names.length && !raw?.fromBackup) setCachedTranslation(memoKey, JSON.stringify(names), memoOpts);
  return names;
}

/**
 * Optional Step 1 Open-Source Raw MT endpoints:
 *   - DeepLX (OwO-Network/DeepLX): DEEPLX_URL=http://.../translate
 *   - LibreTranslate (LibreTranslate/LibreTranslate): LIBRETRANSLATE_URL=http://.../translate
 */
async function translateViaOpenSourceMt(text, sourceLang, targetLang) {
  const sl = String(sourceLang || 'auto').toLowerCase().split('-')[0];
  const tl = String(targetLang || 'vi').toLowerCase().split('-')[0];

  const deeplxUrl = String(process.env.DEEPLX_URL || '').trim();
  if (deeplxUrl) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const endpoint = /\/translate\/?$/i.test(deeplxUrl) ? deeplxUrl : `${deeplxUrl.replace(/\/+$/, '')}/translate`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          source_lang: sl === 'auto' ? 'AUTO' : sl.toUpperCase(),
          target_lang: tl.toUpperCase()
        }),
        signal: ctl.signal
      });
      if (res.ok) {
        const j = await res.json();
        if (typeof j?.data === 'string' && j.data.trim()) return j.data.trim();
      }
    } catch {
      // fall through cleanly
    } finally {
      clearTimeout(timer);
    }
  }

  const ltUrl = String(process.env.LIBRETRANSLATE_URL || '').trim();
  if (ltUrl) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const endpoint = /\/translate\/?$/i.test(ltUrl) ? ltUrl : `${ltUrl.replace(/\/+$/, '')}/translate`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          q: text,
          source: sl === 'auto' ? 'auto' : sl,
          target: tl,
          format: 'text',
          ...(process.env.LIBRETRANSLATE_API_KEY ? { api_key: process.env.LIBRETRANSLATE_API_KEY } : {})
        }),
        signal: ctl.signal
      });
      if (res.ok) {
        const j = await res.json();
        if (typeof j?.translatedText === 'string' && j.translatedText.trim()) return j.translatedText.trim();
      }
    } catch {
      // fall through cleanly
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

async function translateBlocksWithNeuralFallback(blocks, options) {
  // what a free engine must leave as printed, and terms that depend on the subject (the user's own glossary still wins)
  const freeRules = await loadFreeRules().catch(() => null);
  const documentBlocks = options.documentBlocks || blocks;
  const keep = freeRules ? freeRules.keptByFreeEngine(blocks, documentBlocks) : new Set();
  const context = `${options.docContext?.title || ''}\n${options.docContext?.abstract || ''}`;
  const subject = freeRules ? freeRules.subjectTerms(documentBlocks, { sourceLang: options.sourceLang, targetLang: options.targetLang || 'vi', domain: options.domain, context }) : [];
  if (subject.length) {
    const own = new Set((options.glossary || []).map((g) => String(g.source || '').toLowerCase()));
    options = { ...options, glossary: [...(options.glossary || []), ...subject.filter((t) => !own.has(t.source))] };
  }
  // The free neural engine knows nothing about the field: pin multi-word domain terms through the same masking used for the user glossary
  try {
    const vocab = await loadVocabMod();
    const hints = (await vocab.suggestTerms(blocks.map((b) => (typeof b.source === 'string' ? b.source : '')).join('\n'), options.domain, options.sourceLang, options.targetLang, 60)).filter((h) => h.source.includes(' '));
    options = { ...options, glossary: vocab.mergeGlossary(options.glossary, hints) };
  } catch { /* vocabulary is optional */ }
  // the terms free engines are known to get wrong (the same list as the on-device translator), after the user's own glossary
  if ((options.targetLang || 'vi') === 'vi' && /^(en|auto)/i.test(options.sourceLang || 'auto')) {
    const fixes = await loadAcademicTerms().then((m) => m.EN_VI_TERM_FIXES).catch(() => []);
    const have = new Set((options.glossary || []).map((g) => String(g.source || '').toLowerCase()));
    options = { ...options, glossary: [...(options.glossary || []), ...fixes.filter((f) => !have.has(f.source))] };
  }
  const headingTerms = await loadHeadingTerms().catch(() => null);
  const viGrammar = (options.targetLang || 'vi') === 'vi' ? await loadViGrammar().catch(() => null) : null;
  const queue = [];
  const translatedTextMap = new Map();
  const keptIdx = new Set();
  let successCount = 0;
  blocks.forEach((b, idx) => {
    if (isNonTranslatableBlock(b)) return;
    if (typeof b.source === 'string' && b.source.trim()) {
      // table cells and figure labels that are one of the listed terms, then standard headings
      const cell = headingTerms && /^(tblcell|figtxt)_/.test(String(b.id)) ? headingTerms.translateCellTerm(b.source, options.sourceLang, options.targetLang, options.domain) : null;
      const heading = cell ?? (headingTerms ? headingTerms.translateStandardHeading(b.source, options.sourceLang, options.targetLang, options.domain) : null);
      if (heading !== null) {
        translatedTextMap.set(idx, heading);
        successCount++;
        return;
      }
      if (keep.has(b.id)) {
        translatedTextMap.set(idx, b.source);
        keptIdx.add(idx);
        successCount++;
        return;
      }
      const { masked, tokens } = maskForGtx(b.source, options.glossary);
      queue.push({ idx, kind: 'text', block: b, masked, tokens });
    }
  });

  if (queue.length === 0 && successCount === 0) return null;

  const batches = [];
  let cur = [];
  let curChars = 0;
  for (const item of queue) {
    if (item.masked.length > 3000) {
      if (cur.length) { batches.push(cur); cur = []; curChars = 0; }
      batches.push([item]);
      continue;
    }
    if (cur.length >= 10 || curChars + item.masked.length > 2800) {
      batches.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += item.masked.length;
  }
  if (cur.length) batches.push(cur);

  const finalizeItem = (item, rawTranslated) => {
    if (!rawTranslated) return false;
    let finalStr = restoreFromGtx(rawTranslated, item.tokens);
    if (viGrammar) finalStr = viGrammar.polishVietnamese(finalStr, item.block.source);
    if (item.block.pdfLayout?.isAllCaps) finalStr = finalStr.toUpperCase();
    translatedTextMap.set(item.idx, finalStr);
    successCount++;
    return true;
  };

  let bCursor = 0;
  const BATCH_CONCURRENCY = 2;

  async function batchWorker() {
    while (bCursor < batches.length) {
      const batch = batches[bCursor++];

      // If self-hosted DeepLX or LibreTranslate is configured, try it first per item before public GTX
      if (process.env.DEEPLX_URL || process.env.LIBRETRANSLATE_URL) {
        let allHandled = true;
        for (const item of batch) {
          const osTr = await translateViaOpenSourceMt(item.masked, options.sourceLang, options.targetLang);
          const restored = osTr ? restoreFromGtx(osTr, item.tokens) : '';
          if (restored && !isBlockUnderTranslated(item.block, restored, options)) {
            finalizeItem(item, osTr);
          } else {
            allHandled = false;
            const single = await translateSingleBlockGtx(item.masked, options.sourceLang, options.targetLang);
            const r2 = single ? restoreFromGtx(single, item.tokens) : '';
            if (r2 && !isBlockUnderTranslated(item.block, r2, options)) finalizeItem(item, single);
            else finalizeItem(item, await translateSentenceBySentence(item.masked, options.sourceLang, options.targetLang));
          }
        }
        if (allHandled) continue;
        continue;
      }

      let results = await translateBatchMultiQ(
        batch.map((x) => x.masked),
        options.sourceLang || 'auto',
        options.targetLang || 'vi'
      );
      if (!results) {
        await sleep(350);
        results = await translateBatchMultiQ(
          batch.map((x) => x.masked),
          options.sourceLang || 'auto',
          options.targetLang || 'vi'
        );
      }

      if (results && results.length === batch.length) {
        for (let i = 0; i < batch.length; i++) {
          const restoredCandidate = results[i] ? restoreFromGtx(results[i], batch[i].tokens) : '';
          if (restoredCandidate && !isBlockUnderTranslated(batch[i].block, restoredCandidate, options)) {
            finalizeItem(batch[i], results[i]);
          } else {
            const sentOut = await translateSentenceBySentence(batch[i].masked, options.sourceLang, options.targetLang);
            finalizeItem(batch[i], sentOut || results[i]);
          }
        }
        continue;
      }

      for (const item of batch) {
        let single = await translateSingleBlockGtx(item.masked, options.sourceLang, options.targetLang);
        const restored = single ? restoreFromGtx(single, item.tokens) : '';
        if (!restored || isBlockUnderTranslated(item.block, restored, options)) {
          single = await translateSentenceBySentence(item.masked, options.sourceLang, options.targetLang);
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
      return { ...b, translated: translatedTextMap.get(idx), edited: false, kept: keptIdx.has(idx) || undefined };
    }
    return { ...b, translated: b.translated || b.source, edited: false };
  });
}

async function translateBlocks(blocks, options = {}) {
  if (!Array.isArray(blocks) || !blocks.length) {
    return { blocks: [], engine: 'empty' };
  }

  const glossarySig = Array.isArray(options.glossary) && options.glossary.length
    ? crypto.createHash('sha1').update(options.glossary.map((g) => `${g.source}=${g.mode || ''}:${g.target || ''}`).join('|')).digest('base64url')
    : '';
  const cacheOpts = {
    sourceLang: options.sourceLang || 'auto',
    targetLang: options.targetLang || 'vi',
    domain: options.domain || 'general',
    style: options.tone || options.style || 'academic',
    reflection: Boolean(options.reflection),
    glossarySig,
    // new key space: older entries may hold free-engine output that was cached as if the model had written it
    engine: 'ppp3'
  };

  // PDFMathTranslate Stage 1: 10-class zone lock + Tier-1 RAM & Tier-2 MongoDB cache hit + {v0} formula masking
  const slotMap = new Map();
  // handed back as printed: nothing to translate, an entry of the reference list, or (into English) a passage the author
  // already wrote in English
  const checks = await loadChecks().catch(() => null);
  const asPrinted = (b) => isNonTranslatableBlock(b) || shouldSkipPdf2zhBlock(b) || Boolean(checks?.isReferenceEntry(b)) || (cacheOpts.targetLang.split('-')[0] === 'en' && isAlreadyEnglish(b.source));
  const candidates = [];
  blocks.forEach((b, idx) => {
    if (asPrinted(b) || typeof b.source !== 'string' || !b.source.trim()) {
      return;
    }
    candidates.push({ idx, text: b.source });
  });
  // The paper's context and the neighbouring paragraphs go into the same prompt, so they are part of the key: nobody can plant
  // a translation for others by sending a crafted context or an instruction paragraph. The same paper uploaded again still hits.
  cacheOpts.contextSig = crypto.createHash('sha1')
    .update(JSON.stringify([options.docContext?.title || '', options.docContext?.abstract || '', candidates.map((c) => c.text)]))
    .digest('base64url');

  const cachedMap = options.skipCache // an explicit "translate again"
    ? new Map()
    : await getCachedTranslationsBatch(candidates, cacheOpts);
  // answers stored before runaway ones were refused are looked up again
  const runaway = (source, value) => Boolean(checks?.isRunawayTranslation(source, value));
  for (const [idx, value] of cachedMap) if (runaway(blocks[idx]?.source, value)) cachedMap.delete(idx);
  const previous = (b) => (b.translated && !runaway(b.source, b.translated) ? b.translated : b.source);

  const toTranslate = [];
  const toTranslateOrigIdx = [];

  for (const { idx } of candidates) {
    if (cachedMap.has(idx)) continue;
    const b = blocks[idx];
    const { masked, slots } = maskFormulasPdf2zh(b.source);
    if (slots.length > 0) {
      slotMap.set(idx, slots);
      toTranslate.push({ ...b, source: masked });
    } else {
      toTranslate.push(b);
    }
    toTranslateOrigIdx.push(idx);
  }

  if (toTranslate.length === 0) {
    return {
      blocks: blocks.map((b, idx) => ({
        ...b,
        translated: cachedMap.has(idx) ? cachedMap.get(idx) : (asPrinted(b) ? b.source : previous(b)),
        edited: false,
        ...(cachedMap.has(idx) ? { translatedBy: undefined, kept: undefined } : {}) // the model's work, whatever the block held before
      })),
      engine: cachedMap.size > 0 ? 'pdf2zh-cache' : 'passthrough'
    };
  }

  const inDocument = { ...options, documentBlocks: blocks };
  let translatedSlice = await translateWithGeminiIfConfigured(toTranslate, inDocument);
  let engine = 'gemini-api';
  if (!translatedSlice) {
    translatedSlice = await translateBlocksWithNeuralFallback(toTranslate, inDocument);
    engine = translatedSlice ? 'neural-translator' : 'offline-passthrough';
  }

  // PDFMathTranslate Stage 2: Restore {v0} formulas with fuzzy recovery + populate SHA-256 LRU cache
  const resultMap = new Map(cachedMap);
  const fallbackIdx = new Set();
  const keptIdx = new Set();
  if (Array.isArray(translatedSlice)) {
    translatedSlice.forEach((tb, k) => {
      const origIdx = toTranslateOrigIdx[k];
      const origBlk = blocks[origIdx];
      let trText = typeof tb?.translated === 'string' ? tb.translated : origBlk.source;
      const slots = slotMap.get(origIdx);
      if (slots && slots.length) {
        trText = unmaskFormulasPdf2zh(trText, slots);
      }
      if (runaway(origBlk.source, trText)) trText = origBlk.source;
      resultMap.set(origIdx, trText);
      if (tb?.kept) keptIdx.add(origIdx);
      const changed = Boolean(trText) && trText.trim() !== origBlk.source.trim();
      if (engine !== 'gemini-api' || tb?.translatedBy === 'fallback') {
        if (changed) fallbackIdx.add(origIdx); // free-engine text: never cached as if the model had written it
      } else if (changed && !tb?.uncached) {
        setCachedTranslation(origBlk.source, trText, cacheOpts);
      }
    });
  }

  return {
    blocks: blocks.map((b, idx) => ({
      ...b,
      translated: resultMap.has(idx)
        ? resultMap.get(idx)
        : (asPrinted(b) ? b.source : previous(b)),
      edited: false,
      translatedBy: fallbackIdx.has(idx) || keptIdx.has(idx) ? 'fallback' : undefined,
      kept: keptIdx.has(idx) || undefined
    })),
    engine,
    model: engine === 'gemini-api' ? lastServerModel || undefined : undefined
  };
}

async function generateAcademicSummary(doc) {
  const blocks = doc?.blocks || [];
  const fullText = blocks
    .map((b) => (typeof b.translated === 'string' && b.translated.trim() ? b.translated : typeof b.source === 'string' ? b.source : ''))
    .filter(Boolean)
    .join('\n\n');

  if (hasAnyTextLlm() && fullText.length > 40) {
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

async function explainAcademicTerm(phrase, domain = 'general') {
  const clean = (phrase || '').trim();
  if (hasAnyTextLlm() && clean) {
    const prompt = [
      `Giải thích ngắn gọn, chuẩn xác thuật ngữ học thuật "${clean}" trong chuyên ngành ${getDomainPromptName(domain)} bằng tiếng Việt.`,
      'Trả về DUY NHẤT JSON: {"term":"...","domain":"...","definition":"...","usage":"..."}'
    ].join('\n');
    const res = await callServerGeminiJson(prompt);
    if (res && res.definition) return { phrase: clean, ...res, matchedDictionary: true };
  }

  return {
    phrase: clean,
    term: clean,
    domain: getDomainLabel(domain),
    definition: `Thuật ngữ chuyên ngành "${clean}" thuộc lĩnh vực ${getDomainLabel(domain)}.`,
    usage: `Bạn vẫn có thể ghim ngay "${clean}" vào Từ điển thuật ngữ (Glossary) để cố định cách dịch cho toàn bộ tài liệu.`,
    matchedDictionary: false
  };
}

/**
 * Gemini Vision OCR for raster figures using the SERVER-side GEMINI_API_KEY (users need no key of their own).
 * Returns { available, items: [{ text, box: [ymin,xmin,ymax,xmax] 0-1000, lines, bold }] }.
 */
async function ocrFigureImage(imageDataUrl) {
  if (!process.env.GEMINI_API_KEY) return { available: false, items: [] };
  const m = String(imageDataUrl || '').match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return { available: true, items: [] };
  const prompt = [
    'You are an OCR engine for figures in academic papers (charts, diagrams, screenshots, scanned pages).',
    'Find EVERY piece of readable text in the image: titles, axis names, legends, node/box labels, annotations, callouts, table cells.',
    'Return ONLY a JSON object: {"items": [{"text": string, "box_2d": [ymin, xmin, ymax, xmax], "lines": number, "bold": boolean}]}.',
    'Rules:',
    '- box_2d is a TIGHT box around that label, coordinates normalized to 0-1000 (top-left origin).',
    '- A label that wraps over several lines is ONE item (join its words with single spaces) and "lines" is its line count.',
    '- Copy the text EXACTLY as printed, in its original language. Do not translate, correct or invent text.',
    '- Skip pure numbers, tick values and decorative symbols. Skip text you cannot read confidently.',
    '- Skip logos, organization / brand wordmarks, watermarks, signatures and page furniture. They must never be translated.',
    '- If there is no text, return {"items": []}.'
  ].join('\n');
  const raw = await callServerGeminiJson(prompt, { images: [{ mime: m[1].toLowerCase().replace('jpg', 'jpeg'), data: m[2] }] });
  if (raw === null) return { available: true, items: [], failed: true };
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  const flatBox = (b) => (Array.isArray(b) && Array.isArray(b[0]) ? b[0] : b); // tolerate [[y0,x0,y1,x1]]
  const items = arr
    .filter((it) => it && typeof it.text === 'string' && it.text.trim() && Array.isArray(flatBox(it.box_2d)) && flatBox(it.box_2d).length === 4)
    .map((it) => ({
      text: it.text.replace(/\s+/g, ' ').trim(),
      box: flatBox(it.box_2d).map((v) => Math.max(0, Math.min(1000, Number(v) || 0))),
      lines: Math.max(1, Math.round(Number(it.lines) || 1)),
      bold: Boolean(it.bold)
    }));
  return { available: true, items };
}

const PAGE_OCR_PROMPT = "You are an OCR engine for scanned pages of documents and academic papers.\nRead the WHOLE page and return its text as blocks in natural reading order (multi-column pages: finish the left column before the right one).\nReturn ONLY a JSON object: {\"blocks\": [{\"type\": \"title\"|\"heading\"|\"paragraph\"|\"list\"|\"caption\"|\"table\"|\"reference\", \"text\": string}]}.\nRules:\n- One block per paragraph / heading / list item / caption. Join the lines of a paragraph with single spaces and join words hyphenated across lines.\n- A \"table\" block holds the table as plain text, one row per line, cells separated by \" | \".\n- Copy the text EXACTLY as printed, in its original language. Do not translate, correct, summarise or invent text.\n- Write inline formulas as $...$ LaTeX; a displayed equation is its own paragraph block written as $$...$$.\n- Skip running headers, running footers, page numbers, watermarks, logos and stamps.\n- Skip text you cannot read confidently. If the page has no text, return {\"blocks\": []}.";

/** Gemini Vision OCR of one scanned page (server-side key). Returns { available, blocks: [{ type, text }] }. */
async function ocrPageImage(imageDataUrl) {
  if (!process.env.GEMINI_API_KEY) return { available: false, blocks: [] };
  const m = String(imageDataUrl || '').match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return { available: true, blocks: [] };
  const raw = await callServerGeminiJson(PAGE_OCR_PROMPT, { images: [{ mime: m[1].toLowerCase().replace('jpg', 'jpeg'), data: m[2] }] });
  if (raw === null) return { available: true, blocks: [], failed: true };
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.blocks) ? raw.blocks : [];
  const ok = new Set(['title', 'heading', 'paragraph', 'list', 'caption', 'table', 'reference']);
  const blocks = arr
    .filter((b) => b && typeof b.text === 'string' && b.text.trim())
    .map((b) => ({ type: ok.has(b.type) ? b.type : 'paragraph', text: b.type === 'table' ? b.text.trim() : b.text.replace(/\s+/g, ' ').trim() }));
  return { available: true, blocks };
}

function buildMathPromptServer(items) {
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
 * Gemini Vision transcription of equation crops (kind=display -> latex) and damaged paragraphs (kind=text -> text) with the
 * SERVER-side key. items: [{ kind, imageDataUrl, hint }]. Returns { available, items: [{ n, latex?, text? }] }.
 */
async function transcribeMathImages(items) {
  if (!process.env.GEMINI_API_KEY) return { available: false, items: [] };
  const images = [];
  for (const it of items) {
    const m = String(it.imageDataUrl || '').match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) return { available: true, items: [] };
    images.push({ mime: m[1].toLowerCase().replace('jpg', 'jpeg'), data: m[2] });
  }
  const raw = await callServerGeminiJson(buildMathPromptServer(items.map((it) => ({ kind: it.kind, hint: it.hint }))), { images });
  if (raw === null) return { available: true, items: [], failed: true };
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  return { available: true, items: arr.filter((r) => r && Number.isFinite(Number(r.n))).map((r) => ({ n: Number(r.n), latex: typeof r.latex === 'string' ? r.latex : undefined, text: typeof r.text === 'string' ? r.text : undefined })) };
}

/**
 * Grounded Chat-with-Paper (RAG): answers a researcher's question strictly from top-K retrieved passages,
 * citing exact page numbers [Trang X] so the UI can jump straight to the supporting paragraph.
 */
async function answerPaperQuestion(question, passages = [], docMeta = {}) {
  const q = String(question || '').trim();
  if (!q) return { answer: 'Vui lòng nhập câu hỏi về bài báo.', citedPages: [] };
  const cleanPassages = (Array.isArray(passages) ? passages : [])
    .slice(0, 10)
    .map((p, idx) => ({
      idx: idx + 1,
      page: Number(p.page) || 1,
      blockId: String(p.blockId || ''),
      text: String(p.text || '').replace(/\s+/g, ' ').trim().slice(0, 1200)
    }))
    .filter((p) => p.text.length > 0);

  if (!cleanPassages.length) {
    return { answer: 'Chưa tìm thấy đoạn nội dung liên quan trong bài báo hiện tại.', citedPages: [] };
  }

  const citedPages = [...new Set(cleanPassages.map((p) => p.page))].sort((a, b) => a - b);

  if (hasAnyTextLlm() && !isServerQuotaBlocked()) {
    const contextText = cleanPassages
      .map((p) => `[Đoạn ${p.idx} · Trang ${p.page}]: ${p.text}`)
      .join('\n\n');
    const prompt = [
      'Bạn là trợ lý nghiên cứu học thuật trả lời câu hỏi dựa TUYỆT ĐỐI trên các đoạn trích từ bài báo bên dưới.',
      'Quy tắc:',
      '- Trả lời bằng tiếng Việt rõ ràng, súc tích, chuẩn học thuật (dùng gạch đầu dòng nếu có nhiều ý).',
      '- Ghi rõ nguồn dẫn dạng [Trang X] sau mỗi luận điểm quan trọng dựa trên đúng số trang được cung cấp.',
      '- Nếu các đoạn trích không chứa thông tin để trả lời, nói thẳng "Bài báo không đề cập chi tiết vấn đề này trong các đoạn trích tìm thấy." (tuyệt đối không bịa đặt).',
      'Trả về DUY NHẤT JSON: {"answer": "...", "citedPages": [1, 2]}',
      `Tiêu đề bài báo: ${String(docMeta.title || '')}`,
      `Câu hỏi của người nghiên cứu: ${q}`,
      `Các đoạn trích liên quan:\n${contextText}`
    ].join('\n');
    const res = await callServerGeminiJson(prompt).catch(() => null);
    if (res && typeof res.answer === 'string' && res.answer.trim()) {
      const pages = Array.isArray(res.citedPages) && res.citedPages.length
        ? res.citedPages.map(Number).filter((n) => n > 0)
        : citedPages;
      return { answer: res.answer.trim(), citedPages: pages, engine: 'gemini-rag' };
    }
  }

  // Honest grounded extractive fallback when offline or rate-limited
  const bullets = cleanPassages
    .slice(0, 3)
    .map((p) => `• **[Trang ${p.page}]** ${p.text.slice(0, 260)}${p.text.length > 260 ? '…' : ''}`)
    .join('\n');
  return {
    answer: `Các đoạn liên quan nhất trong bài báo cho câu hỏi của bạn:\n${bullets}`,
    citedPages: citedPages.slice(0, 3),
    engine: 'extractive-rag'
  };
}

module.exports = {
  callServerGeminiJson,
  extractNames,
  transcribeMathImages,
  isServerQuotaBlocked,
  ocrFigureImage,
  ocrPageImage,
  translateBlocks,
  generateAcademicSummary,
  explainAcademicTerm,
  answerPaperQuestion,
  isNonTranslatableBlock,
  isBlockUnderTranslated,
  LANG_NAMES,
  DOMAIN_LABELS
};
