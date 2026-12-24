#!/usr/bin/env node
// Builds a stratified random sample of open-access papers, to test layout / extraction on the kinds of papers people
// really upload (every field, local journals, other scripts, other templates), not only on a few samples.
//
//   node scripts/build-world-corpus.js <outDir> [--per-country=2] [--per-lang=3] [--seed=1] [--only=vn,jp] [--jobs=5] [--max-mb=25]
//        [--seeds=2] [--sample=60] [--per-type=0] [--types=dissertation,book,book-chapter,preprint,review] [--vi-theses=0]
//        [--per-subfield=0] [--vi-per-field=0] [--host-cap=0]
//        [--from=<candidates.jsonl> [--per-bucket=600]] [--mirror=<folder>]
//
// With --from nothing is searched: the files are the candidates that harvest-openalex-snapshot.js picked from the
// public snapshot, one stratum per subfield. With --mirror every file is also hard-linked into that folder.
// Strata: countries and languages; with --per-subfield one for each of OpenAlex's ~250 academic subfields, with
// --vi-per-field Vietnamese papers in each of its 26 fields, with --per-type theses, books, chapters, preprints and
// reviews, with --vi-theses Vietnamese theses. The strata take turns, one search page at a time, so that a run that is
// stopped half way still holds an even mix.
// Source: OpenAlex, no key needed. It shares a free daily budget of about 1000 searches; when that is spent the run
// waits until it comes back. One host is asked at most once every two seconds, gives at most --host-cap files (arXiv
// 1500), and arXiv goes through export.arxiv.org, its address for programs.
// A run can be stopped at any time and resumed with the same command: every file is noted in <outDir>/manifest.jsonl
// as it arrives (folded into manifest.json at the next start or at the end), the search position in state.json.
// PDFs go through lib/pdf-proxy.js, the same SSRF-safe downloader the app uses (https only, public addresses only,
// 60 MB cap, must start with %PDF), into <outDir>/pdfs.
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
const SEEDS = +flag('seeds', 2), SAMPLE = Math.min(100, +flag('sample', 60)), PER_TYPE = +flag('per-type', 0), VI_THESES = +flag('vi-theses', 0);
const TYPES = (flag('types', 'dissertation,book,book-chapter,preprint,review') || '').split(',').filter(Boolean);
const PER_SUBFIELD = +flag('per-subfield', 0), VI_PER_FIELD = +flag('vi-per-field', 0), HOST_CAP = +flag('host-cap', 0);
const FROM = flag('from', ''), PER_BUCKET = +flag('per-bucket', 600), MIRROR = flag('mirror', '');
const ARXIV = /(^|\.)arxiv\.org$/;
const capFor = (host) => (ARXIV.test(host) ? Math.min(HOST_CAP || 1500, 1500) : HOST_CAP || Infinity);

// ISO 3166 alpha-2, region
const COUNTRIES = 'VN:AS CN:AS JP:AS KR:AS TW:AS HK:AS TH:AS ID:AS MY:AS PH:AS SG:AS IN:AS PK:AS BD:AS LK:AS NP:AS IR:AS IQ:AS SA:AS AE:AS TR:AS IL:AS KZ:AS UZ:AS JO:AS LB:AS GE:AS ' +
  'GB:EU DE:EU FR:EU ES:EU IT:EU PT:EU NL:EU BE:EU PL:EU CZ:EU SK:EU HU:EU RO:EU BG:EU RS:EU HR:EU SI:EU GR:EU RU:EU UA:EU BY:EU SE:EU NO:EU FI:EU DK:EU IE:EU CH:EU AT:EU LT:EU LV:EU EE:EU ' +
  'US:AM CA:AM BR:AM MX:AM AR:AM CL:AM CO:AM PE:AM EC:AM UY:AM VE:AM CU:AM CR:AM ' +
  'NG:AF ZA:AF EG:AF KE:AF ET:AF GH:AF MA:AF DZ:AF TN:AF UG:AF TZ:AF CM:AF SN:AF AU:OC NZ:OC';
const LANGS = 'vi zh ja ko th id ms tr ar fa he ru uk pl cs hu ro bg sr hr el de fr es pt it nl sv no fi da hi bn ur ta sw';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0, budgetPause = null;
async function getJson(u) {
  for (let k = 0; k < 4;) {
    if (budgetPause) await budgetPause;
    requests++;
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'PPP-Translate-corpus/1.0', Accept: 'application/json' } });
      const left = r.headers.get('x-ratelimit-remaining');
      if (r.status === 429 && left !== null && Number(left) <= 0) { // today's free searches are spent: wait for more
        if (!budgetPause) {
          const wait = (Number(r.headers.get('x-ratelimit-reset')) || 3600) + 60;
          console.log(`\n${new Date().toISOString()} OpenAlex daily budget spent, waiting ${(wait / 3600).toFixed(1)} h`);
          budgetPause = sleep(wait * 1000).then(() => { budgetPause = null; });
        }
        continue;
      }
      k++;
      if (r.status === 429 || r.status >= 500) { await sleep(1500 * k); continue; }
      if (!r.ok) return { error: 'HTTP ' + r.status };
      return { json: await r.json() };
    } catch (e) { k++; await sleep(1000 * k); }
  }
  return { error: 'api unreachable' };
}
const SELECT = 'id,doi,title,publication_year,language,type,best_oa_location,primary_location,primary_topic';
const filterParam = (filter) => encodeURIComponent(filter).replace(/%3A/g, ':').replace(/%2C/g, ',').replace(/%7C/g, '|');
async function oa(filter, seed, n) {
  const { json, error } = await getJson(`https://api.openalex.org/works?filter=${filterParam(filter)}&sample=${n}&seed=${seed}&per-page=${n}&select=${SELECT}`);
  return { results: (json && json.results) || [], error };
}
const shortId = (url) => String(url || '').split('/').pop();
const topicOf = (w) => ({ field: (w.primary_topic && w.primary_topic.field && w.primary_topic.field.display_name) || null, subfield: (w.primary_topic && w.primary_topic.subfield && w.primary_topic.subfield.display_name) || null });
async function listSubfields() {
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const { json, error } = await getJson(`https://api.openalex.org/subfields?per-page=100&page=${page}`);
    if (error) throw new Error('subfield list: ' + error);
    all.push(...json.results);
    if (json.results.length < 100) break;
  }
  return all.map((s) => ({ id: shortId(s.id), field: shortId(s.field && s.field.id) }));
}

const hostFail = new Map();
const hostOk = new Map();
const failReasons = new Map();
const noteFail = (host, why) => { hostFail.set(host, (hostFail.get(host) || 0) + 1); const k = String(why).replace(/\d{3,}/g, 'N').slice(0, 60); failReasons.set(k, (failReasons.get(k) || 0) + 1); };
// a host that mostly refuses is left alone; one bad link among many good ones does not ban a big repository
const refuses = (host) => (hostFail.get(host) || 0) >= 3 && (hostFail.get(host) || 0) > 2 * (hostOk.get(host) || 0);
const nextSlot = new Map();
async function takeTurn(host) {
  const at = Math.max(Date.now(), nextSlot.get(host) || 0);
  nextSlot.set(host, at + (ARXIV.test(host) ? 4000 : 2000)); // arXiv asks for no more than one request in 3 s
  if (at > Date.now()) await sleep(at - Date.now());
}
const taken = new Set(); // work ids already held or tried, so that two strata do not fetch the same paper
const pdfUrl = (w) => String(w.best_oa_location.pdf_url).replace(/^http:\/\//i, 'https://').replace(/^https:\/\/(www\.)?arxiv\.org\//i, 'https://export.arxiv.org/');

/** One search page of one stratum. True when the stratum should get another turn. */
async function fetchPage(st, record) {
  const { results, error } = st.list ? { results: st.list.slice(st.next * SAMPLE, (st.next + 1) * SAMPLE) } : await oa(st.filter, SEED + st.next * 100, SAMPLE);
  if (error && !results.length) { st.error = error; return ++st.errors < 3; }
  st.next++;
  const fresh = results.filter((w) => !st.seen.has(w.id));
  fresh.forEach((w) => st.seen.add(w.id));
  if (!fresh.length) return false; // a small stratum: every paper of it has been looked at
  for (const w of fresh) {
    if (st.have >= st.want) break;
    if (!w.best_oa_location || !w.best_oa_location.pdf_url || taken.has(w.id)) continue;
    const url = pdfUrl(w);
    let host = '';
    try { host = new URL(url).hostname; } catch { continue; }
    if (refuses(host) || (hostOk.get(host) || 0) >= capFor(host)) continue;
    taken.add(w.id);
    await takeTurn(host);
    try {
      const buf = await downloadPdf(url);
      if (buf.length > MAX_BYTES) { noteFail(host, 'too big'); continue; }
      const file = `${st.key}-${++st.have}-${String(w.id).replace(/\D/g, '')}.pdf`;
      fs.writeFileSync(path.join(OUT, 'pdfs', file), buf);
      if (MIRROR) try { fs.linkSync(path.join(OUT, 'pdfs', file), path.join(MIRROR, file)); } catch (e) { if (e.code !== 'EEXIST') console.log('mirror: ' + e.message); }
      const src = (w.best_oa_location.source || w.primary_location && w.primary_location.source || {});
      hostOk.set(host, (hostOk.get(host) || 0) + 1);
      record({ file, stratum: st.key, kind: st.kind, country: st.country || w.country || null, region: st.region || null, stratumLang: st.lang || null, type: w.type || null, ...topicOf(w), id: w.id, doi: w.doi || null, title: String(w.title || '').slice(0, 200), year: w.publication_year, language: w.language, journal: src.display_name || null, publisher: src.host_organization_name || null, license: w.best_oa_location.license || null, url, bytes: buf.length });
    } catch (e) { noteFail(host, e && e.message || e); }
  }
  return st.have < st.want && (st.list ? st.next * SAMPLE < st.list.length : results.length >= SAMPLE && st.next < SEEDS);
}

/** One stratum per subfield out of the candidates picked from the snapshot, each in a fixed mixed order. */
function candidateStrata() {
  const buckets = new Map();
  for (const line of fs.readFileSync(FROM, 'utf8').split('\n')) {
    let c = null;
    try { c = JSON.parse(line); } catch { continue; }
    if (!c || !c.best_oa_location) continue;
    if (!buckets.has(c.bucket)) buckets.set(c.bucket, []);
    buckets.get(c.bucket).push(c);
  }
  const hash = (id) => require('crypto').createHash('md5').update(id).digest('hex');
  return [...buckets].map(([bucket, list]) => ({ key: 'x-' + bucket, kind: 'snapshot', want: PER_BUCKET, list: list.map((c) => [hash(c.id), c]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((p) => p[1]) }));
}

async function buildStrata() {
  if (FROM) return candidateStrata();
  const strata = [];
  const oaArticle = 'open_access.is_oa:true,type:article';
  if (PER_SUBFIELD > 0 || VI_PER_FIELD > 0) {
    const subs = await listSubfields();
    if (PER_SUBFIELD > 0) for (const s of subs) strata.push({ key: 's-' + s.id, kind: 'subfield', filter: `primary_topic.subfield.id:${s.id},${oaArticle}`, want: PER_SUBFIELD });
    if (VI_PER_FIELD > 0) for (const f of [...new Set(subs.map((s) => s.field))]) strata.push({ key: 'v-' + f, kind: 'vi-field', lang: 'vi', filter: `language:vi,primary_topic.field.id:${f},open_access.is_oa:true`, want: VI_PER_FIELD });
  }
  for (const c of COUNTRIES.split(' ')) { const [code, region] = c.split(':'); if (ONLY.length && !ONLY.includes(code.toLowerCase())) continue; strata.push({ key: 'c-' + code.toLowerCase(), kind: 'country', country: code, region, filter: `authorships.institutions.country_code:${code},${oaArticle}`, want: PER_COUNTRY }); }
  if (PER_LANG > 0) for (const l of LANGS.split(' ')) { if (ONLY.length && !ONLY.includes(l)) continue; strata.push({ key: 'l-' + l, kind: 'language', lang: l, filter: `language:${l},${oaArticle}`, want: PER_LANG }); }
  if (PER_TYPE > 0) for (const t of TYPES) strata.push({ key: 't-' + t, kind: 'type', filter: `open_access.is_oa:true,type:${t}`, want: PER_TYPE });
  if (VI_THESES > 0) strata.push({ key: 't-dissertation-vi', kind: 'type', lang: 'vi', filter: 'language:vi,open_access.is_oa:true,type:dissertation', want: VI_THESES });
  return strata;
}

/** A PDF saved just before a stop may be in no list: take it back in by its name. */
function adoptStrays(manifest, strata) {
  const listed = new Set(manifest.files.map((f) => f.file));
  const byKey = new Map(strata.map((s) => [s.key, s]));
  for (const file of fs.readdirSync(path.join(OUT, 'pdfs'))) {
    const m = /^(.+)-\d+-(\d+)\.pdf$/.exec(file);
    const st = m && !listed.has(file) && byKey.get(m[1]);
    if (st) manifest.files.push({ file, stratum: st.key, kind: st.kind, country: st.country || null, region: st.region || null, stratumLang: st.lang || null, id: 'https://openalex.org/W' + m[2], bytes: fs.statSync(path.join(OUT, 'pdfs', file)).size });
  }
}

/** Field and subfield for entries that were recorded without them. */
async function fillTopics(files) {
  const open = files.filter((f) => f.field === undefined && f.id);
  for (let i = 0; i < open.length; i += 100) {
    const part = open.slice(i, i + 100);
    const { json } = await getJson(`https://api.openalex.org/works?filter=${filterParam('ids.openalex:' + part.map((f) => shortId(f.id)).join('|'))}&per-page=100&select=id,language,type,primary_topic`);
    if (!json) return;
    const byId = new Map(json.results.map((w) => [w.id, w]));
    for (const f of part) { const w = byId.get(f.id); if (w) Object.assign(f, topicOf(w), { type: f.type || w.type, language: f.language || w.language }); }
  }
}

const readJson = (file, dflt) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return dflt; throw e; } };
const writeJson = (file, value) => { fs.writeFileSync(file + '.tmp', JSON.stringify(value)); fs.renameSync(file + '.tmp', file); }; // never half written

(async () => {
  fs.mkdirSync(path.join(OUT, 'pdfs'), { recursive: true });
  const mfPath = path.join(OUT, 'manifest.json'), logPath = path.join(OUT, 'manifest.jsonl'), statePath = path.join(OUT, 'state.json');
  // two runs writing the same folder would undo each other's notes
  const lockPath = path.join(OUT, 'running.pid');
  const holder = Number(fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8'));
  if (holder) {
    let alive = true;
    try { process.kill(holder, 0); } catch (e) { alive = e.code !== 'ESRCH'; }
    if (alive) { console.error(`this folder is already being filled by process ${holder}; if that is not so, delete ${lockPath}`); process.exit(3); }
  }
  fs.writeFileSync(lockPath, String(process.pid));
  process.on('exit', () => { try { fs.unlinkSync(lockPath); } catch { /* already gone */ } });
  const manifest = readJson(mfPath, { built: new Date().toISOString(), seed: SEED, files: [], strata: [] });
  if (fs.existsSync(logPath)) {
    const listed = new Set(manifest.files.map((f) => f.file));
    for (const line of fs.readFileSync(logPath, 'utf8').split('\n')) {
      let item = null;
      try { item = JSON.parse(line); } catch { continue; } // the last line of a stopped run can be cut off
      if (item && !listed.has(item.file)) { manifest.files.push(item); listed.add(item.file); }
    }
  }
  const state = readJson(statePath, {}); // stratum key -> next search page
  const strata = await buildStrata();
  adoptStrays(manifest, strata);
  if (!FROM) await fillTopics(manifest.files); // no searches at all with --from
  writeJson(mfPath, manifest);
  fs.writeFileSync(logPath, '');
  const have = new Map();
  for (const f of manifest.files) {
    have.set(f.stratum, (have.get(f.stratum) || 0) + 1);
    taken.add(f.id);
    try { const h = new URL(f.url).hostname; hostOk.set(h, (hostOk.get(h) || 0) + 1); } catch { /* adopted entries have no url */ }
  }
  for (const s of strata) Object.assign(s, { have: have.get(s.key) || 0, next: state[s.key] || 0, seen: new Set(), errors: 0 });
  // one stratum of each kind in turn
  const groups = [...new Set(strata.map((s) => s.kind))].map((k) => strata.filter((s) => s.kind === k && s.have < s.want && (s.list ? s.next * SAMPLE < s.list.length : s.next < SEEDS)));
  const queue = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) for (const g of groups) if (i < g.length) queue.push(g[i]);
  const total = queue.length;
  console.log(`${new Date().toISOString()} strata: ${strata.length} (${total} to fetch), target ${strata.reduce((n, s) => n + s.want, 0)} files, ${manifest.files.length} held, jobs ${JOBS}`);
  let done = 0, lastLine = 0;
  const record = (item) => { manifest.files.push(item); fs.appendFileSync(logPath, JSON.stringify(item) + '\n'); };
  async function worker() {
    while (queue.length) {
      const st = queue.shift();
      if (await fetchPage(st, record)) queue.push(st);
      else { done++; manifest.strata.push({ key: st.key, got: st.have, error: st.error || null }); }
      state[st.key] = st.next;
      writeJson(statePath, state);
      if (Date.now() - lastLine > 60000) { lastLine = Date.now(); console.log(`${new Date().toISOString()} ${manifest.files.length} PDFs, ${done}/${total} strata finished, ${requests} searches`); }
      await sleep(150);
    }
  }
  await Promise.all(Array.from({ length: JOBS }, worker));
  writeJson(mfPath, manifest);
  fs.writeFileSync(logPath, '');
  const tally = (key, files = manifest.files) => { const c = {}; for (const f of files) if (f[key]) c[f[key]] = (c[f[key]] || 0) + 1; return c; };
  console.log('\n--- by kind of stratum:', JSON.stringify(tally('kind')));
  console.log('by region (country strata):', JSON.stringify(tally('region', manifest.files.filter((f) => f.kind === 'country'))));
  console.log('by field:', JSON.stringify(tally('field')));
  console.log(`files ${manifest.files.length}, countries ${Object.keys(tally('country')).length}, languages ${Object.keys(tally('language')).length}, subfields ${Object.keys(tally('subfield')).length}`);
  console.log('download failures by reason:', JSON.stringify([...failReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)));
  console.log('hosts that refused 3+ times:', [...hostFail.entries()].filter(([, n]) => n >= 3).map(([h]) => h).slice(0, 15).join(' '));
})();
