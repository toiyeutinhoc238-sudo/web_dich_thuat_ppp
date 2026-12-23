'use strict';
/**
 * JavaScript port of parts of PDFMathTranslate (pdf2zh)
 * Original: https://github.com/Byaidu/PDFMathTranslate  (c) Byaidu and contributors
 * Licence : GNU Affero General Public License v3.0 (see ../LICENSE). This file is a
 *           derivative work and is therefore also AGPL-3.0-or-later.
 *
 * Ported from pdf2zh/converter.py (TranslateConverter.receive_layout):
 *   - vflag()            -> isFormulaChar()   (default vfont regex + vchar categories, verbatim logic)
 *   - "{v%d}" markers     -> VMARK_RE / restoreFormulaMarks()  (re.match r"\{\s*v([\d\s]+)\}", IGNORECASE)
 *   - worker()            -> isUntranslatable() (blank or a lone {vN} is never sent to the translator)
 *   - LANG_LINEHEIGHT_MAP -> LANG_LINEHEIGHT_MAP / defaultLineHeight()
 * Ported from pdf2zh/high_level.py: vcls = abandon, figure, table, isolate_formula, formula_caption
 * Ported from pdf2zh/cache.py: cache key = (engine, sorted-JSON params, original text)
 *
 * Adaptations (cannot be literal): pdfminer LTChar streams do not exist in this app, so formula
 * detection that pdf2zh does per glyph is applied here to font names / characters coming from
 * pdf.js, and text-level masking (maskFormulasPdf2zh) is an addition of this project.
 */

const crypto = require('crypto');
let storeCache = null;
function getStoreCache() {
  if (storeCache === null) {
    try {
      const st = require('./store');
      storeCache = typeof st.lookupCacheGetMany === 'function' && typeof st.lookupCacheSet === 'function' ? st : false;
    } catch {
      storeCache = false;
    }
  }
  return storeCache || null;
}

const PERSIST_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days in MongoDB Atlas lookup_cache

// converter.py vflag(): default font-name rule, applied with re.match (anchored at the start)
const PDF2ZH_VFONT_RE = /^(?:CM[^R]|MS.M|XY|MT|BL|RM|EU|LA|RS|LINE|LCIRCLE|TeX-|rsfs|txsy|wasy|stmary|.*Mono|.*Code|.*Ital|.*Sym|.*Math)/;

// high_level.py: vcls = ["abandon","figure","table","isolate_formula","formula_caption"] are layout classes
// pdf2zh leaves untouched. This app additionally never translates equation/math blocks.
const PDF2ZH_SKIP_TYPES = new Set(['abandon', 'figure', 'isolate_formula', 'formula_caption', 'equation', 'math', 'running-header', 'running-footer']);

// converter.py LANG_LINEHEIGHT_MAP
const LANG_LINEHEIGHT_MAP = {
  'zh-cn': 1.4, 'zh-tw': 1.4, 'zh-hans': 1.4, 'zh-hant': 1.4, zh: 1.4,
  ja: 1.1, ko: 1.2, en: 1.2, ar: 1.0, ru: 0.8, uk: 0.8, ta: 0.8
};
function defaultLineHeight(lang) {
  const v = LANG_LINEHEIGHT_MAP[String(lang || '').toLowerCase()];
  return v === undefined ? 1.1 : v;
}

// converter.py: formula marker "{v12}" as the translator may return it ("{ v 1 2 }", "{V3}")
const VMARK_RE = /\{\s*v([\d\s]+)\}/gi;

/** converter.py vflag(font, char) with the default vfont/vchar rules. */
function isFormulaChar(font, char) {
  font = String(font == null ? '' : font);
  font = font.split('+').pop();
  if (/^\(cid:/.test(char || '')) return true;
  if (PDF2ZH_VFONT_RE.test(font)) return true;
  if (char && char !== ' ') {
    const cp = char.codePointAt(0);
    if (cp >= 0x370 && cp < 0x400) return true; // Greek
    // Lm, Mn, Sk, Sm, Zl, Zp, Zs
    if (/^[\p{Lm}\p{Mn}\p{Sk}\p{Sm}\p{Zl}\p{Zp}\p{Zs}]/u.test(char)) return true;
  }
  return false;
}

/** converter.py worker(): blank text and a lone {vN} are returned unchanged, never translated. */
function isUntranslatable(s) {
  return !String(s || '').trim() || /^\{v\d+\}$/.test(s);
}

/**
 * Restore {vN} markers using the recorded originals (converter.py replaces markers by the original
 * glyph run; an out-of-range id is skipped, as in "except Exception: continue").
 */
function restoreFormulaMarks(translated, originals) {
  return String(translated || '').replace(VMARK_RE, (m, id) => {
    const n = parseInt(String(id).replace(/\s/g, ''), 10);
    return Number.isInteger(n) && n >= 0 && n < originals.length ? originals[n] : '';
  });
}

// Bounded LRU translation cache (5,000 entries ≈ 3-5 MB RAM max, safe on Render Free 512 MB)
const MAX_CACHE_ENTRIES = 5000;
const translationCache = new Map();

// cache.py: TranslationCache key = (translate_engine, json.dumps(sorted params), original_text)
function sortRecursively(o) {
  if (Array.isArray(o)) return o.map(sortRecursively);
  if (o && typeof o === 'object') {
    const r = {};
    for (const k of Object.keys(o).sort()) r[k] = sortRecursively(o[k]);
    return r;
  }
  return o;
}
function makeCacheKey(text, opts = {}) {
  const params = sortRecursively({
    sourceLang: opts.sourceLang || 'auto',
    targetLang: opts.targetLang || 'vi',
    domain: opts.domain || 'general',
    style: opts.style || 'academic',
    reflection: !!opts.reflection,
    glossarySig: opts.glossarySig || ''
  });
  const payload = [opts.engine || 'ppp', JSON.stringify(params), String(text || '').trim()].join('\u0001');
  return crypto.createHash('sha256').update(payload).digest('base64url');
}

function getCachedTranslation(text, opts = {}) {
  const key = makeCacheKey(text, opts);
  if (!translationCache.has(key)) return null;
  const val = translationCache.get(key);
  // Refresh LRU recency
  translationCache.delete(key);
  translationCache.set(key, val);
  return val;
}

function setCachedTranslation(text, translated, opts = {}) {
  if (!text || !translated || String(text).trim() === String(translated).trim()) return;
  const key = makeCacheKey(text, opts);
  if (translationCache.has(key)) translationCache.delete(key);
  translationCache.set(key, translated);
  if (translationCache.size > MAX_CACHE_ENTRIES) {
    const oldest = translationCache.keys().next().value;
    if (oldest !== undefined) translationCache.delete(oldest);
  }
  // Tier-2 non-blocking write-through to MongoDB Atlas persistent cache (survives Render restarts)
  const st = getStoreCache();
  if (st) {
    Promise.resolve(st.lookupCacheSet(`tr:${key}`, { t: translated }, PERSIST_TTL_MS)).catch(() => {});
  }
}

/**
 * Batch lookup across Tier-1 RAM LRU + Tier-2 MongoDB Atlas persistent cache.
 * Returns Map<index, translatedString> for all hits.
 */
async function getCachedTranslationsBatch(entries, opts = {}) {
  const hits = new Map();
  const missed = [];
  for (const { idx, text } of entries) {
    const ram = getCachedTranslation(text, opts);
    if (ram) hits.set(idx, ram);
    else missed.push({ idx, text, key: makeCacheKey(text, opts) });
  }
  if (!missed.length) return hits;
  const st = getStoreCache();
  if (!st) return hits;
  try {
    const mongoMap = await st.lookupCacheGetMany(missed.map((m) => `tr:${m.key}`));
    if (mongoMap && typeof mongoMap.get === 'function') {
      for (const m of missed) {
        const rec = mongoMap.get(`tr:${m.key}`);
        if (rec && typeof rec.t === 'string' && rec.t.trim()) {
          hits.set(m.idx, rec.t);
          // Warm Tier-1 RAM LRU
          translationCache.set(m.key, rec.t);
        }
      }
    }
  } catch {
    // non-fatal: proceed to live translation
  }
  return hits;
}

function clearTranslationCache() {
  translationCache.clear();
}

/**
 * PDFMathTranslate-style `{v0}`, `{v1}` formula placeholder masking.
 * Protects:
 *  - Display & inline LaTeX: $$...$$, $...$, \[...\], \(...\)
 *  - Chemical/scientific formulas with Unicode sub/superscripts: NiFe₂O₄, Ni²⁺, cm⁻¹, 10⁻⁴, μ_B
 * Returns { masked, slots: [{ token, raw }] }.
 */
const FORMULA_MASK_RE = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$\n]{1,240}?\$|(?:[A-Z][a-z]?(?:[₀-₉]+|[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+)){2,}|[A-Za-zµμΩ]{1,6}[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]{1,4}|10[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]{1,4})/g;

function maskFormulasPdf2zh(text) {
  const src = String(text || '');
  if (!src) return { masked: '', slots: [] };
  const slots = [];
  const masked = src.replace(FORMULA_MASK_RE, (raw) => {
    const idx = slots.length;
    const token = `{v${idx}}`;
    slots.push({ idx, token, raw });
    return token;
  });
  return { masked, slots };
}

/**
 * Restores `{v0}`, `{v1}` placeholders back into the translated string.
 * Includes PDFMathTranslate's fuzzy recovery for LLMs that insert spaces (`{ v 0 }`),
 * change case (`{V0}`), or convert braces (`[v0]` / `(v0)`).
 */
function unmaskFormulasPdf2zh(translated, slots) {
  let out = String(translated || '');
  if (!out || !Array.isArray(slots) || !slots.length) return out;
  const seen = new Set();
  out = out.replace(VMARK_RE, (m, id) => {
    const n = parseInt(String(id).replace(/\s/g, ''), 10);
    if (Number.isInteger(n) && slots[n]) { seen.add(n); return slots[n].raw; }
    return '';
  });
  // A dropped marker would lose the formula: keep it (project addition, pdf2zh re-inserts glyphs by layout)
  for (const sl of slots) if (!seen.has(sl.idx) && !out.includes(sl.raw)) out = out.trim() + ' ' + sl.raw;
  return out;
}

function isPdf2zhFormulaFont(fontName = '') {
  return isFormulaChar(fontName, '');
}

function shouldSkipPdf2zhBlock(blk) {
  if (!blk || typeof blk !== 'object') return true;
  if (PDF2ZH_SKIP_TYPES.has(blk.type)) return true;
  if (blk.pdfLayout?.aiClass && PDF2ZH_SKIP_TYPES.has(blk.pdfLayout.aiClass)) return true;
  return false;
}

module.exports = {
  PDF2ZH_VFONT_RE,
  PDF2ZH_SKIP_TYPES,
  LANG_LINEHEIGHT_MAP,
  defaultLineHeight,
  isFormulaChar,
  isUntranslatable,
  restoreFormulaMarks,
  makeCacheKey,
  isPdf2zhFormulaFont,
  shouldSkipPdf2zhBlock,
  maskFormulasPdf2zh,
  unmaskFormulasPdf2zh,
  getCachedTranslation,
  getCachedTranslationsBatch,
  setCachedTranslation,
  clearTranslationCache
};
