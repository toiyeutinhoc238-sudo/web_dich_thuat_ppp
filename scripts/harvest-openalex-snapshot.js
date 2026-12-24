#!/usr/bin/env node
// Picks download candidates for the test corpus from OpenAlex's free public snapshot (Amazon S3, CC0, no key, no
// daily search limit), spread over subfields, languages, countries and hosts. build-world-corpus.js --from=<file> then
// downloads them.
//
//   node scripts/harvest-openalex-snapshot.js <candidates.jsonl> [--target=200000] [--per-part=8000] [--parts=80]
//        [--seed=1] [--jobs=3] [--skip=<corpus folder>]
//
// Parts of the snapshot are read as a stream and dropped as soon as they have given --per-part candidates, so only a
// small share of each is fetched. Nothing but the chosen candidates is written. A stopped run goes on where it was.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const { Readable } = require('stream');

const args = process.argv.slice(2);
const flag = (name, dflt) => { const a = args.find((x) => x.startsWith('--' + name + '=')); return a ? a.slice(name.length + 3) : dflt; };
const OUT = args.find((a) => !a.startsWith('--'));
if (!OUT) { console.error('usage: node scripts/harvest-openalex-snapshot.js <candidates.jsonl> [--target=200000] [--skip=<corpus folder>]'); process.exit(2); }
const TARGET = +flag('target', 200000), PER_PART = +flag('per-part', 8000), MAX_PARTS = +flag('parts', 80), SEED = +flag('seed', 1), JOBS = +flag('jobs', 3);
const SKIP_DIR = flag('skip', '');
const BASE = 'https://openalex.s3.amazonaws.com/';
const HEADERS = { 'User-Agent': 'PPP-Translate-corpus/1.0' };

// one bucket may not crowd out the rest
const CAP = { subfield: Math.max(300, Math.round(TARGET / 130)), langOther: Math.round(TARGET * 0.08), en: Math.round(TARGET * 0.45), country: Math.round(TARGET * 0.1), host: 1500, article: Math.round(TARGET * 0.75) };
const counts = { subfield: new Map(), lang: new Map(), country: new Map(), host: new Map(), type: new Map() };
const have = new Set(); // work ids already chosen or already downloaded
const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
const room = (c) =>
  (counts.subfield.get(c.bucket) || 0) < CAP.subfield &&
  (counts.lang.get(c.language) || 0) < (c.language === 'en' ? CAP.en : CAP.langOther) &&
  (!c.country || (counts.country.get(c.country) || 0) < CAP.country) &&
  (counts.host.get(c.host) || 0) < CAP.host &&
  (c.type !== 'article' || (counts.type.get('article') || 0) < CAP.article);
const take = (c) => { have.add(c.id); bump(counts.subfield, c.bucket); bump(counts.lang, c.language); if (c.country) bump(counts.country, c.country); bump(counts.host, c.host); bump(counts.type, c.type); };

const last = (url) => String(url || '').split('/').pop();
// Sites that refuse or forbid bulk downloading by programs (PMC says so in its terms), and link resolvers that only give a landing page
const NO_BULK = /(^|\.)(sciencedirect\.com|elsevier\.com|link\.springer\.com|nature\.com|wiley\.com|tandfonline\.com|sagepub\.com|academic\.oup\.com|ieee\.org|acm\.org|acs\.org|ncbi\.nlm\.nih\.gov|researchgate\.net|academia\.edu|doi\.org|handle\.net)$/;

/** A snapshot record as a candidate, or null when it has no PDF to fetch. */
function candidate(w) {
  if (!w.open_access || !w.open_access.is_oa || w.is_paratext) return null;
  const loc = [w.best_oa_location, w.primary_location, ...(w.locations || [])].find((l) => l && l.pdf_url && /^https?:\/\//i.test(l.pdf_url) && l.is_oa !== false);
  if (!loc) return null;
  let host = '';
  try { host = new URL(loc.pdf_url).hostname.toLowerCase(); } catch { return null; }
  // arXiv asks programs to go slowly: the search-based run fetches it, with its own pacing
  if (/(^|\.)arxiv\.org$/.test(host) || NO_BULK.test(host)) return null;
  const topic = w.primary_topic || {};
  const source = loc.source || {};
  const author = (w.authorships || [])[0] || {};
  return {
    id: w.id, doi: w.doi || null, title: String(w.title || '').slice(0, 200), publication_year: w.publication_year, language: w.language || null, type: w.type || null,
    country: (author.countries || [])[0] || null,
    bucket: topic.subfield ? last(topic.subfield.id) : 'none',
    host,
    best_oa_location: { pdf_url: loc.pdf_url, license: loc.license || null, source: { display_name: source.display_name || null, host_organization_name: source.host_organization_name || null } },
    primary_topic: { field: topic.field ? { display_name: topic.field.display_name } : null, subfield: topic.subfield ? { display_name: topic.subfield.display_name } : null }
  };
}

/** The same order for the same seed. */
function shuffled(list, seed) {
  let x = seed * 2654435761 % 2147483647 || 1;
  const rnd = () => (x = (x * 48271) % 2147483647) / 2147483647;
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

async function readPart(key, onLine) {
  const stop = new AbortController();
  const r = await fetch(BASE + key, { headers: HEADERS, signal: stop.signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const raw = Readable.fromWeb(r.body);
  const gunzip = zlib.createGunzip();
  const fail = (e) => gunzip.destroy(e);
  raw.on('error', fail);
  const lines = readline.createInterface({ input: raw.pipe(gunzip), crlfDelay: Infinity });
  try {
    for await (const line of lines) if (onLine(line) === false) break;
  } finally {
    lines.close();
    raw.destroy();
    stop.abort();
  }
}

(async () => {
  const statePath = OUT + '.state.json';
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { done: [] };
  if (SKIP_DIR) {
    for (const name of ['manifest.json', 'manifest.jsonl']) {
      const file = path.join(SKIP_DIR, name);
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/"id":"(https:\/\/openalex\.org\/W\d+)"/g)) have.add(m[1]);
    }
  }
  if (fs.existsSync(OUT)) {
    for (const line of fs.readFileSync(OUT, 'utf8').split('\n')) {
      try { const c = JSON.parse(line); if (c && c.id) take(c); } catch { /* a cut-off last line */ }
    }
  }
  let total = [...counts.host.values()].reduce((a, b) => a + b, 0);

  const res = await fetch(BASE + 'data/jsonl/works/manifest.json', { headers: HEADERS });
  if (!res.ok) throw new Error('snapshot index: HTTP ' + res.status);
  const index = await res.json();
  const keys = index.files.filter((f) => f.meta.record_count >= 100000).map((f) => f.url.replace('s3://openalex/', ''));
  const order = shuffled(keys, SEED).filter((k) => !state.done.includes(k)).slice(0, Math.max(0, MAX_PARTS - state.done.length));
  console.log(`${new Date().toISOString()} snapshot ${index.date}: ${index.record_count} works, ${keys.length} large parts; ${total} candidates held, ${have.size - total} already downloaded`);

  async function worker() {
    while (order.length && total < TARGET) {
      const key = order.shift();
      const picked = [];
      let seen = 0;
      try {
        await readPart(key, (line) => {
          seen++;
          if (!line.includes('"pdf_url":"http')) return true;
          let w;
          try { w = JSON.parse(line); } catch { return true; }
          const c = candidate(w);
          if (c && !have.has(c.id) && room(c)) { take(c); picked.push(c); total++; }
          return picked.length < PER_PART && total < TARGET;
        });
      } catch (e) {
        console.log(`${new Date().toISOString()} ${key}: ${e.message || e}`);
      }
      if (picked.length) fs.appendFileSync(OUT, picked.map((c) => JSON.stringify(c)).join('\n') + '\n');
      state.done.push(key);
      fs.writeFileSync(statePath, JSON.stringify(state));
      console.log(`${new Date().toISOString()} ${key}: ${picked.length} of ${seen} records, ${total}/${TARGET} candidates`);
    }
  }
  await Promise.all(Array.from({ length: JOBS }, worker));
  const top = (m, n = 8) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}:${v}`).join(' ');
  console.log(`done: ${total} candidates | subfields ${counts.subfield.size} | languages ${counts.lang.size} (${top(counts.lang)}) | countries ${counts.country.size} | hosts ${counts.host.size} (${top(counts.host, 5)}) | types ${top(counts.type)}`);
})();
