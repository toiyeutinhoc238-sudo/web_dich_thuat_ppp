// Domain term hints built from the vocabulary lists (see scripts/build-vocab.js). Shared by the browser and the Node server.
// The data file (vocab-data.mjs) is optional: when it is missing every function quietly returns no hints.

let dataPromise = null;
export function loadVocab() {
  if (!dataPromise) dataPromise = import('./vocab-data.mjs').then((m) => m.default || {}).catch(() => ({}));
  return dataPromise;
}

const VI_DIAC = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
const WORD = /[\p{L}\p{N}'’-]+/gu;
const indexCache = new Map();

const firstAlt = (s) => String(s).split(/\s*[\/;]\s*|,\s+(?=[a-zà-ỹ])/i)[0].trim();

function buildIndex(data, domain, reverse) {
  const key = `${domain}|${reverse ? 'r' : 'f'}`;
  if (indexCache.has(key)) return indexCache.get(key);
  const map = new Map();
  for (const bundle of Object.values(data)) {
    if (!bundle.domains?.includes(domain)) continue;
    for (const [en, vi] of bundle.pairs) {
      if (!reverse) {
        const k = en.toLowerCase().replace(/\s+/g, ' ');
        const words = k.split(' ').length;
        if (words === 1 && k.length < 6) continue; // short single words are too ambiguous out of context
        if (!map.has(k)) map.set(k, firstAlt(vi));
      } else {
        for (const alt of String(vi).split(/\s*[,;\/]\s*/)) {
          const k = alt.toLowerCase().replace(/\s+/g, ' ').trim();
          if (!k) continue;
          const words = k.split(' ').length;
          if (words === 1 && k.length < 7) continue;
          let target = firstAlt(en);
          // list data comes from PDFs: a word broken by a stray space ("Vo lume") is no usable term, and a lower-case term gets a lower-case answer
          if (/^\p{L}{1,2} \p{Ll}{3,}$/u.test(target)) continue;
          if (!/\p{Lu}/u.test(k) && /^\p{Lu}\p{Ll}+$/u.test(target)) target = target[0].toLowerCase() + target.slice(1);
          if (!map.has(k)) map.set(k, target);
        }
      }
    }
  }
  indexCache.set(key, map);
  return map;
}

/**
 * Terms from the domain lists that appear in `text`, as glossary entries { source, target, mode: 'prefer' }.
 * Directions supported: English -> Vietnamese and Vietnamese -> English.
 */
export async function suggestTerms(text, domain, sourceLang, targetLang, max = 30) {
  try {
    const t = String(text || '');
    if (!t.trim() || !domain || domain === 'general') return [];
    let src = sourceLang;
    if (!src || src === 'auto') src = (t.match(new RegExp(VI_DIAC.source, 'gi')) || []).length > t.length / 60 ? 'vi' : 'en';
    let reverse;
    if (src === 'en' && targetLang === 'vi') reverse = false;
    else if (src === 'vi' && targetLang === 'en') reverse = true;
    else return [];
    const data = await loadVocab();
    if (!data || !Object.keys(data).length) return [];
    const index = buildIndex(data, domain, reverse);
    if (!index.size) return [];
    const toks = (t.toLowerCase().match(WORD) || []);
    const maxN = reverse ? 7 : 6;
    const found = new Map();
    for (let i = 0; i < toks.length; i++) {
      for (let n = Math.min(maxN, toks.length - i); n >= 1; n--) {
        const phrase = toks.slice(i, i + n).join(' ');
        let hit = index.get(phrase);
        if (!hit && n === 1 && !reverse && phrase.endsWith('s')) hit = index.get(phrase.slice(0, -1)); // simple plural
        if (hit) {
          if (!found.has(phrase)) found.set(phrase, { source: phrase, target: hit, mode: 'prefer' });
          i += n - 1;
          break;
        }
      }
    }
    return [...found.values()].sort((a, b) => b.source.length - a.source.length).slice(0, max);
  } catch {
    return [];
  }
}

/** Merge hints into a user glossary (user entries win). */
export function mergeGlossary(userGlossary, hints) {
  const have = new Set((userGlossary || []).map((g) => String(g.source || '').toLowerCase()));
  return [...(userGlossary || []), ...hints.filter((h) => !have.has(h.source))];
}
