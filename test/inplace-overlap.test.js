'use strict';
// The in-place export must not write translated text on other text: boxes that reach into each other, a formula inside a
// paragraph, and a scanned page whose printed words stay in the picture.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts, degrees, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { ROOT } = require('./helpers.js');
const { generateInPlaceTranslatedPdf } = require('../lib/pdf-inplace.js');

const PAGE_W = 595, PAGE_H = 842;
const layout = (x, y, w, h) => ({ page: 1, xPct: (x / PAGE_W) * 100, yPct: (y / PAGE_H) * 100, wPct: (w / PAGE_W) * 100, hPct: (h / PAGE_H) * 100, fsPct: (11 / PAGE_H) * 100, linePct: (14 / PAGE_H) * 100 });
const para = (id, source, translated, box) => ({ id, type: 'paragraph', source, translated, pdfLayout: layout(...box) });
const docOf = (blocks) => ({ title: 'T', sourceLang: 'vi', targetLang: 'en', blocks });

/** One page with `lines` of source text, each {text, x, y (baseline from the top)}. */
async function sourcePdf(lines, extra) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fs.readFileSync(path.join(ROOT, 'lib/fonts/Tinos-Regular.ttf')), { subset: false });
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  if (extra) await extra(pdf, page);
  for (const l of lines) page.drawText(l.text, { x: l.x, y: PAGE_H - l.y, size: 11, font, color: rgb(0, 0, 0), opacity: l.hidden ? 0 : 1 });
  return Buffer.from(await pdf.save());
}
const column = (x, y, n, word) => Array.from({ length: n }, (_, k) => ({ text: `${word} dòng chữ gốc số ${k} của đoạn văn`, x, y: y + 11 + k * 14 }));

/** The lines of page 1 of the output: {text, x0, x1, y (baseline), size}. */
async function linesOf(bytes) {
  const mupdf = (await import('mupdf')).default;
  const page = mupdf.Document.openDocument(Buffer.from(bytes), 'application/pdf').loadPage(0);
  return JSON.parse(page.toStructuredText('preserve-whitespace').asJSON()).blocks.flatMap((b) => b.lines || [])
    .filter((l) => l.text.trim()).map((l) => ({ text: l.text, x0: l.bbox.x, x1: l.bbox.x + l.bbox.w, y: l.y, size: l.font.size }));
}

/** Pairs of lines printed on top of each other. */
function collisions(lines) {
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i], b = lines[j];
      if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 3 && Math.abs(a.y - b.y) < Math.min(a.size, b.size) * 0.7) hits.push([a.text, b.text]);
    }
  }
  return hits;
}

const ALPHA = 'Alpha describes the first method that the study has used for every sample. '.repeat(4);
const BETA = 'Beta explains how the second group was measured and compared afterwards. '.repeat(3);

test('two paragraphs cut from the same lines are written one after the other', async () => {
  const bytes = await sourcePdf(column(50, 100, 8, 'Một'));
  const out = await generateInPlaceTranslatedPdf(bytes, docOf([
    para('a', 'Một đoạn văn thứ nhất', ALPHA, [50, 100, 250, 120]),
    para('b', 'Phần còn lại khác hẳn', BETA, [50, 160, 250, 100])
  ]));
  const lines = await linesOf(out.bytes);
  assert.deepEqual(collisions(lines), []);
  const text = lines.map((l) => l.text).join(' ');
  assert.match(text, /Alpha describes/);
  assert.match(text, /Beta explains/);
});

test('a paragraph whose box reaches into the next one ends where that one begins', async () => {
  const bytes = await sourcePdf([...column(50, 100, 7, 'Một'), ...column(50, 210, 7, 'Hai')]);
  const out = await generateInPlaceTranslatedPdf(bytes, docOf([
    para('a', 'Một đoạn văn thứ nhất', ALPHA + ALPHA, [50, 100, 250, 122]),
    para('b', 'Phần còn lại khác hẳn', BETA, [50, 204, 250, 110])
  ]));
  const lines = await linesOf(out.bytes);
  assert.deepEqual(collisions(lines), []);
  assert.match(lines.map((l) => l.text).join(' '), /Beta explains/);
});

test('the lines of a paragraph go around a formula that stays as printed', async () => {
  const formula = { text: 'E = m c2 + k', x: 225, y: 153 };
  const bytes = await sourcePdf([...column(50, 100, 3, 'Một'), formula]);
  const math = { id: 'm', type: 'math', source: '', isMathImage: true, pdfLayout: layout(215, 140, 95, 20) };
  const out = await generateInPlaceTranslatedPdf(bytes, docOf([para('a', 'Một đoạn văn thứ nhất', ALPHA, [50, 100, 260, 130]), math]));
  const lines = await linesOf(out.bytes);
  const own = lines.filter((l) => !l.text.includes('m c2'));
  assert.ok(own.length > 3);
  const over = own.filter((l) => l.x1 > 217 && l.x0 < 308 && l.y > 142 && l.y - l.size * 0.7 < 158);
  assert.deepEqual(over.map((l) => l.text), []);
  assert.equal(lines.length - own.length, 1, 'the formula itself is still there');
});

test('a slanted watermark across the page does not narrow or shrink the translation', async () => {
  const doc = () => docOf([para('a', 'Một đoạn văn thứ nhất', ALPHA, [320, 100, 225, 120])]);
  const mark = async (pdf, page) => page.drawText('ACCEPTED MANUSCRIPT', { x: 60, y: PAGE_H - 200, size: 50, font: await pdf.embedFont(StandardFonts.HelveticaBold), rotate: degrees(30), color: rgb(0.8, 0.8, 0.8) });
  const set = async (bytes) => (await linesOf((await generateInPlaceTranslatedPdf(bytes, doc())).bytes)).filter((l) => /Alpha|method|study|sample/.test(l.text)).map((l) => `${l.size} ${Math.round(l.y)}`);
  assert.deepEqual(await set(await sourcePdf(column(320, 100, 8, 'Một'), mark)), await set(await sourcePdf(column(320, 100, 8, 'Một'))));
});

test('a scanned page with a text layer: the printed words in the picture are painted over under the translation', async () => {
  const mupdf = (await import('mupdf')).default;
  // the "scan": black bars where the words of two paragraphs are printed
  const scan = await PDFDocument.create();
  const sheet = scan.addPage([PAGE_W, PAGE_H]);
  const bar = (y) => sheet.drawRectangle({ x: 50, y: PAGE_H - y - 8, width: 240, height: 8, color: rgb(0, 0, 0) });
  for (let k = 0; k < 8; k++) bar(104 + k * 14);
  bar(600);
  const png = mupdf.Document.openDocument(Buffer.from(await scan.save()), 'application/pdf').loadPage(0).toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false).asPNG();
  const hidden = column(50, 100, 8, 'Một').map((l) => ({ ...l, hidden: true }));
  const bytes = await sourcePdf(hidden, async (pdf, page) => page.drawImage(await pdf.embedPng(png), { x: 0, y: 0, width: PAGE_W, height: PAGE_H }));
  const out = await generateInPlaceTranslatedPdf(bytes, docOf([para('a', 'Một đoạn văn thứ nhất', 'Short translation.', [50, 100, 250, 116])]));

  const k = 2;
  const pm = mupdf.Document.openDocument(Buffer.from(out.bytes), 'application/pdf').loadPage(0).toPixmap(mupdf.Matrix.scale(k, k), mupdf.ColorSpace.DeviceGray, false);
  const px = pm.getPixels(), W = pm.getWidth();
  const dark = (x0, y0, x1, y1) => { let n = 0; for (let y = y0 * k; y < y1 * k; y++) for (let x = x0 * k; x < x1 * k; x++) if (px[y * W + x] < 110) n++; return n; };
  assert.equal(dark(50, 146, 290, 212), 0, 'the printed lines under the box are gone');
  assert.ok(dark(50, 600, 290, 608) > 3000, 'the rest of the scan is untouched');
  assert.match((await linesOf(out.bytes)).map((l) => l.text).join(' '), /Short translation/);
});
