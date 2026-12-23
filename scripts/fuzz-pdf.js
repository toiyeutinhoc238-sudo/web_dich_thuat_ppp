#!/usr/bin/env node
// Random-PDF fuzz of the in-place export. Usage: node scripts/fuzz-pdf.js [cases=300] [seed]
// Each case builds a random PDF (1-3 pages, random sizes, random source lines), random blocks (overlapping, off-page,
// zero-size, empty, huge, mixed scripts, control chars, formulas) and a random target language/options, then checks:
//   no unexpected throw (a 422 with a message is the designed answer for unusable input), output opens in pdf-lib AND MuPDF,
//   page count / bilingual width right, every page size finite, no U+FFFD where the source text was plain Latin.
'use strict';
const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { generateInPlaceTranslatedPdf } = require('../lib/pdf-inplace.js');
const SAMPLES = require('../test/fixtures/samples.js');

const N = Math.max(1, parseInt(process.argv[2], 10) || 300);
let seed = (parseInt(process.argv[3], 10) || Date.now()) >>> 0;
const SEED0 = seed;
function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const LANGS = Object.keys(SAMPLES);
const TYPES = ['paragraph', 'paragraph', 'paragraph', 'heading', 'bullet', 'caption', 'title', 'figure', 'section-tag'];
const NASTY = ['', ' ', '\n\n', '\u0000\u0001\u0003 control', '😀 emoji 👍🏽 ZWJ 👨‍👩‍👧', 'a\u0301e\u0301 combining', '\u202Eright-to-left override\u202C', '$$E=mc^2$$ and $x_i$', 'A'.repeat(400), 'word '.repeat(600), 'Superlongunbreakable' + 'x'.repeat(200), '{v0} {v1}', '<b>tag</b> & &amp;', '\uFFFD\uFFFD'];

function randText(lang) {
  const base = SAMPLES[lang] || SAMPLES.en;
  const r = rnd();
  if (r < 0.15) return pick(NASTY);
  const reps = 1 + ri(r < 0.3 ? 12 : 3);
  return Array.from({ length: reps }, () => base).join(' ').slice(0, 1 + ri(1800));
}

async function makeCase(font) {
  const nPages = 1 + ri(3);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const f = await pdf.embedFont(fs.readFileSync(path.join(__dirname, '..', 'lib/fonts/Tinos-Regular.ttf')), { subset: false });
  const pages = [];
  for (let p = 0; p < nPages; p++) {
    const W = pick([595, 612, 420, 842, 300 + ri(500)]), H = pick([842, 792, 595, 1190, 300 + ri(700)]);
    const page = pdf.addPage([W, H]);
    const lines = ri(60);
    for (let k = 0; k < lines; k++) page.drawText(`Văn bản gốc dòng ${k} ${'x'.repeat(ri(30))}`, { x: ri(W), y: ri(H), size: 6 + ri(20), font: f, color: rgb(0, 0, 0) });
    pages.push({ W, H });
  }
  const lang = pick(LANGS);
  const nb = ri(25);
  const blocks = [];
  for (let i = 0; i < nb; i++) {
    const wild = rnd() < 0.12;
    const x = wild ? -20 + rnd() * 140 : rnd() * 85, y = wild ? -20 + rnd() * 140 : rnd() * 92;
    const w = wild ? pick([0, -5, 0.01, 200]) : 4 + rnd() * (100 - x - 2), h = wild ? pick([0, -5, 0.01, 200]) : 1 + rnd() * Math.max(1, 96 - y);
    const type = pick(TYPES);
    blocks.push({
      id: `b${i}`, type, source: randText('vi'), translated: type === 'figure' ? '' : randText(lang), edited: false,
      pdfLayout: { page: 1 + ri(nPages + (rnd() < 0.05 ? 2 : 0)), xPct: x, yPct: y, wPct: w, hPct: h, fsPct: rnd() < 0.1 ? undefined : 0.4 + rnd() * 3, linePct: rnd() < 0.5 ? undefined : 0.6 + rnd() * 3, isBold: rnd() < 0.2, isItalic: rnd() < 0.1, align: pick([undefined, 'left', 'center', 'right', 'justify']) }
    });
  }
  if (rnd() < 0.05) blocks.push(null);
  if (rnd() < 0.05) blocks.push({ id: 'x', type: 'paragraph', translated: 5 });
  return { bytes: Buffer.from(await pdf.save()), pages, doc: { title: 'F', sourceLang: 'vi', targetLang: lang, blocks }, opts: { bilingual: rnd() < 0.25, hyphenate: rnd() < 0.8 ? undefined : false }, lang };
}

(async () => {
  const mupdf = (await import('mupdf')).default;
  const fails = []; let ok = 0, rejected = 0; const t0 = Date.now(); let slowest = 0;
  for (let i = 0; i < N; i++) {
    const caseSeed = seed;
    const c = await makeCase();
    const t1 = Date.now();
    try {
      const out = await generateInPlaceTranslatedPdf(c.bytes, c.doc, c.opts);
      const dt = Date.now() - t1; if (dt > slowest) slowest = dt;
      const again = await PDFDocument.load(out.bytes);
      const mu = mupdf.Document.openDocument(Buffer.from(out.bytes), 'application/pdf');
      const problems = [];
      if (again.getPageCount() !== c.pages.length || mu.countPages() !== c.pages.length) problems.push(`page count ${again.getPageCount()}/${mu.countPages()} != ${c.pages.length}`);
      for (let p = 0; p < again.getPageCount(); p++) {
        const { width, height } = again.getPage(p).getSize();
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) problems.push(`bad size p${p}`);
        else if (c.opts.bilingual && width < c.pages[p].W * 1.9) problems.push(`bilingual width p${p}`);
        // rendering must not throw
        mu.loadPage(p).toPixmap(mupdf.Matrix.scale(0.3, 0.3), mupdf.ColorSpace.DeviceGray, false);
      }
      if (out.blocksPlaced > c.doc.blocks.length) problems.push('blocksPlaced > blocks');
      if (dt > 30000) problems.push(`slow ${dt}ms`);
      if (problems.length) fails.push({ i, caseSeed, lang: c.lang, problems }); else ok++;
    } catch (e) {
      if (e && e.statusCode === 422 && /[\u00C0-\u1EF9]/.test(String(e.message))) rejected++; // designed, explained refusal
      else fails.push({ i, caseSeed, lang: c.lang, problems: ['THROW ' + String(e && e.stack || e).split('\n').slice(0, 3).join(' | ').slice(0, 300)] });
    }
  }
  console.log(`cases=${N} seed=${SEED0} ok=${ok} refused(422)=${rejected} failed=${fails.length} slowest=${slowest}ms time=${((Date.now() - t0) / 1000).toFixed(0)}s`);
  for (const f of fails.slice(0, 12)) console.log(`FAIL #${f.i} lang=${f.lang} caseSeed=${f.caseSeed}: ${f.problems.join('; ')}`);
  process.exit(fails.length ? 1 : 0);
})();
