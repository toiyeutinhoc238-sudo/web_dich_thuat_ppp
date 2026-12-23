'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { repairPdf } = require('../lib/pdf-repair.js');
const { readPdf } = require('./helpers.js');

async function plainPdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 300]).drawText('Repairable text line', { x: 20, y: 200, size: 14 });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

test('a PDF whose trailer/xref was cut off is rewritten into a readable one', async () => {
  const good = await plainPdf();
  const cut = good.subarray(0, good.lastIndexOf('xref') - 1); // no xref, no trailer, no %%EOF
  const fixed = await repairPdf(cut);
  assert.ok(fixed && fixed.length > 100);
  const [pg] = await readPdf(fixed);
  assert.match(pg.text, /Repairable text line/);
});

test('garbage, tiny input and password-protected files give null, never a throw', async () => {
  assert.equal(await repairPdf(Buffer.from('not a pdf at all, just some bytes that are long enough to try '.repeat(3))), null);
  assert.equal(await repairPdf(Buffer.alloc(10)), null);
  assert.equal(await repairPdf(null), null);
  const mupdf = (await import('mupdf')).default;
  const doc = mupdf.Document.openDocument(await plainPdf(), 'application/pdf').asPDF();
  const locked = Buffer.from(doc.saveToBuffer('encrypt=aes-256,owner-password=o,user-password=secret').asUint8Array());
  assert.equal(await repairPdf(locked), null);
});
