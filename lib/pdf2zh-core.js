'use strict';
/**
 * PDFMathTranslate (Byaidu/PDFMathTranslate / pdf2zh) Core Engine Port for PPP Translate
 *
 * Implements the battle-tested core mechanisms of PDFMathTranslate in pure Node.js (0 Python/PyTorch RAM overhead):
 *  1. Formula font & glyph classifier (vfont / vchar) — protects math fonts (CM*, MSAM/MSBM, STIX, CambriaMath, Symbol, etc.).
 *  2. Exact `{v0}`, `{v1}` formula placeholder masking + fuzzy recovery (handles LLM spacing `{ v 0 }`, case `{V0}`, etc.).
 *  3. Strict 10-class DocLayout zone lock (never translates `abandon`, `isolate_formula`, `equation`, `math`, `figure`).
 *  4. Fast bounded SHA-256 translation cache (5,000 entries LRU) keyed by (sourceLang, targetLang, domain, style, text).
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

// Exact PDFMathTranslate vfont pattern (TeX / Math / Symbol fonts)
const PDF2ZH_VFONT_RE = /(?:CM[A-Z]+|MS[AB]M|Euclid|Symbol|Math|CambriaMath|STIX|XITS|MTExtra|MarVoSym|Wingdings|Webdings|Dingbats|LMMath|CMSY|CMMI|CMEX|MTMI|MTSY|Mathematica|TeXGyre.*Math)/i;

// Exact PDFMathTranslate skip block types (10-class DocLayout zone lock)
const PDF2ZH_SKIP_TYPES = new Set(['equation', 'math', 'figure', 'abandon', 'isolate_formula', 'running-header', 'running-footer']);

// Bounded LRU translation cache (5,000 entries ≈ 3-5 MB RAM max, safe on Render Free 512 MB)
const MAX_CACHE_ENTRIES = 5000;
const translationCache = new Map();

function makeCacheKey(text, opts = {}) {
  const payload = [
    opts.sourceLang || 'auto',
    opts.targetLang || 'vi',
    opts.domain || 'general',
    opts.style || 'academic',
    opts.reflection ? 'ref1' : 'ref0',
    opts.glossarySig || '',
    String(text || '').trim()
  ].join('\u0001');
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
  for (let i = slots.length - 1; i >= 0; i--) {
    const { idx, raw } = slots[i];
    // Match exact {v0}, or fuzzy { v 0 }, {V0}, [v0], (v0)
    const fuzzyRe = new RegExp(`[{\\[\\(]\\s*[vV]\\s*${idx}\\s*[}\\]\\)]`, 'g');
    if (fuzzyRe.test(out)) {
      out = out.replace(fuzzyRe, () => raw);
    } else if (!out.includes(raw)) {
      // If translator completely dropped a formula token, append safely so scientific meaning is never lost
      out = `${out.trim()} ${raw}`;
    }
  }
  return out;
}

function isPdf2zhFormulaFont(fontName = '') {
  return PDF2ZH_VFONT_RE.test(String(fontName || ''));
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
  isPdf2zhFormulaFont,
  shouldSkipPdf2zhBlock,
  maskFormulasPdf2zh,
  unmaskFormulasPdf2zh,
  getCachedTranslation,
  getCachedTranslationsBatch,
  setCachedTranslation,
  clearTranslationCache
};
