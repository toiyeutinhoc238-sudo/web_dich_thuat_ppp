#!/usr/bin/env node
// Builds a country- and language-stratified random sample of open-access papers, to test layout / extraction on the
// kinds of papers people really upload (local journals, other scripts, other templates), not only on a few samples.
//
//   node scripts/build-world-corpus.js <outDir> [--per-country=2] [--per-lang=3] [--seed=1] [--only=vn,jp] [--jobs=5] [--max-mb=25]
//
// Source: OpenAlex (no key needed; it shares a small free daily budget, this script uses about 130 requests).
// PDFs go through lib/pdf-proxy.js, the same SSRF-safe downloader the app uses (https only, public addresses only,
// 60 MB cap, must start with %PDF), into <outDir>/pdfs. <outDir>/manifest.json lists what each file is.
// The downloaded PDFs are copyrighted open-access papers: keep them OUTSIDE the repository (they are git-ignored anyway).
'use strict';
const fs = require('fs');
const path = require('path');
const { downloadPdf } = require('../lib/pdf-proxy.js');

const args = process.argv.slice(2);
const flag = (name, dflt) => { const a = args.find((x) => x.startsWith('--' + name + '=')); return a ? a.slice(name.length + 3) : dflt; };
const OUT = path.resolve(args.find((a) => !a.startsWith('--')) || '');
if (!args.find((a) => !a.startsWith('--'))) { console.error('usage: node scripts/build-world-corpus.js <outDir> [--per-country=2] [--per-lang=3] [--seed=1] [--only=vn,jp] [--jobs=5] [--max-mb=25]'); process.exit(2); }
const PER_COUNTRY = +flag('per-country', 2), PER_LANG = +flag('per-lang', 3), SEED = +flag('seed', 1), JOBS = +flag('jobs', 5), MAX_BYTES = +flag('max-mb', 25) * 1024 * 1024;
const ONLY = (flag('only', '') || '').toLowerCase().split(',').filter(Boolean);

// ISO 3166 alpha-2, region
const COUNTRIES = 'VN:AS CN:AS JP:AS KR:AS TW:AS HK:AS TH:AS ID:AS MY:AS PH:AS SG:AS IN:AS PK:AS BD:AS LK:AS NP:AS IR:AS IQ:AS SA:AS AE:AS TR:AS IL:AS KZ:AS UZ:AS JO:AS LB:AS GE:AS ' +
  'GB:EU DE:EU FR:EU ES:EU IT:EU PT:EU NL:EU BE:EU PL:EU CZ:EU SK:EU HU:EU RO:EU BG:EU RS:EU HR:EU SI:EU GR:EU RU:EU UA:EU BY:EU SE:EU NO:EU FI:EU DK:EU IE:EU CH:EU AT:EU LT:EU LV:EU EE:EU ' +
  'US:AM CA:AM BR:AM MX:AM AR:AM CL:AM CO:AM PE:AM EC:AM UY:AM VE:AM CU:AM CR:AM ' +
  'NG:AF ZA:AF EG:AF KE:AF ET:AF GH:AF MA:AF DZ:AF TN:AF UG:AF TZ:AF CM:AF SN:AF AU:OC NZ:OC';
const LANGS = 'vi zh ja ko th id ms tr ar fa he ru uk pl cs hu ro bg sr hr el de fr es pt it nl sv no fi da hi bn ur ta sw';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0;
async function oa(filter, seed, n) {
  const u = 'https://api.openalex.org/works?filter=' + encodeURIComponent(filter).replace(/%3A/g, ':').replace(/%2C/g, ',') +
    `&sample=${n}&seed=${seed}&per-page=${n}&select=id,doi,title,publication_year,language,type,best_oa_location,primary_location`;
  for (let k = 0; k < 4; k++) {
    requests++;
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'PPP-Translate-corpus/1.0', Accept: 'application/json' } });
      if (r.status === 429 || r.status >= 500) { await sleep(1500 * (k + 1)); continue; }
      if (!r.ok) return { error: 'HTTP ' + r.status, results: [] };
      const j = await r.json();
      return { results: j.results || [] };
    } catch (e) { await sleep(1000 * (k + 1)); }
  }
  return { error: 'api unreachable', results: [] };
}

const hostFail = new Map();
const failReasons = new Map();
const noteFail = (host, why) => { hostFail.set(host, (hostFail.get(host) || 0) + 1); const k = String(why).replace(/\d{3,}/g, 'N').slice(0, 60); failReasons.set(k, (failReasons.get(k) || 0) + 1); };

async function fetchStratum(st) {
  const got = [];
  for (const seed of [SEED, SEED + 100]) {
    if (got.length >= st.want) break;
    const { results, error } = await oa(st.filter, seed, 60);
    if (error && !results.length) { st.error = error; continue; }
    st.candidates = (st.candidates || 0) + results.length;
    const cands = results.filter((w) => w.best_oa_location && w.best_oa_location.pdf_url);
    st.withPdfUrl = (st.withPdfUrl || 0) + cands.length;
    let attempts = 0;
    for (const w of cands) {
      if (got.length >= st.want || attempts >= 10) break;
      let url = String(w.best_oa_location.pdf_url).replace(/^http:\/\//i, 'https://');
      let host = '';
      try { host = new URL(url).hostname; } catch { continue; }
      if (got.some((g) => g.id === w.id) || (hostFail.get(host) || 0) >= 3) continue;
      attempts++;
      try {
        const buf = await downloadPdf(url);
        if (buf.length > MAX_BYTES) { noteFail(host, 'too big'); continue; }
        const file = `${st.key}-${got.length + 1}-${String(w.id).replace(/\D/g, '')}.pdf`;
        fs.writeFileSync(path.join(OUT, 'pdfs', file), buf);
        const src = (w.best_oa_location.source || w.primary_location && w.primary_location.source || {});
        got.push({ file, stratum: st.key, kind: st.kind, country: st.country || null, region: st.region || null, stratumLang: st.lang || null, id: w.id, doi: w.doi || null, title: String(w.title || '').slice(0, 200), year: w.publication_year, language: w.language, journal: src.display_name || null, publisher: src.host_organization_name || null, license: w.best_oa_location.license || null, url, bytes: buf.length });
      } catch (e) { noteFail(host, e && e.message || e); }
      await sleep(200);
    }
  }
  st.got = got.length;
  return got;
}

(async () => {
  fs.mkdirSync(path.join(OUT, 'pdfs'), { recursive: true });
  const mfPath = path.join(OUT, 'manifest.json');
  const manifest = fs.existsSync(mfPath) ? JSON.parse(fs.readFileSync(mfPath, 'utf8')) : { built: new Date().toISOString(), seed: SEED, files: [], strata: [] };
  const have = new Map();
  for (const f of manifest.files) have.set(f.stratum, (have.get(f.stratum) || 0) + 1);
  const strata = [];
  for (const c of COUNTRIES.split(' ')) { const [code, region] = c.split(':'); if (ONLY.length && !ONLY.includes(code.toLowerCase())) continue; strata.push({ key: 'c-' + code.toLowerCase(), kind: 'country', country: code, region, filter: `authorships.institutions.country_code:${code},open_access.is_oa:true,type:article`, want: PER_COUNTRY }); }
  if (PER_LANG > 0) for (const l of LANGS.split(' ')) { if (ONLY.length && !ONLY.includes(l)) continue; strata.push({ key: 'l-' + l, kind: 'language', lang: l, filter: `language:${l},open_access.is_oa:true,type:article`, want: PER_LANG }); }
  const todo = strata.filter((s) => (have.get(s.key) || 0) < s.want);
  console.log(`strata: ${strata.length} (${todo.length} to fetch), target ${strata.reduce((n, s) => n + s.want, 0)} files, jobs ${JOBS}`);
  let next = 0, done = 0;
  async function worker() {
    while (next < todo.length) {
      const st = todo[next++]; st.want -= (have.get(st.key) || 0);
      const got = await fetchStratum(st);
      manifest.files.push(...got); manifest.strata.push({ key: st.key, candidates: st.candidates || 0, withPdfUrl: st.withPdfUrl || 0, got: got.length, error: st.error || null });
      fs.writeFileSync(mfPath, JSON.stringify(manifest, null, 1));
      done++; process.stdout.write(`\r${done}/${todo.length} strata, ${manifest.files.length} PDFs, ${requests} API requests   `);
      await sleep(150);
    }
  }
  await Promise.all(Array.from({ length: JOBS }, worker));
  console.log('\n--- by region (country strata):');
  const byRegion = {};
  for (const f of manifest.files) if (f.kind === 'country') byRegion[f.region] = (byRegion[f.region] || 0) + 1;
  console.log(JSON.stringify(byRegion));
  const langs = new Set(manifest.files.map((f) => f.language).filter(Boolean));
  const countries = new Set(manifest.files.filter((f) => f.kind === 'country').map((f) => f.country));
  console.log(`files ${manifest.files.length}, countries ${countries.size}, languages ${langs.size} (${[...langs].sort().join(' ')})`);
  console.log('download failures by reason:', JSON.stringify([...failReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)));
  console.log('hosts that refused 3+ times:', [...hostFail.entries()].filter(([, n]) => n >= 3).map(([h]) => h).slice(0, 15).join(' '));
})();
