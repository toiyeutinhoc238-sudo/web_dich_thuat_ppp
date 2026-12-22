/**
 * Word & Academic Phrase Dictionary Lookups (browser & Node server; 0 API key):
 *  - Priority 0 (Server): MongoDB Atlas `dictionary_entries` (Kaikki / skypediacode EN-VI / FreeDict, <10ms, 0 MB RAM)
 *  - Tier 1 (Online):     freedictionaryapi.com (Wiktionary) + Wiktionary REST API + api.dictionaryapi.dev (IPA + audio)
 *  - Tier 2 (Offline):    bundled EN↔VI wordlists & example sentences
 * Best effort: any failure or timeout just returns null and the popover shows its other sections.
 */
import { cget, cset } from './lookup-cache.mjs';
import { offlineTranslations, offlineExamples, offlineReading } from './wordlist.mjs';
const ISO3 = { zh: 'cmn' }; // freedictionaryapi uses ISO 639-3 for Chinese

let mongoLookupFn = null;
export function setMongoLookup(fn) {
  mongoLookupFn = typeof fn === 'function' ? fn : null;
}

const stripHtml = (h) => String(h || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

async function fetchWiktionaryRest(word, sl = 'en') {
  const host = /^[a-z]{2,3}$/.test(sl) ? sl : 'en';
  const slug = encodeURIComponent(word.toLowerCase().replace(/\s+/g, '_'));
  const j = await getJson(`https://${host}.wiktionary.org/api/rest_v1/page/definition/${slug}`, 4500);
  const rawList = j?.[sl] || j?.en || (j && typeof j === 'object' ? Object.values(j).find((v) => Array.isArray(v) && v.length) : null);
  if (!Array.isArray(rawList) || !rawList.length) return [];
  const parsed = [];
  for (const item of rawList.slice(0, 3)) {
    const defs = (item.definitions || []).map((d) => stripHtml(d.definition)).filter(Boolean).slice(0, 2);
    if (!defs.length) continue;
    const exObj = (item.definitions || []).find((d) => Array.isArray(d.examples) && d.examples.length);
    const example = exObj ? stripHtml(exObj.examples[0]) : '';
    parsed.push({ pos: item.partOfSpeech || '', defs, example });
  }
  return parsed;
}

async function getJson(url, ms = 6000) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try {
    const res = await fetch(url, { signal: ctl?.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return res.status === 404 ? { notFound: true } : null;
    return await res.json();
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const baseCode = (c) => String(c || '').toLowerCase().split('-')[0];

/**
 * @returns {Promise<null | { word, lang, ipa, audio, entries: Array<{pos, defs: string[], example: string}>, synonyms: string[], translations: string[], url }>}
 */
export async function lookupWord(word, sourceLang = 'en', targetLang = 'vi', { remote = null } = {}) {
  const w = String(word || '').trim().replace(/\s+/g, ' ');
  // Support single words AND short academic phrases up to 4 words (e.g. "gradient descent", "in vitro", "p-value")
  if (!/^[\p{L}][\p{L}\p{N}'’ -]{0,58}[\p{L}\p{N}]$/u.test(w) || w.split(' ').length > 4) return null;
  const sl = baseCode(sourceLang) === 'auto' || !sourceLang ? 'en' : baseCode(sourceLang);
  const tl = baseCode(targetLang) || 'vi';
  const key = `${sl}|${tl}|${w.toLowerCase()}`;
  const hit = await cget(key);
  if (hit) return hit.v;
  if (remote) {
    try {
      const rv = await remote('word', { w, sl, tl });
      if (rv !== undefined) return cset(key, rv);
    } catch {
      /* fall through to the direct call */
    }
  }

  // Priority 0 (Server): Query massive MongoDB Atlas `dictionary_entries` collection (<10ms, 0 MB RAM)
  let mongoHit = null;
  if (mongoLookupFn) {
    try {
      mongoHit = await mongoLookupFn(w, sl, tl);
    } catch {
      mongoHit = null;
    }
  }

  const code = (l) => ISO3[l] || l;
  const isSingleWord = !w.includes(' ');
  const [free, en] = await Promise.all([
    isSingleWord ? getJson(`https://freedictionaryapi.com/api/v1/entries/${encodeURIComponent(sl)}/${encodeURIComponent(w.toLowerCase())}?translations=true`) : Promise.resolve(null),
    isSingleWord && sl === 'en' ? getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w.toLowerCase())}`) : Promise.resolve(null)
  ]);

  const out = {
    word: mongoHit?.word || w,
    lang: sl,
    ipa: mongoHit?.ipa || '',
    audio: mongoHit?.audio || '',
    entries: Array.isArray(mongoHit?.entries) ? [...mongoHit.entries] : [],
    synonyms: [],
    translations: [],
    examples: Array.isArray(mongoHit?.examples) ? [...mongoHit.examples] : [],
    source: mongoHit ? (mongoHit.source || 'atlas-dict') : 'wiktionary',
    url: mongoHit?.url || ''
  };

  const entries = Array.isArray(free?.entries) ? free.entries : [];
  const seenPos = new Set(out.entries.map((e) => e.pos));
  const syn = new Set(mongoHit?.synonyms || []);
  const trs = new Set(mongoHit?.translations || []);
  for (const e of entries) {
    if (!out.ipa) out.ipa = (e.pronunciations || []).find((p) => p.type === 'ipa' && p.text)?.text || '';
    const senses = (e.senses || []).filter((s) => s.definition);
    if (senses.length && !seenPos.has(e.partOfSpeech) && out.entries.length < 3) {
      seenPos.add(e.partOfSpeech);
      out.entries.push({
        pos: e.partOfSpeech || '',
        defs: senses.slice(0, 2).map((s) => s.definition),
        example: (senses.find((s) => (s.examples || []).length)?.examples || [])[0] || ''
      });
    }
    for (const s of e.synonyms || []) syn.add(typeof s === 'string' ? s : s.word);
    for (const s of senses) for (const x of s.synonyms || []) syn.add(typeof x === 'string' ? x : x.word);
    // translations may sit on the entry or on its senses
    const stack = [e, ...(e.senses || [])];
    for (const o of stack) {
      for (const t of o.translations || []) {
        const lc = baseCode(t.language?.code);
        if ((lc === code(tl) || lc === tl) && t.word) trs.add(String(t.word).split('/')[0].trim());
      }
    }
  }
  out.synonyms = [...syn].filter(Boolean).slice(0, 6);
  out.translations = [...trs].filter(Boolean).slice(0, 6);
  if (free?.source?.url && !out.url) out.url = free.source.url;

  const e0 = Array.isArray(en) ? en[0] : null;
  if (e0) {
    const ph = e0.phonetics || [];
    if (!out.audio) out.audio = (ph.find((p) => p.audio && /-(us|au)\.mp3/.test(p.audio)) || ph.find((p) => p.audio))?.audio || '';
    if (!out.ipa) out.ipa = e0.phonetic || ph.find((p) => p.text)?.text || '';
    if (!out.entries.length) {
      for (const m of (e0.meanings || []).slice(0, 3)) {
        out.entries.push({ pos: m.partOfSpeech || '', defs: (m.definitions || []).slice(0, 2).map((d) => d.definition), example: (m.definitions || []).find((d) => d.example)?.example || '' });
      }
    }
    if (!out.synonyms.length) out.synonyms = [...new Set((e0.meanings || []).flatMap((m) => m.synonyms || []))].slice(0, 6);
  }

  // Fallback to Wiktionary REST API for multi-word phrases or rare multilingual terms
  if (!out.entries.length) {
    const wkEntries = await fetchWiktionaryRest(w, sl);
    if (wkEntries.length) out.entries.push(...wkEntries);
  }

  // the online dictionaries know no (or no Vietnamese) translation: fall back to the bundled word list
  if (!out.translations.length && isSingleWord) out.translations = await offlineTranslations(w, sl, tl);
  if (!out.ipa && isSingleWord) out.ipa = await offlineReading(w, sl);
  if (out.translations.length && !out.offlineList && !trs.size && !mongoHit) out.offlineList = true;
  if (!out.entries.some((x) => x.example) && !out.examples.length && isSingleWord) out.examples = await offlineExamples(w, sl, tl);

  if (!out.entries.length && !out.translations.length) {
    // a definite "not a word" is remembered; a network failure is not
    if (free !== null || (en && en.notFound) || !isSingleWord) return cset(key, null);
    return (await cget(key, { stale: true }))?.v ?? null; // offline: an older answer beats none
  }
  if (!out.url) out.url = `https://${sl === 'vi' ? 'vi' : 'en'}.wiktionary.org/wiki/${encodeURIComponent(w.toLowerCase().replace(/\s+/g, '_'))}`;
  if (!mongoHit && free === null && !e0 && !out.entries.length) return out;
  return cset(key, out);
}

const STOP_WORDS = new Set(
  ('because between through however therefore although whether another without within against before during further several certain particular including according following previously currently different important possible provide provides provided results showing shown table figure section paper study using based').split(' ')
);

/** Distinctive single words of a text (7+ letters, seen at least twice), most frequent first: candidates to pre-load for offline use. */
export function topWords(text, max = 50) {
  const freq = new Map();
  for (const w of String(text || '').match(/\p{L}[\p{L}'’-]{5,38}\p{L}/gu) || []) {
    const lw = w.toLowerCase();
    if (lw.length < 7 || STOP_WORDS.has(lw)) continue;
    freq.set(lw, (freq.get(lw) || 0) + 1);
  }
  return [...freq.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, max)
    .map(([w]) => w);
}
