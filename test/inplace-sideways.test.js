'use strict';
// In-place PDF export on a page whose text is printed sideways (a landscape table set on a portrait page).
// The extractor reads such a page from the side (sourceMeta.pagesMeta[].viewRotation) and gives block boxes in that turned frame:
// the exporter must remove the source text and put the translation on the same spot of the raw page, turned the same way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb, degrees } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { ROOT, readPdf } = require('./helpers.js');
const { generateInPlaceTranslatedPdf } = require('../lib/pdf-inplace.js');

const RAW_W = 595; // raw page, portrait
const RAW_H = 842;
const VIS_W = RAW_H; // the page as read from the side: landscape
const VIS_H = RAW_W;
const SOURCE = 'Phuong phap nghien cuu duoc trinh bay trong phan nay nham mo ta';
const TRANSLATION = 'The research method presented in this section aims to describe the procedure that was followed in the study.';

/**
 * A portrait page whose lines run sideways, the block sitting at (10%, 20%) of the landscape view.
 * viewRotation 90: lines run bottom-to-top (turn the page 90 degrees clockwise to read them); 270: they run top-to-bottom.
 */
async function makeSidewaysPdf(viewRotation) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fs.readFileSync(path.join(ROOT, 'lib/fonts/Tinos-Regular.ttf')), { subset: false });
  const page = pdf.addPage([RAW_W, RAW_H]);
  const xv = (10 / 100) * VIS_W;
  const yvTop = (20 / 100) * VIS_H;
  const lines = 8;
  for (let k = 0; k < lines; k++) {
    const baselineV = VIS_H - (yvTop + 12 + k * 14); // landscape view, origin bottom-left
    if (viewRotation === 90) page.drawText(`${SOURCE} ${k}`, { x: RAW_W - baselineV, y: xv, size: 11, font, color: rgb(0, 0, 0), rotate: degrees(90) });
    else page.drawText(`${SOURCE} ${k}`, { x: baselineV, y: RAW_H - xv, size: 11, font, color: rgb(0, 0, 0), rotate: degrees(-90) });
  }
  const layout = { page: 1, xPct: 10, yPct: 20, wPct: 52, hPct: ((lines * 14) / VIS_H) * 100, fsPct: (11 / VIS_H) * 100, linePct: (14 / VIS_H) * 100 };
  return { bytes: Buffer.from(await pdf.save()), layout };
}

/** Dark pixels inside the block box of the landscape view, drawn with the given quarter turn (MuPDF turns clockwise for positive angles). */
async function inkInView(bytes, layout, turn) {
  const mupdf = (await import('mupdf')).default;
  const doc = mupdf.Document.openDocument(Buffer.from(bytes), 'application/pdf');
  const k = 1.5;
  const pm = doc.loadPage(0).toPixmap(mupdf.Matrix.concat(mupdf.Matrix.scale(k, k), mupdf.Matrix.rotate(turn)), mupdf.ColorSpace.DeviceGray, false);
  const px = pm.getPixels();
  const W = pm.getWidth();
  const H = pm.getHeight();
  const x0 = Math.floor((layout.xPct / 100) * W);
  const x1 = Math.ceil(((layout.xPct + layout.wPct) / 100) * W);
  const y0 = Math.floor((layout.yPct / 100) * H);
  const y1 = Math.ceil(((layout.yPct + layout.hPct) / 100) * H);
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (px[y * W + x] < 110) n++;
  return { n, landscape: W > H };
}

const docOf = (layout, viewRotation) => ({
  title: 'T',
  sourceLang: 'vi',
  targetLang: 'en',
  sourceMeta: { pagesMeta: [{ pageNum: 1, viewRotation }] },
  blocks: [{ id: 'b0', type: 'paragraph', source: SOURCE, translated: TRANSLATION, pdfLayout: layout }]
});

for (const viewRotation of [90, 270]) {
  test(`sideways page (view turned ${viewRotation} degrees): the source is removed and the translation lands on the same spot`, async () => {
    const { bytes, layout } = await makeSidewaysPdf(viewRotation);
    // the quarter turn of the render that shows the source text in the landscape box is the view the extractor used
    const before = await inkInView(bytes, layout, viewRotation);
    assert.equal(before.landscape, true);
    assert.ok(before.n > 800, `the source text should be visible in the landscape box (ink ${before.n})`);

    const out = await generateInPlaceTranslatedPdf(bytes, docOf(layout, viewRotation));
    assert.equal(out.blocksPlaced, 1);
    const after = await inkInView(out.bytes, layout, viewRotation);
    // the translation is much shorter than the source (about a fifth of its letters): it must still show up inside the box
    assert.ok(after.n > 600 && after.n < before.n, `the translation should sit inside the box in the landscape view (ink ${after.n}, source ${before.n})`);
    const [pg] = await readPdf(out.bytes);
    const text = pg.text.replace(/\s+/g, ' ');
    assert.match(text, /research method presented/, 'the translation is in the text layer');
    assert.doesNotMatch(text, /Phuong phap nghien/, 'the sideways source text must be redacted');
  });
}

test('sideways page: without the view rotation the source is not even found (the test can tell the two apart)', async () => {
  const { bytes, layout } = await makeSidewaysPdf(90);
  const out = await generateInPlaceTranslatedPdf(bytes, docOf(layout, 0));
  const [pg] = await readPdf(out.bytes);
  assert.match(pg.text.replace(/\s+/g, ' '), /Phuong phap nghien/, 'with the wrong view the redaction misses the sideways text');
});
