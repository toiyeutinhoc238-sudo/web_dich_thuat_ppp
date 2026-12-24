#!/usr/bin/env node
// Batch layout audit of a folder of PDFs with ONE Chrome (needs puppeteer-core + Chrome, like audit-layout.js).
//
//   node scripts/audit-corpus.js <pdfDir> <outDir> [--jobs=3] [--timeout=300] [--only=regex] [--compare=<previousOutDir>] [--root=<public dir>] [--chrome=path] [--shuffle] [--retry] [--follow=<minutes>]
//
// For every PDF it runs the real extraction (pdf-layout-engine.js in headless Chrome) and writes <outDir>/<name>.json, then
// prints one line per PDF and a summary. --shuffle reads the PDFs in a mixed but repeatable order, so that the papers done
// so far are a fair sample of a very large folder. --follow keeps taking the PDFs that are added while it runs, until none
// has arrived for that many minutes. --retry reads again the PDFs whose saved result is an error. A run can be resumed (finished PDFs are skipped) and compared with an earlier run
// (--compare reads the per-paper JSON of both folders, so papers that timed out in a parallel run can be re-run alone and copied in).
// What it measures per paper:
//   miss      share of the PDF's letters that are in no block (running headers / page numbers count, so it is never 0)
//   lost      text that lies inside a text block's box but is missing from that block
//   suspect   text items outside every block that do NOT look like page furniture (page number, ISSN/DOI/copyright line,
//             a line that repeats on 3+ pages): these are the "silently dropped text" candidates
//   overlap / offpage / inverted / empty   geometry and reading-order sanity of the blocks (no ground truth needed)
//   error / timeout   the extraction itself failed
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const argv = process.argv.slice(2);
const pos = argv.filter((a) => !a.startsWith('--'));
const flag = (n, d) => { const a = argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.slice(n.length + 3) : d; };
if (pos.length < 2) { console.error('usage: node scripts/audit-corpus.js <pdfDir> <outDir> [--jobs=3] [--timeout=300] [--only=regex] [--compare=<prevOutDir>]'); process.exit(2); }
const [PDF_DIR, OUT_DIR] = pos.map((p) => path.resolve(p));
const JOBS = +flag('jobs', 3), TIMEOUT = +flag('timeout', 300) * 1000, ONLY = flag('only', '') ? new RegExp(flag('only', ''), 'i') : null, COMPARE = flag('compare', '');
const CHROME = flag('chrome', process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const MAX_PAGES = 150; // the app refuses longer PDFs
const SHUFFLE = argv.includes('--shuffle'), RETRY = argv.includes('--retry'), FOLLOW = +flag('follow', 0);
// what is kept in memory for the summary: everything of a paper stays in its own JSON file
const compact = (r) => ({ ...r, suspects: undefined, rescuedBlocks: undefined, pages: undefined, lostEx: undefined, overlapEx: undefined, invEx: undefined });
const ROOT = path.resolve(flag('root', path.join(__dirname, '..', 'public'))); // --root=<other copy of public/> audits another version (A/B)
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.wasm': 'application/wasm' };

// ---------- in-page part: extraction + raw measurements ----------
async function auditInPage(maxPages) {
  const t0 = performance.now();
  const eng = await import('/js/pdf-layout-engine.js');
  const file = document.getElementById('tf').files[0];
  const lib = await eng.ensurePdfJs();
  const pdf = await lib.getDocument({ isEvalSupported:false, data: new Uint8Array(await file.arrayBuffer()) }).promise;
  if (pdf.numPages > maxPages) return { skipped: 'pages>' + maxPages, numPages: pdf.numPages };
  let doc;
  try { doc = await eng.extractPdfWithVisualLayout(file); } catch (e) { return { error: String((e && e.message) || e).slice(0, 300), numPages: pdf.numPages }; }
  const extractMs = Math.round(performance.now() - t0);
  let lang = null; try { lang = (await import('/js/lang-detect.js')).detectLanguageFromBlocks(doc.blocks); } catch { /* optional */ }
  const norm = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const blockText = (b) => (typeof b.source === 'string' ? b.source : JSON.stringify(b.source || ''));
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p); const tc = await page.getTextContent();
    // a page the engine read from the side (landscape table on a portrait sheet) has its blocks in that turned frame
    const turn = Number((((doc.sourceMeta || {}).pagesMeta || []).find((m) => m.pageNum === p) || {}).viewRotation) || 0;
    const vp = page.getViewport({ scale: 1, rotation: ((page.rotate || 0) + turn) % 360 });
    const items = []; const seenItem = new Set();
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = lib.Util.transform(vp.transform, it.transform); const h = Math.hypot(t[2], t[3]) || 10;
      const dk = it.str + '|' + Math.round(t[4] / 2.5) + '|' + Math.round(t[5] / 2.5); if (seenItem.has(dk)) continue; seenItem.add(dk);
      items.push({ s: it.str, x: t[4] / vp.width * 100, y: (t[5] - h) / vp.height * 100, w: (it.width || 0) / vp.width * 100, h: h / vp.height * 100 });
    }
    const bl = doc.blocks.filter((b) => b.pdfLayout && b.pdfLayout.page === p);
    const inBox = (it, b) => { const l = b.pdfLayout; const cx = it.x + it.w / 2, cy = it.y + it.h * 0.6; return cx >= l.xPct - 0.6 && cx <= l.xPct + l.wPct + 0.6 && cy >= l.yPct - 0.6 && cy <= l.yPct + l.hPct + 0.6; };
    const uncovered = items.filter((it) => !bl.some((b) => inBox(it, b)));
    const picBlocks = bl.filter((b) => b.type === 'figure' || b.type === 'math'); const inPic = (it) => picBlocks.some((b) => inBox(it, b));
    const picChars = norm(items.filter(inPic).map((i) => i.s).join('')).length;
    const pdfLetters = norm(items.filter((it) => !inPic(it)).map((i) => i.s).join('')); const blkLetters = norm(bl.map(blockText).join(''));
    const cnt = new Map(); for (const ch of blkLetters) cnt.set(ch, (cnt.get(ch) || 0) + 1);
    let miss = 0; for (const ch of pdfLetters) { const c = cnt.get(ch) || 0; if (c > 0) cnt.set(ch, c - 1); else miss++; }
    const lost = [];
    for (const it of items) {
      const n = norm(it.s); if (n.length < 3) continue;
      const cov = bl.filter((b) => inBox(it, b)); if (!cov.length) continue;
      const textual = cov.filter((b) => !['figure', 'table', 'math'].includes(b.type)); if (!textual.length) continue;
      if (!textual.some((b) => norm(blockText(b)).includes(n))) lost.push({ s: it.s.slice(0, 40), x: +it.x.toFixed(1), y: +it.y.toFixed(1), t: textual[0].type });
    }
    pages.push({ p, items: items.length, picChars, pdfChars: pdfLetters.length, blkChars: blkLetters.length, miss, lost: lost.slice(0, 15), lostN: lost.length,
      uncovered: uncovered.slice(0, 80).map((u) => ({ s: u.s.slice(0, 70), x: +u.x.toFixed(1), y: +u.y.toFixed(1), w: +u.w.toFixed(1), h: +u.h.toFixed(1) })), uncoveredN: uncovered.length,
      blocks: bl.map((b) => ({ t: b.type, x: +b.pdfLayout.xPct.toFixed(1), y: +b.pdfLayout.yPct.toFixed(1), w: +b.pdfLayout.wPct.toFixed(1), h: +b.pdfLayout.hPct.toFixed(1), n: blockText(b).length, r: b.rescued ? 1 : 0, s: blockText(b).replace(/\s+/g, ' ').slice(0, 50) })) });
  }
  const sample = pages.slice(0, 3).map((x) => x.blocks.map((b) => b.s).join(' ')).join(' ');
  const scripts = {};
  for (const ch of sample) { const c = ch.codePointAt(0); const k = c < 0x250 ? 'latin' : c < 0x530 ? 'cyrillic-greek' : c < 0x600 ? 'armenian-hebrew' : c < 0x700 ? 'arabic' : c < 0xE00 ? 'indic' : c < 0xE80 ? 'thai' : c >= 0x3040 && c < 0x3100 ? 'kana' : c >= 0x4E00 && c < 0xA000 ? 'han' : c >= 0xAC00 && c < 0xD7B0 ? 'hangul' : 'other'; scripts[k] = (scripts[k] || 0) + 1; }
  return { numPages: pdf.numPages, extractMs, lang, blocks: doc.blocks.length, pages, scripts, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null };
}

// ---------- node-side analysis ----------
const FURN = /issn|doi[:\s.]|https?:|www\.|\bcopyright|\u00a9|all rights reserved|creative commons|licen[cs]e|received|accepted|published|available online|downloaded from|journal homepage|e-?mail|orcid|vol(ume)?\.?\s*\d|\bpp?\.\s*\d|page \d+ of \d+|\bno\.\s*\d/i;
function analyse(raw) {
  if (raw.error || raw.skipped) return raw;
  const seen = new Map(); // normalised uncovered text -> set of pages (running furniture repeats)
  const nz = (s) => String(s).toLowerCase().replace(/\d+/g, '#').replace(/[^\p{L}#]/gu, '');
  for (const pg of raw.pages) for (const u of pg.uncovered) { const k = nz(u.s); if (k.length > 3) { if (!seen.has(k)) seen.set(k, new Set()); seen.get(k).add(pg.p); } }
  const suspects = []; const lostEx = []; const overlapEx = [], invEx = []; let miss = 0, chars = 0, lostN = 0, overlap = 0, offpage = 0, inverted = 0, empty = 0, rescued = 0, rescuedBlocks = [];
  const types = {};
  for (const pg of raw.pages) {
    miss += pg.miss; chars += pg.pdfChars; lostN += pg.lostN;
    for (const l of pg.lost) if (lostEx.length < 40) lostEx.push({ p: pg.p, s: l.s, x: l.x, y: l.y, t: l.t });
    for (const u of pg.uncovered) {
      if (u.y < 6.5 || u.y > 92) continue;
      if (!/[\p{L}]/u.test(u.s) || u.s.replace(/[^\p{L}]/gu, '').length < 3) continue;
      if (FURN.test(u.s)) continue;
      const k = nz(u.s); if (k.length > 3 && seen.get(k).size >= 3) continue;
      suspects.push({ p: pg.p, s: u.s, x: u.x, y: u.y });
    }
    const B = pg.blocks; const text = B.filter((b) => !['figure', 'table', 'math'].includes(b.t));
    for (const b of B) { types[b.t] = (types[b.t] || 0) + 1; if (b.r) { rescued++; rescuedBlocks.push({ p: pg.p, s: b.s }); } if (![b.x, b.y, b.w, b.h].every(Number.isFinite) || b.x < -2 || b.y < -2 || b.x + b.w > 102 || b.y + b.h > 102 || b.w <= 0 || b.h <= 0) offpage++; if (b.n === 0 && !['figure', 'table', 'math'].includes(b.t)) empty++; }
    for (let i = 0; i < text.length; i++) for (let j = i + 1; j < text.length; j++) {
      const a = text[i], b = text[j]; const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ix > 0 && iy > 0 && ix * iy / Math.min(a.w * a.h, b.w * b.h) > 0.35) { overlap++; if (overlapEx.length < 12) overlapEx.push({ p: pg.p, a: `${a.t}(${a.x},${a.y} ${a.w}x${a.h}) ${a.s}`, b: `${b.t}(${b.x},${b.y} ${b.w}x${b.h}) ${b.s}` }); }
    }
    for (let i = 1; i < text.length; i++) { // reading order: next block in the same column must not be higher up
      const a = text[i - 1], b = text[i]; if (!['paragraph', 'heading', 'bullet'].includes(a.t) || !['paragraph', 'heading', 'bullet'].includes(b.t)) continue;
      const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (ix / Math.min(a.w, b.w) > 0.6 && b.y + b.h * 0.5 < a.y - 1.5) { inverted++; if (invEx.length < 12) invEx.push({ p: pg.p, a: `${a.t}(${a.x},${a.y}) ${a.s}`, b: `${b.t}(${b.x},${b.y}) ${b.s}` }); }
    }
  }
  const scannedPages = raw.pages.filter((p) => p.items === 0).length; // no text layer: the app OCRs those (not an extraction failure)
  return { numPages: raw.numPages, extractMs: raw.extractMs, lang: raw.lang, scannedPages, blocks: raw.blocks, types, scripts: raw.scripts, heapMB: raw.heapMB, chars, miss, missRatio: chars ? +(miss / chars).toFixed(4) : 0, lostN, lostEx, overlapEx, invEx, suspectN: suspects.length, suspects: suspects.slice(0, 40), overlap, offpage, inverted, empty, rescued, rescuedBlocks: rescuedBlocks.slice(0, 10) };
}

// ---------- driver ----------
(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const list = () => fs.readdirSync(PDF_DIR).filter((f) => /\.pdf$/i.test(f) && (!ONLY || ONLY.test(f))).sort();
  const mixed = (names) => { if (!SHUFFLE) return names; const mix = new Map(names.map((f) => [f, require('crypto').createHash('md5').update(f).digest('hex')])); return names.sort((a, b) => (mix.get(a) < mix.get(b) ? -1 : 1)); };
  const files = mixed(list());
  const srv = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]); const f = path.join(ROOT, p === '/' ? '/index.html' : p); if (!f.startsWith(ROOT)) { r.writeHead(403); return r.end(); } fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(d); } }); });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res)); const port = srv.address().port;
  // Chrome can die on a hostile PDF or when memory runs out: relaunch it and retry the file instead of aborting a run of hundreds of files
  let browser = null, launching = null, relaunches = 0;
  const launch = () => puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'], protocolTimeout: TIMEOUT + 60000 });
  async function getBrowser() {
    if (browser && browser.connected) return browser;
    if (!launching) { if (browser) relaunches++; launching = launch().then((b) => { browser = b; launching = null; return b; }, (e) => { launching = null; throw e; }); }
    return launching;
  }
  await getBrowser();
  const results = new Map(); let next = 0, done = 0; const t00 = Date.now();
  async function one(name) {
    const out = path.join(OUT_DIR, name.replace(/\.pdf$/i, '') + '.json');
    if (fs.existsSync(out)) { try { const saved = JSON.parse(fs.readFileSync(out, 'utf8')); if (!(RETRY && saved.error)) return saved; } catch { /* redo */ } }
    const t0 = Date.now(); let res; let pg = null; const errs = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      pg = await (await getBrowser()).newPage();
      pg.on('pageerror', (e) => errs.push(String(e.message).slice(0, 160)));
      // a tab that is behind another one gets no animation frames, and pdf.js waits for them when it draws
      await pg.evaluateOnNewDocument(() => { window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 0); });
      await pg.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
      await pg.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'tf'; document.body.appendChild(i); });
      await (await pg.$('#tf')).uploadFile(path.join(PDF_DIR, name));
      let timer;
      const raw = await Promise.race([pg.evaluate(auditInPage, MAX_PAGES), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), TIMEOUT); })]).finally(() => clearTimeout(timer));
      res = analyse(raw);
      break;
    } catch (e) {
      const dead = /Connection closed|Target closed|Session closed|has disconnected|Protocol error/i.test(String(e.message));
      res = { error: /timeout/.test(e.message) ? 'timeout' : String(e.message).slice(0, 200) };
      try { if (pg) await pg.close(); } catch { /* ignore */ }
      pg = null;
      if (dead && attempt < 3) { res = null; await new Promise((r) => setTimeout(r, 1500 * attempt)); continue; }
      break;
    }
    }
    res.file = name; res.wallMs = Date.now() - t0; if (errs.length) res.pageErrors = errs.slice(0, 3);
    try { if (pg) await pg.close(); } catch { /* ignore */ }
    fs.writeFileSync(out, JSON.stringify(res));
    return res;
  }
  async function worker() { while (next < files.length) { const name = files[next++]; const r = await one(name); results.set(name, compact(r)); done++; process.stdout.write(`\r${done}/${files.length}  ${((Date.now() - t00) / 60000).toFixed(1)} min   `); } }
  for (;;) {
    await Promise.all(Array.from({ length: JOBS }, worker));
    let fresh = [];
    for (let waited = 0; !fresh.length && waited < FOLLOW; waited++) {
      await new Promise((r) => setTimeout(r, 60000));
      const known = new Set(files);
      fresh = list().filter((f) => !known.has(f) && Date.now() - fs.statSync(path.join(PDF_DIR, f)).mtimeMs > 5000);
    }
    if (!fresh.length) break;
    files.push(...mixed(fresh));
  }
  try { await browser.close(); } catch { /* ignore */ } srv.close();
  if (relaunches) console.log(`\n(Chrome was relaunched ${relaunches} time(s) during the run)`);
  const rows = files.map((f) => results.get(f));
  fs.writeFileSync(path.join(OUT_DIR, '_summary.json'), JSON.stringify(rows));
  const ok = rows.filter((r) => r && !r.error && !r.skipped && r.scannedPages < r.numPages * 0.8); // scanned PDFs (no text layer) are reported separately
  const scanned = rows.filter((r) => r && !r.error && !r.skipped && r.scannedPages >= r.numPages * 0.8);
  const sum = (k) => ok.reduce((n, r) => n + (r[k] || 0), 0);
  console.log('\n\nfile                                       pages blocks  extract  miss%  lost susp  ovl  off  inv  emp resc');
  for (const r of rows) {
    if (r.error || r.skipped) { console.log(`${r.file.slice(0, 42).padEnd(42)} ${(r.error ? 'ERROR ' : 'SKIP ') + (r.error || r.skipped)}`); continue; }
    console.log(`${r.file.slice(0, 42).padEnd(42)} ${String(r.numPages).padStart(5)} ${String(r.blocks).padStart(6)} ${String(r.extractMs).padStart(7)}ms ${(r.missRatio * 100).toFixed(1).padStart(5)} ${String(r.lostN).padStart(5)} ${String(r.suspectN).padStart(4)} ${String(r.overlap).padStart(4)} ${String(r.offpage).padStart(4)} ${String(r.inverted).padStart(4)} ${String(r.empty).padStart(4)} ${String(r.rescued).padStart(4)}`);
  }
  const errs = rows.filter((r) => r.error), skip = rows.filter((r) => r.skipped);
  console.log(`\nPDFs ${rows.length}: audited ${ok.length}, scanned (no text layer) ${scanned.length}, errors ${errs.length}, skipped ${skip.length}; pages ${sum('numPages')}, blocks ${sum('blocks')}`);
  console.log(`mean miss ${(100 * sum('miss') / Math.max(1, sum('chars'))).toFixed(2)}% | papers with lost text ${ok.filter((r) => r.lostN).length} (${sum('lostN')} items) | papers with suspect dropped text ${ok.filter((r) => r.suspectN).length} (${sum('suspectN')} items) | overlap ${sum('overlap')} | offpage ${sum('offpage')} | inverted ${sum('inverted')} | empty ${sum('empty')} | rescued ${sum('rescued')}`);
  if (COMPARE && fs.existsSync(COMPARE)) {
    // per-paper JSON of both runs: _summary.json is stale after a resumed run or after timed-out papers were re-run alone and copied in
    const loadDir = (d) => new Map(fs.readdirSync(d).filter((f) => f.endsWith('.json') && !f.startsWith('_')).map((f) => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); return [j.file || f.replace(/\.json$/, '.pdf'), j]; }));
    const prev = loadDir(COMPARE), cur = loadDir(OUT_DIR);
    const fine = (r) => r && !r.error && !r.skipped && r.numPages && !(r.scannedPages >= r.numPages * 0.8);
    const common = [...cur.keys()].filter((k) => fine(cur.get(k)) && fine(prev.get(k)));
    const tot = (m, k) => common.reduce((n, key) => n + (m.get(key)[k] || 0), 0);
    const nPap = (m, k) => common.filter((key) => m.get(key)[k]).length;
    console.log('\n--- compared with ' + COMPARE + ' on the ' + common.length + ' papers that are fine in both runs:');
    console.log(''.padEnd(30) + 'before'.padStart(13) + 'now'.padStart(13));
    const line = (label, a, b) => console.log(label.padEnd(30) + String(a).padStart(13) + String(b).padStart(13));
    line('pages', tot(prev, 'numPages'), tot(cur, 'numPages'));
    line('blocks', tot(prev, 'blocks'), tot(cur, 'blocks'));
    line('mean miss %', (100 * tot(prev, 'miss') / Math.max(1, tot(prev, 'chars'))).toFixed(2), (100 * tot(cur, 'miss') / Math.max(1, tot(cur, 'chars'))).toFixed(2));
    line('lost items (papers)', tot(prev, 'lostN') + ' (' + nPap(prev, 'lostN') + ')', tot(cur, 'lostN') + ' (' + nPap(cur, 'lostN') + ')');
    line('suspect items (papers)', tot(prev, 'suspectN') + ' (' + nPap(prev, 'suspectN') + ')', tot(cur, 'suspectN') + ' (' + nPap(cur, 'suspectN') + ')');
    for (const k of ['overlap', 'inverted', 'offpage', 'empty', 'rescued']) line(k, tot(prev, k), tot(cur, k));
    line('extract seconds', (tot(prev, 'extractMs') / 1000).toFixed(0), (tot(cur, 'extractMs') / 1000).toFixed(0));
    console.log('\nchanged papers (only files that changed):');
    let same = 0;
    for (const k of common) { const r = cur.get(k), q = prev.get(k); const d = ['blocks', 'lostN', 'suspectN', 'overlap', 'offpage', 'inverted', 'empty'].filter((f) => r[f] !== q[f]); if (!d.length && Math.abs(r.missRatio - q.missRatio) < 0.0005) { same++; continue; } console.log(`${k.slice(0, 40).padEnd(40)} ` + d.map((f) => `${f} ${q[f]}->${r[f]}`).join('  ') + `  miss ${(q.missRatio * 100).toFixed(1)}->${(r.missRatio * 100).toFixed(1)}`); }
    console.log(`unchanged: ${same}`);
  }
  process.exit(0);
})();
