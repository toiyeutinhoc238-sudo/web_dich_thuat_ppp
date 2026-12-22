// Offline English <-> Vietnamese word list (built by scripts/build-wordlist.js from Wiktionary via kaikki.org, CC BY-SA 4.0).
// Used by the word popover when the online dictionaries have no Vietnamese translation or cannot be reached.
// Shared by the browser (fetch) and the Node server (reads public/wordlists from disk). Every failure returns [] quietly.

// en/vi pairs plus Chinese, Japanese and Korean (CC-CEDICT, JMdict, Wiktionary) to and from English and Vietnamese
const LANGS = ['en', 'vi', 'zh', 'ja', 'ko'];
const pairFile = (sl, tl) => (sl !== tl && LANGS.includes(sl) && LANGS.includes(tl) ? `wordlist-${sl}-${tl}.json` : null);
const loaded = new Map();

async function readList(name) {
  if (typeof window === 'undefined' && typeof process !== 'undefined' && process.versions?.node) {
    const fs = await import('node:fs/promises');
    const url = await import('node:url');
    const p = url.fileURLToPath(new URL(`../wordlists/${name}`, import.meta.url));
    return JSON.parse(await fs.readFile(p, 'utf8'));
  }
  const res = await fetch(new URL(`../wordlists/${name}`, import.meta.url));
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

function load(pair) {
  if (!loaded.has(pair)) loaded.set(pair, readList(pair).catch(() => null));
  return loaded.get(pair);
}

const base = (c) => String(c || '').toLowerCase().split('-')[0];

const lemmaLists = new Map();
/** Base form of an inflected word (went -> go, 갔다 -> 가다) from the bundled table; '' when the word is not a known inflected form. English and Korean. */
export async function offlineLemma(word, lang) {
  const l = base(lang);
  if (l !== 'en' && l !== 'ko') return '';
  if (!lemmaLists.has(l)) lemmaLists.set(l, readList(`lemmas-${l}.json`).catch(() => null));
  const list = await lemmaLists.get(l);
  const w = l === 'en' ? String(word || '').trim().toLowerCase() : String(word || '').trim();
  return list && Object.prototype.hasOwnProperty.call(list, w) ? String(list[w]) : '';
}

/** Translations of one word (en -> vi or vi -> en) from the bundled list; [] when unsupported, unknown or unavailable. */
export async function offlineTranslations(word, sourceLang, targetLang, max = 6) {
  const sl = base(sourceLang);
  const tl = base(targetLang);
  const pair = pairFile(sl, tl);
  if (!pair) return [];
  const list = await load(pair);
  if (!list) return [];
  const w = String(word || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (Object.prototype.hasOwnProperty.call(list, w)) return list[w].slice(0, max);
  // not listed as such: try the base form of an inflected word (went -> go)
  const lemma = await offlineLemma(String(word || '').trim(), sl);
  return lemma && Object.prototype.hasOwnProperty.call(list, lemma) ? list[lemma].slice(0, max) : [];
}

const readings = new Map();
/** Pronunciation of a Chinese (pinyin), Japanese (kana) or Korean (romanisation) word from the bundled list; '' when unknown. */
export async function offlineReading(word, lang) {
  const l = base(lang);
  if (!['zh', 'ja', 'ko'].includes(l)) return '';
  if (!readings.has(l)) readings.set(l, readList(`readings-${l}.json`).catch(() => null));
  const list = await readings.get(l);
  const w = String(word || '').trim();
  return list && Object.prototype.hasOwnProperty.call(list, w) ? String(list[w]) : '';
}

const examples = new Map();
/** Example sentence pairs [[en, other], ...] (Tatoeba, CC BY 2.0 FR), shortest first; other = vi, zh, ja or ko. */
function loadExamples(other) {
  if (!examples.has(other)) examples.set(other, readList(`examples-en-${other}.json`).catch(() => null));
  return examples.get(other);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

/**
 * Up to `max` real example sentences that contain the word (whole word, any case): [{ text, translation }] with `text` in the
 * language of the word. English <-> Vietnamese/Chinese/Japanese/Korean; [] otherwise.
 */
export async function offlineExamples(word, sourceLang, targetLang, max = 2) {
  const sl = base(sourceLang);
  const tl = base(targetLang);
  const other = sl === 'en' ? tl : tl === 'en' ? sl : '';
  if (!['vi', 'zh', 'ja', 'ko'].includes(other)) return [];
  const w = String(word || '').trim();
  const cjkWord = CJK_RE.test(w);
  if (w.length < (cjkWord ? 1 : 3)) return [];
  const pairs = await loadExamples(other);
  if (!pairs) return [];
  const idx = sl === 'en' ? 0 : 1;
  // CJK text has no spaces between words: a plain substring match is the best that can be done there
  const re = cjkWord ? new RegExp(escapeRe(w)) : new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{N}])`, 'iu');
  const hits = [];
  for (const p of pairs) {
    if (re.test(p[idx])) {
      hits.push(p);
      if (hits.length >= 12) break; // pairs are sorted shortest first: take a few short ones and pick well-sized ones among them
    }
  }
  const target = cjkWord ? 25 : 55;
  hits.sort((a, b) => Math.abs(a[idx].length - target) - Math.abs(b[idx].length - target));
  return hits.slice(0, max).map((p) => ({ text: p[idx], translation: p[1 - idx] }));
}
