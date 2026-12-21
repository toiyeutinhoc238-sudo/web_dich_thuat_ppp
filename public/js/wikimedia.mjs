/**
 * Wikimedia (Wikipedia / Wiktionary) helpers, shared by the browser and the Node server. No API key needed.
 *
 *  - lookupTerm(phrase, sourceLang, targetLang): what the encyclopedia says about a term (summary + the title of the
 *    same article in the target language), for the "select a word" popover.
 *  - suggestGlossary(text, sourceLang, targetLang): technical terms of a document that have a Wikipedia article with a
 *    target-language counterpart, as glossary hints { source, target, mode: 'prefer' } for the translator. Exact article
 *    titles only (redirects followed, disambiguation pages dropped), so a hint is a real, human-written term.
 *
 * Everything is best-effort: any network error / timeout simply returns nothing and the caller carries on as before.
 */

const IS_NODE = typeof process !== 'undefined' && !!process.versions?.node && typeof window === 'undefined';
const UA = 'PPP-Translate/1.0 (academic paper translation tool)';
import { cget, cgetMany, cset } from './lookup-cache.mjs';

const LANG_OK = /^[a-z]{2,3}$/;
function wikiLang(code, fallback = 'en') {
  const c = String(code || '').toLowerCase().split('-')[0];
  return LANG_OK.test(c) && c !== 'auto' ? c : fallback;
}

/** Modest politeness limit: at most 3 requests in flight. */
let inflight = 0;
const waiters = [];
async function slot() {
  if (inflight >= 3) await new Promise((r) => waiters.push(r));
  inflight++;
}
function release() {
  inflight--;
  const w = waiters.shift();
  if (w) w();
}

async function getJson(url, ms = 6500) {
  await slot();
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try {
    const res = await fetch(url, {
      signal: ctl?.signal,
      headers: IS_NODE ? { 'User-Agent': UA, 'Api-User-Agent': UA, Accept: 'application/json' } : { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    release();
  }
}

const api = (lang, params) => {
  const q = new URLSearchParams({ format: 'json', formatversion: '2', origin: '*', ...params });
  return `https://${lang}.wikipedia.org/w/api.php?${q.toString()}`;
};

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function stripParen(t) {
  return String(t || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
}

/* ------------------------------------------------------------------ 1. term lookup */

function pickPage(pages, term) {
  // only an article whose title IS the term (ignoring case, spaces, a "(disambiguation)" tail and a plural s): a fuzzy hit such as
  // "Heatmap News" for "heatmap" is worse than no answer
  const key = (x) => norm(stripParen(x)).replace(/ /g, '');
  const want = key(term);
  const cands = (pages || [])
    .filter((p) => !p.missing && !p.pageprops?.disambiguation && p.extract)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return cands.find((p) => key(p.title) === want || key(p.title) === want + 's' || key(p.title) + 's' === want) || null;
}

const PAGE_PROPS = {
  prop: 'extracts|pageprops|langlinks|info',
  exintro: '1',
  explaintext: '1',
  exsentences: '3',
  exlimit: '3',
  ppprop: 'disambiguation',
  inprop: 'url',
  redirects: '1'
};

/**
 * @returns {Promise<null | { title, extract, description, url, lang, targetTitle, targetExtract, targetUrl, targetLang, source }>}
 */
export async function lookupTerm(phrase, sourceLang = 'en', targetLang = 'vi', { remote = null } = {}) {
  const term = String(phrase || '').trim().replace(/\s+/g, ' ');
  if (term.length < 2 || term.length > 80) return null;
  const sl = wikiLang(sourceLang);
  const tl = wikiLang(targetLang, 'vi');
  const key = `look|${sl}|${tl}|${term.toLowerCase()}`;
  const hit = await cget(key);
  if (hit) return hit.v;
  // a server that keeps its own (MongoDB) cache answers first; otherwise ask Wikipedia directly
  if (remote) {
    try {
      const rv = await remote('term', { q: term, sl, tl });
      if (rv !== undefined) return cset(key, rv);
    } catch {
      /* fall through to the direct call */
    }
  }

  const common = { ...PAGE_PROPS, lllang: tl === sl ? 'en' : tl, lllimit: '3' };
  // 1) the exact article (handles redirects and capitalisation), 2) otherwise the best search hit
  let j = await getJson(api(sl, { action: 'query', titles: term, converttitles: '1', ...common }));
  let page = pickPage(j?.query?.pages, term);
  let failed = j === null; // network error / rate limit: never remember that as "no such article"
  if (!page) {
    j = await getJson(api(sl, { action: 'query', generator: 'search', gsrsearch: term, gsrlimit: '3', gsrnamespace: '0', ...common }));
    failed = failed || j === null;
    page = pickPage(j?.query?.pages, term);
  }
  if (!page) {
    const wk = sl === 'en' && !/\s/.test(term) ? await wiktionary(term) : null;
    if (failed && !wk) return (await cget(key, { stale: true }))?.v ?? null; // offline: an older answer beats none
    return cset(key, wk);
  }
  const out = {
    source: 'wikipedia',
    lang: sl,
    title: page.title,
    extract: String(page.extract || '').trim(),
    url: page.fullurl || `https://${sl}.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
    targetLang: tl,
    targetTitle: '',
    targetExtract: '',
    targetUrl: ''
  };
  const ll = (page.langlinks || []).find((l) => l.lang === tl);
  if (ll && tl !== sl) {
    out.targetTitle = ll.title;
    out.targetUrl = `https://${tl}.wikipedia.org/wiki/${encodeURIComponent(ll.title.replace(/ /g, '_'))}`;
    const t = await getJson(api(tl, { action: 'query', titles: ll.title, prop: 'extracts', exintro: '1', explaintext: '1', exsentences: '2', redirects: '1' }));
    const tp = t?.query?.pages?.[0];
    if (tp?.extract) out.targetExtract = String(tp.extract).trim();
  }
  return cset(key, out);
}

async function wiktionary(word) {
  const j = await getJson(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word.toLowerCase())}`);
  const entries = j?.en;
  if (!Array.isArray(entries) || !entries.length) return null;
  const strip = (h) => String(h || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const lines = [];
  for (const e of entries.slice(0, 2)) {
    const d = (e.definitions || []).map((x) => strip(x.definition)).filter(Boolean)[0];
    if (d) lines.push(`${e.partOfSpeech ? e.partOfSpeech.toLowerCase() + ': ' : ''}${d}`);
  }
  if (!lines.length) return null;
  return {
    source: 'wiktionary',
    lang: 'en',
    title: word,
    extract: lines.join(' · '),
    url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word.toLowerCase())}`,
    targetLang: '',
    targetTitle: '',
    targetExtract: '',
    targetUrl: ''
  };
}

/* ------------------------------------------------------------------ 2. glossary hints */

const STOP = new Set(
  ('a an the of in on at to for from by with without within into onto over under between among and or nor but if then than that this these those ' +
    'is are was were be been being has have had do does did not no as it its their our we they he she you your his her which who whom whose what when where why how ' +
    'can could may might must shall should will would also such each both either neither more most less least many much some any other another same ' +
    'per via using used use based show shows shown paper study results result figure table section').split(' ')
);

function candidates(text, max = 110) {
  const sentences = String(text || '').split(/[\n.;:!?()\[\]]+/);
  const freq = new Map();
  for (const s of sentences) {
    const toks = s.match(/[\p{L}][\p{L}\p{N}'-]*/gu) || [];
    for (let i = 0; i < toks.length; i++) {
      for (let n = 1; n <= 3 && i + n <= toks.length; n++) {
        const g = toks.slice(i, i + n);
        const low = g.map((w) => w.toLowerCase());
        if (STOP.has(low[0]) || STOP.has(low[n - 1])) continue;
        if (low.some((w) => w.length < 3 && n > 1 && STOP.has(w))) continue;
        if (g.some((w) => /^\d/.test(w))) continue;
        const phrase = low.join(' ');
        if (n === 1 && phrase.length < 8) continue; // single words: only distinctly technical ones
        if (phrase.length < 5 || phrase.length > 48) continue;
        freq.set(phrase, (freq.get(phrase) || 0) + 1);
      }
    }
  }
  const scored = [...freq.entries()]
    .filter(([p, c]) => (p.includes(' ') ? true : c >= 3))
    .map(([p, c]) => ({ p, c, score: c * (1 + 0.8 * (p.split(' ').length - 1)) }))
    .sort((a, b) => b.score - a.score || b.p.length - a.p.length);
  return scored.slice(0, max).map((x) => x.p);
}

function tidyTarget(target, term) {
  let t = stripParen(target);
  if (!t) return '';
  // Wikipedia titles are sentence-case: a lower-case term keeps its lower-case initial (but not proper names / acronyms)
  if (term[0] === term[0].toLowerCase() && /^\p{Lu}\p{Ll}/u.test(t) && !/\p{Lu}/u.test(t.slice(1))) {
    t = t[0].toLowerCase() + t.slice(1);
  }
  return t;
}

/**
 * Glossary hints for the translator, e.g. "conformal prediction" -> "dự đoán phù hợp" when both language editions have the article.
 * @returns {Promise<Array<{source:string,target:string,mode:'prefer',origin:'wikipedia'}>>}
 */
export async function suggestGlossary(text, sourceLang = 'en', targetLang = 'vi', max = 25) {
  try {
    const sl = wikiLang(sourceLang);
    const tl = wikiLang(targetLang, 'vi');
    if (sl === tl) return [];
    // Vietnamese words are one syllable each: a 1-2 syllable phrase is almost always an everyday word ("ứng dụng", "kết quả"), and the
    // encyclopedia article of that name is a different concept ("Applied science", "Causality"): only longer phrases are real terms
    const terms = candidates(text).filter((t) => sl !== 'vi' || t.split(' ').length >= 3);
    if (!terms.length) return [];

    const hints = new Map();
    const todo = [];
    const known = await cgetMany(terms.map((t) => `g|${sl}|${tl}|${t}`));
    for (const t of terms) {
      const c = known.get(`g|${sl}|${tl}|${t}`);
      if (c === undefined) todo.push(t);
      else if (c.v) hints.set(t, c.v);
    }

    const batches = [];
    for (let i = 0; i < todo.length; i += 50) batches.push(todo.slice(i, i + 50));
    await Promise.all(
      batches.map(async (batch) => {
        const j = await getJson(
          api(sl, { action: 'query', titles: batch.join('|'), redirects: '1', converttitles: '1', prop: 'langlinks|pageprops', lllang: tl, lllimit: '500', ppprop: 'disambiguation' })
        );
        const q = j?.query;
        if (!q) {
          // network trouble: do not cache the misses; older answers still help
          const old = await cgetMany(batch.map((t) => `g|${sl}|${tl}|${t}`), { stale: true });
          for (const t of batch) {
            const c = old.get(`g|${sl}|${tl}|${t}`);
            if (c?.v) hints.set(t, c.v);
          }
          return;
        }
        const hop = (name, list) => {
          const m = (list || []).find((x) => x.from === name);
          return m ? m.to : name;
        };
        const byTitle = new Map((q.pages || []).map((p) => [p.title, p]));
        for (const t of batch) {
          let name = t;
          name = hop(name, q.normalized);
          name = hop(name, q.redirects);
          name = hop(name, q.normalized);
          const p = byTitle.get(name);
          let found = null;
          if (p && !p.missing && !p.pageprops?.disambiguation) {
            const ll = (p.langlinks || []).find((l) => l.lang === tl);
            const target = ll ? tidyTarget(ll.title, t) : '';
            if (target && norm(target) !== norm(t)) found = { source: t, target, mode: 'prefer', origin: 'wikipedia' };
          }
          cset(`g|${sl}|${tl}|${t}`, found);
          if (found) hints.set(t, found);
        }
      })
    );
    // a longer term wins over the shorter ones it contains
    const all = [...hints.values()].sort((a, b) => b.source.length - a.source.length);
    const kept = [];
    for (const h of all) {
      if (kept.some((k) => k.source.includes(h.source))) continue;
      kept.push(h);
      if (kept.length >= max) break;
    }
    return kept;
  } catch {
    return [];
  }
}

/** Same, but never waits longer than `ms` (translation must not stall on a slow encyclopedia). */
export function suggestGlossarySoon(text, sourceLang, targetLang, ms = 9000, max = 25) {
  return Promise.race([suggestGlossary(text, sourceLang, targetLang, max), new Promise((r) => setTimeout(() => r([]), ms))]);
}
