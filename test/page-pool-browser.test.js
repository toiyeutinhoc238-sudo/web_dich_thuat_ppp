'use strict';
// A PDF read with its pages drawn ahead in copies of the document gives exactly what it gives read by one pdf.js worker.
// The paper is built with pdf-lib. Needs puppeteer-core and Chrome (CHROME_PATH); skipped when one of them is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { ROOT, crc32 } = require('./helpers.js');

let puppeteerOk = true;
try { require.resolve('puppeteer-core'); } catch { puppeteerOk = false; }
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const skipAll = !puppeteerOk ? 'puppeteer-core is not installed' : !fs.existsSync(chrome) ? 'Chrome not found (set CHROME_PATH)' : false;

/** A grey picture with dark stripes, different for every seed. */
function picture(seed, w = 160, h = 110) {
  const raw = Buffer.alloc((w + 1) * h, 235);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0; // PNG filter byte of the row
    if ((y + seed) % 9 < 4) raw.fill(30 + (seed % 5) * 20, y * (w + 1) + 1 + (seed % 30), y * (w + 1) + w - 10);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8; // bits
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Fourteen pages: text, a picture with a caption on every other page, a ruled table, a running head, references at the end. */
async function buildPaper() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const W = 595;
  const H = 842;
  const words = 'alpha beta gamma delta epsilon theta kappa lambda sigma omega method sample result model signal layer'.split(' ');
  for (let p = 0; p < 14; p++) {
    const page = pdf.addPage([W, H]);
    const put = (text, x, yTop, size = 10, f = font) => page.drawText(text, { x, y: H - yTop - size * 0.8, size, font: f });
    put(`Journal of Tests, Vol. 3, 2024`, 72, 20, 8);
    put(String(p + 1), 520, 20, 8);
    if (p === 0) put('READING THE PAGES OF A LONG PAPER AHEAD OF TIME', 72, 60, 15, bold);
    put(`${p + 1}. Section number ${p + 1}`, 72, 100, 11, bold);
    for (let i = 0; i < 18; i++) put(Array.from({ length: 13 }, (_, k) => words[(p * 5 + i * 7 + k * 3) % words.length]).join(' '), 72, 122 + i * 12);
    if (p % 2) {
      page.drawImage(await pdf.embedPng(picture(p)), { x: 150, y: H - 560, width: 290, height: 190 });
      put(`Figure ${p}. A striped picture of page ${p + 1}.`, 150, 576, 9);
    } else {
      for (let r = 0; r <= 4; r++) page.drawLine({ start: { x: 90, y: H - 390 - r * 22 }, end: { x: 500, y: H - 390 - r * 22 }, thickness: 0.8, color: rgb(0, 0, 0) });
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) put(r ? `${(p + 1) * (r + c)}.${c}` : `Column ${c + 1}`, 100 + c * 105, 396 + r * 22, 9);
    }
    for (let i = 0; i < 16; i++) put(p === 13 ? `[${i + 1}] Author A. A study of ${words[i]}. Journal of Things, 20${10 + i}.` : words.slice(i % 6, (i % 6) + 10).join(' '), 72, 610 + i * 12);
  }
  return Buffer.from(await pdf.save());
}

test('pages drawn ahead in copies of the document read exactly like pages drawn one by one', { skip: skipAll, timeout: 300000 }, async () => {
  const puppeteer = require('puppeteer-core');
  const types = { '.js': 'text/javascript', '.mjs': 'text/javascript' };
  const server = http.createServer((q, r) => {
    const p = decodeURIComponent(q.url.split('?')[0]);
    if (p === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<!doctype html><meta charset="utf-8"><body></body>'); }
    fs.readFile(path.join(ROOT, 'public', p), (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream' }); r.end(d); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox'], protocolTimeout: 280000 });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const seen = await page.evaluate(async (base64) => {
      const eng = await import('/js/pdf-layout-engine.js');
      const lib = await eng.ensurePdfJs();
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const file = new File([bytes], 'ahead.pdf', { type: 'application/pdf' });
      // which copies of the document drew pages: each has its own transport
      const probe = await lib.getDocument({ isEvalSupported: false, data: bytes.slice(0) }).promise;
      const proto = Object.getPrototypeOf(await probe.getPage(1));
      const pump = proto._pumpOperatorList;
      let drewBy = new Set();
      proto._pumpOperatorList = function (args) { drewBy.add(this._transport); return pump.call(this, args); };
      await probe.destroy();
      const flat = (o) => JSON.stringify(o, (k, v) => (v instanceof Set || v instanceof Map ? [...v] : v)).replace(/pdf-[a-z0-9]{7}-/g, 'pdf-X-');
      const layoutProvider = () => new Promise((resolve) => setTimeout(() => resolve(null), 120)); // time for the copies to open
      const read = async (options) => {
        drewBy = new Set();
        const doc = await eng.extractPdfWithVisualLayout(file, null, options);
        const documents = drewBy.size;
        drewBy = new Set();
        const saved = JSON.parse(flat({ sourceMeta: doc.sourceMeta, blocks: doc.blocks.map((b) => ({ ...b, imageUrl: null })) }));
        const again = await eng.renderOriginalPdfVisualsFromBuffer(bytes.slice(0).buffer, saved, () => {}, options);
        return { documents, againDocuments: drewBy.size, read: flat([doc.title, doc.sourceMeta, doc.visualPages, doc.blocks]), again: flat([again.visualPages, [...again.assetsMap]]), pages: doc.visualPages.length, figures: doc.blocks.filter((b) => b.type === 'figure').length };
      };
      const alone = await read({ pageWorkers: 0, layoutProvider });
      const ahead = await read({ pageWorkers: 2, slowPageMs: 0, layoutProvider });
      return { pages: alone.pages, figures: alone.figures, documents: [alone.documents, ahead.documents], againDocuments: [alone.againDocuments, ahead.againDocuments], sameRead: alone.read === ahead.read, sameAgain: alone.again === ahead.again };
    }, (await buildPaper()).toString('base64'));
    assert.equal(seen.pages, 14);
    assert.ok(seen.figures >= 7, JSON.stringify(seen));
    assert.equal(seen.documents[0], 1, JSON.stringify(seen));
    assert.ok(seen.documents[1] > 1, `no page was drawn in a copy: ${JSON.stringify(seen)}`);
    assert.ok(seen.sameRead, 'the extraction differs when pages are drawn ahead');
    assert.ok(seen.sameAgain, 'the reopened document differs when pages are drawn ahead');
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
});
