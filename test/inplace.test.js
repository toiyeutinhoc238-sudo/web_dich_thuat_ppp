'use strict';
// In-place PDF export on a synthetic PDF (no sample files needed): translation placement, redaction, typography, scripts, error paths.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const { ROOT, readPdf } = require('./helpers.js');
const { generateInPlaceTranslatedPdf } = require('../lib/pdf-inplace.js');

const PAGE_W = 595, PAGE_H = 842;
const SOURCE_LINE = 'Phương pháp nghiên cứu được trình bày trong phần này nhằm';

/** One page, source text drawn in two columns: returns the PDF bytes and the layout of its blocks (percentages of the page). */
async function makePdf(nBlocks = 6) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fs.readFileSync(path.join(ROOT, 'lib/fonts/Tinos-Regular.ttf')), { subset: false });
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const layouts = [];
  for (let i = 0; i < nBlocks; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 50 + col * 270, yTop = 80 + row * 200, w = 245, lines = 8;
    for (let k = 0; k < lines; k++) page.drawText(`${SOURCE_LINE} ${i}.${k}`.slice(0, 55), { x, y: PAGE_H - yTop - 12 - k * 14, size: 11, font, color: rgb(0, 0, 0) });
    layouts.push({ page: 1, xPct: (x / PAGE_W) * 100, yPct: (yTop / PAGE_H) * 100, wPct: (w / PAGE_W) * 100, hPct: ((lines * 14) / PAGE_H) * 100, fsPct: (11 / PAGE_H) * 100, linePct: (14 / PAGE_H) * 100 });
  }
  return { bytes: Buffer.from(await pdf.save()), layouts };
}

/** Dark pixels inside each block box of page 1, rendered at 1.5x. */
async function inkPerBox(bytes, layouts, pageIndex = 0) {
  const mupdf = (await import('mupdf')).default;
  const doc = mupdf.Document.openDocument(Buffer.from(bytes), 'application/pdf');
  const k = 1.5;
  const pm = doc.loadPage(pageIndex).toPixmap(mupdf.Matrix.scale(k, k), mupdf.ColorSpace.DeviceGray, false);
  const px = pm.getPixels();
  const W = pm.getWidth();
  return layouts.map((l) => {
    const x0 = Math.floor((l.xPct / 100) * PAGE_W * k), x1 = Math.ceil(((l.xPct + l.wPct) / 100) * PAGE_W * k);
    const y0 = Math.floor((l.yPct / 100) * PAGE_H * k), y1 = Math.ceil(((l.yPct + l.hPct) / 100) * PAGE_H * k);
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (px[y * W + x] < 110) n++;
    return n;
  });
}

const docOf = (layouts, texts, targetLang = 'en') => ({
  title: 'T',
  sourceLang: 'vi',
  targetLang,
  blocks: layouts.map((pdfLayout, i) => ({ id: `b${i}`, type: 'paragraph', source: SOURCE_LINE, translated: texts[i % texts.length], pdfLayout }))
});

test('places translated blocks, removes the source text, keeps one text layer', async () => {
  const { bytes, layouts } = await makePdf(6);
  const out = await generateInPlaceTranslatedPdf(bytes, docOf(layouts, ['The research method presented in this section aims to describe the procedure.']));
  assert.equal(out.blocksPlaced, 6);
  assert.equal(out.usedMuPdf, true);
  const [pg] = await readPdf(out.bytes);
  assert.match(pg.text, /research method presented/);
  assert.doesNotMatch(pg.text, /Phương pháp nghiên cứu/, 'source text must be redacted');
  assert.equal(out.pageCount, 1);
});

test('bilingual export doubles the page width (original | translation)', async () => {
  const { bytes, layouts } = await makePdf(2);
  const out = await generateInPlaceTranslatedPdf(bytes, docOf(layouts, ['Hello world translated text here.']), { bilingual: true });
  const pdf = await PDFDocument.load(out.bytes);
  const { width } = pdf.getPage(0).getSize();
  assert.ok(width > PAGE_W * 1.9, `spread width ${width}`);
  const [pg] = await readPdf(out.bytes);
  assert.match(pg.text, /Phương pháp/);
  assert.match(pg.text, /Hello world/);
});

test('hyphenates long words at syllables (max two hyphenated lines in a row)', async () => {
  const { bytes, layouts } = await makePdf(2);
  const long = 'Internationalization characteristics unconditionally revolutionize organizational responsibilities. '.repeat(5);
  const out = await generateInPlaceTranslatedPdf(bytes, docOf(layouts, [long]));
  const [pg] = await readPdf(out.bytes);
  const ends = pg.lines.map((l) => l.text.trim()).filter(Boolean);
  const hyph = ends.filter((t) => /[a-z]-$/.test(t));
  assert.ok(hyph.length >= 1, 'expected at least one hyphenated line end');
  let run = 0;
  for (const t of ends) { run = /[a-z]-$/.test(t) ? run + 1 : 0; assert.ok(run <= 2, 'more than two hyphenated lines in a row'); }
  const off = await generateInPlaceTranslatedPdf(bytes, docOf(layouts, [long]), { hyphenate: false });
  assert.ok(!(await readPdf(off.bytes))[0].lines.some((l) => /[a-z]-$/.test(l.text.trim())), 'hyphenate:false disables it');
});

test('names are never hyphenated and styled citations keep no stray spaces', async () => {
  const { bytes, layouts } = await makePdf(2);
  const text = 'Observation shows that (*Wrisberg*, 2004) and (*Gallahue et al.*, 2012) agree. '.repeat(6);
  const out = await generateInPlaceTranslatedPdf(bytes, docOf(layouts, [text]));
  const [pg] = await readPdf(out.bytes);
  const flat = pg.lines.map((l) => l.text.trim()).join('\n');
  assert.doesNotMatch(flat, /\(\s+[A-Z]/, '"( Name" – space after an opening bracket');
  assert.doesNotMatch(flat, /[A-Za-z]\s+,\s*\d{4}/, '"Name , 2004" – space before the comma');
  assert.doesNotMatch(flat, /[A-Z][a-z]+-\n/, 'a capitalised name was split with a hyphen');
});

test('body text sizes are unified across paragraphs of one kind', async () => {
  const { bytes, layouts } = await makePdf(6);
  const texts = [
    'Short paragraph. '.repeat(3),
    'A considerably longer translated paragraph that needs more lines than the original box offers, '.repeat(7),
    'Medium length paragraph with some words repeated for a while. '.repeat(5),
    'Another one that is quite long and keeps going and going until the box is certainly full. '.repeat(6),
    'Tiny.',
    'The last paragraph is also of a medium size, neither short nor long, just in the middle. '.repeat(4)
  ];
  const out = await generateInPlaceTranslatedPdf(bytes, docOf(layouts, texts));
  const [pg] = await readPdf(out.bytes);
  const sizes = pg.lines.filter((l) => l.text.trim().length > 20).map((l) => Math.round(l.size * 2) / 2);
  const distinct = [...new Set(sizes)];
  assert.ok(distinct.length <= 3, `too many different body sizes: ${distinct.join(', ')}`);
});

const SCRIPT_TEXT = {
  ar: 'يعرض هذا القسم طريقة البحث المستخدمة لتحسين التنسيق الحركي لدى أطفال ما قبل المدرسة (Haywood, 2019).',
  zh: '本节介绍用于提高学龄前儿童动作协调能力的研究方法，并说明实验设计与评价指标（Haywood, 2019）。',
  ja: 'この節では、就学前児童の運動協調性を高めるために用いた研究方法と評価指標を説明する。',
  ko: '이 절에서는 취학 전 아동의 운동 협응 능력을 향상시키기 위한 연구 방법과 평가 지표를 설명한다.',
  hi: 'इस खंड में पूर्वस्कूली बच्चों की गतिशील समन्वय क्षमता बढ़ाने के लिए प्रयुक्त अनुसंधान पद्धति का वर्णन किया गया है।',
  th: 'ส่วนนี้อธิบายวิธีการวิจัยที่ใช้เพื่อพัฒนาความสามารถในการประสานงานของการเคลื่อนไหวในเด็กอนุบาล',
  ru: 'В этом разделе описывается методика исследования, направленная на развитие координации движений у дошкольников.',
  de: 'Dieser Abschnitt beschreibt die Forschungsmethode zur Förderung der motorischen Koordinationsfähigkeit.',
  fr: 'Cette section décrit la méthode de recherche utilisée pour développer la coordination motrice des enfants.',
  vi: 'Phần này trình bày phương pháp nghiên cứu nhằm phát triển khả năng phối hợp vận động của trẻ mầm non.'
};
for (const [lang, text] of Object.entries(SCRIPT_TEXT)) {
  test(`script ${lang}: glyphs are drawn (no empty boxes), every block placed`, async () => {
    const { bytes, layouts } = await makePdf(4);
    const out = await generateInPlaceTranslatedPdf(bytes, docOf(layouts, [text.repeat(2)], lang));
    assert.equal(out.blocksPlaced, 4);
    const [pg] = await readPdf(out.bytes);
    // every block box must contain ink: shaped scripts (ar/hi/th) are drawn glyph by glyph and have no text layer, so check pixels
    const ink = await inkPerBox(out.bytes, layouts);
    ink.forEach((n, i) => assert.ok(n > 150, `${lang}: block ${i} is (almost) empty: ${n} dark pixels`));
    if (!['ar', 'hi', 'th'].includes(lang)) assert.ok(!/\uFFFD/.test(pg.text), 'replacement character in the output');
    if (['zh', 'ja', 'ko', 'vi', 'ru', 'de', 'fr'].includes(lang)) {
      // extractable text layers: the first words must be found again
      assert.ok(pg.text.replace(/\s+/g, '').includes(text.slice(0, 6).replace(/\s+/g, '')), `${lang}: translated text not extractable`);
    }
  });
}

test('error paths give clear, user-facing messages', async () => {
  const { bytes, layouts } = await makePdf(2);
  const good = docOf(layouts, ['Hello there my friend.']);
  const cases = [
    ['no blocks', bytes, {}, /tọa độ trang|bản dịch/],
    ['no layout', bytes, { blocks: [{ id: 'a', type: 'paragraph', source: 'Hi', translated: 'Chào' }] }, /tọa độ trang|bản dịch/],
    ['empty translation', bytes, docOf(layouts, ['']), /tọa độ trang|bản dịch/],
    ['null blocks', bytes, { blocks: [null, { id: 'x' }] }, /tọa độ trang|bản dịch/],
    ['garbage bytes', Buffer.from('x'.repeat(500)), good, /hỏng|không phải PDF/],
    ['truncated pdf', bytes.subarray(0, bytes.length >> 1), good, /hỏng|cắt dở|Không đọc được/],
    ['tiny input', Buffer.from('%PDF'), good, /Không tìm thấy dữ liệu/]
  ];
  for (const [name, b, d, msg] of cases) {
    await assert.rejects(() => generateInPlaceTranslatedPdf(b, d), (e) => { assert.match(e.message, msg, name); return true; }, name);
  }
  const bad422 = await generateInPlaceTranslatedPdf(bytes, good).then(() => null, (e) => e);
  assert.equal(bad422, null);
  await assert.rejects(() => generateInPlaceTranslatedPdf(bytes, {}), (e) => e.statusCode === 422);
});

test('odd coordinates do not crash: page beyond the document, negative or NaN percentages', async () => {
  const { bytes } = await makePdf(1);
  const mk = (pdfLayout) => ({ targetLang: 'vi', blocks: [{ id: 'a', type: 'paragraph', source: 'Hi there', translated: 'Chào bạn', pdfLayout }] });
  for (const l of [{ page: 999, xPct: 10, yPct: 10, wPct: 50, hPct: 5 }, { page: 1, xPct: -5, yPct: 'a', wPct: 0, hPct: -1 }]) {
    const out = await generateInPlaceTranslatedPdf(bytes, mk(l));
    assert.ok(out.bytes.length > 1000);
  }
});

test('bilingual export survives a blank page (no /Contents)', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 300]); // blank, never drawn on
  const bytes = Buffer.from(await pdf.save());
  const doc = { title: 'T', sourceLang: 'vi', targetLang: 'en', blocks: [{ id: 'a', type: 'paragraph', source: 'x', translated: 'y', pdfLayout: { page: 1, xPct: 10, yPct: 10, wPct: 50, hPct: 10 } }] };
  const out = await generateInPlaceTranslatedPdf(bytes, doc, { bilingual: true });
  assert.equal(out.pageCount, 1);
});

// Found with the pdfbin corpus (CC0): encrypted-but-openable PDFs and a damaged header used to fail with raw library errors.
async function encrypted(bytes, opts) {
  const mupdf = (await import('mupdf')).default;
  const doc = mupdf.Document.openDocument(Buffer.from(bytes), 'application/pdf').asPDF();
  return Buffer.from(doc.saveToBuffer(opts).asUint8Array());
}

test('owner-password (openable) encrypted PDFs export, normal and bilingual', async () => {
  const { bytes, layouts } = await makePdf(2);
  for (const opts of ['encrypt=aes-128,owner-password=own,user-password=', 'encrypt=rc4-40,owner-password=own,user-password=']) {
    const enc = await encrypted(bytes, opts);
    for (const bilingual of [false, true]) {
      const out = await generateInPlaceTranslatedPdf(enc, docOf(layouts, ['Encrypted but openable file translated.']), { bilingual });
      assert.equal(out.blocksPlaced, 2, opts);
      const pages = await readPdf(out.bytes);
      assert.match(pages[0].text, /Encrypted but openable/);
    }
  }
});

test('a PDF that needs a password to open is refused with a clear Vietnamese message', async () => {
  const { bytes, layouts } = await makePdf(1);
  const enc = await encrypted(bytes, 'encrypt=aes-256,owner-password=own,user-password=secret');
  await assert.rejects(generateInPlaceTranslatedPdf(enc, docOf(layouts, ['x y z text'])), (e) => e.statusCode === 422 && /mật khẩu/.test(e.message));
});

test('a damaged header is repaired through MuPDF instead of refused', async () => {
  const plain = await PDFDocument.create();
  plain.addPage([PAGE_W, PAGE_H]).drawText('Source line for the header test', { x: 50, y: 700, size: 11 });
  const layouts = [{ page: 1, xPct: 5, yPct: 10, wPct: 60, hPct: 4, fsPct: 1.3, linePct: 1.6 }];
  const broken = Buffer.from(await plain.save({ useObjectStreams: false }));
  broken.write('%XXX-', 0, 'latin1'); // header no longer says %PDF-
  const out = await generateInPlaceTranslatedPdf(broken, docOf(layouts, ['Header repaired and translated.']));
  assert.equal(out.blocksPlaced, 1);
});

test('an answer many times longer than its block is not drawn over the page: the original stays', async () => {
  const { bytes, layouts } = await makePdf(2);
  const doc = docOf(layouts, ['The research method presented in this section aims to describe the procedure.']);
  // a box the size of one short word
  doc.blocks[1] = { ...doc.blocks[1], source: 'tôi”]', translated: 'Describes a verb phrase and much more text besides. '.repeat(40), pdfLayout: { ...layouts[1], wPct: 4, hPct: 1.6 } };
  const out = await generateInPlaceTranslatedPdf(bytes, doc);
  assert.equal(out.blocksPlaced, 1);
  const [pg] = await readPdf(out.bytes);
  assert.doesNotMatch(pg.text, /much more text/);
  assert.match(pg.text, /research method presented/);
  assert.match(pg.text, /Phương pháp nghiên cứu/, 'the second block keeps its own glyphs');
});

test('an equation whose glyph boxes reach into the paragraph above is not erased with it; maths symbols are not empty boxes', async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fs.readFileSync(path.join(ROOT, 'lib/fonts/Tinos-Regular.ttf')), { subset: false });
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const draw = (text, x, yTop, size) => page.drawText(text, { x, y: PAGE_H - yTop, size, font, color: rgb(0, 0, 0) });
  for (let k = 0; k < 5; k++) draw(`${SOURCE_LINE} ${k}`, 50, 112 + k * 13, 11);
  draw('M = F + G', 200, 206, 48); // tall glyph boxes, as in Cambria Math: they overlap the paragraph above
  const layout = (x, y, w, h) => ({ page: 1, xPct: (x / PAGE_W) * 100, yPct: (y / PAGE_H) * 100, wPct: (w / PAGE_W) * 100, hPct: (h / PAGE_H) * 100, fsPct: (11 / PAGE_H) * 100, linePct: (13 / PAGE_H) * 100 });
  const doc = {
    title: 'T',
    sourceLang: 'vi',
    targetLang: 'en',
    blocks: [
      { id: 'p', type: 'paragraph', source: SOURCE_LINE, translated: 'Let x \u2208 R be the input of the method.', pdfLayout: layout(50, 101, 420, 70) },
      { id: 'e', type: 'figure', source: '', isMathImage: true, pdfLayout: layout(196, 171, 260, 46) }
    ]
  };
  const out = await generateInPlaceTranslatedPdf(Buffer.from(await pdf.save()), doc);
  const [eqInk] = await inkPerBox(out.bytes, [doc.blocks[1].pdfLayout]);
  assert.ok(eqInk > 1500, `the equation must still be printed (dark pixels: ${eqInk})`);
  // an empty box still reads as ∈ in the text layer: check which font really drew it
  const mupdf = (await import('mupdf')).default;
  const fonts = [];
  mupdf.Document.openDocument(Buffer.from(out.bytes), 'application/pdf').loadPage(0).toStructuredText().walk({ onChar: (c, o, font) => c === '\u2208' && fonts.push(font.getName()) });
  assert.ok(fonts.length === 1 && /Math/.test(fonts[0]), `∈ drawn with ${fonts.join()}`);
});

test('a page read by OCR: the scan stays, its translation follows on clean paper', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([PAGE_W, PAGE_H]).drawRectangle({ x: 60, y: 60, width: 475, height: 120, color: rgb(0, 0, 0) });
  const bytes = Buffer.from(await pdf.save());
  const { buildBlocksFromPageOcr } = await import('../public/js/pdf-hard-shield.js');
  const blocks = buildBlocksFromPageOcr([{ type: 'paragraph', text: 'Words read from the scanned page.' }], 1, 't').map((b) => ({ ...b, translated: 'Chu dich cua trang anh quet.' }));
  const doc = { title: 'T', sourceLang: 'en', targetLang: 'vi', blocks };
  const out = await generateInPlaceTranslatedPdf(bytes, doc);
  assert.equal(out.pageCount, 2);
  const [scan, translation] = await readPdf(out.bytes);
  assert.doesNotMatch(scan.text, /Chu dich/);
  assert.match(translation.text, /Chu dich cua trang anh quet/);
  // the black block of the scan is on the first page only
  assert.ok((await inkPerBox(out.bytes, [{ xPct: 10, yPct: 79, wPct: 80, hPct: 12 }], 1))[0] < 50, 'the translation is on clean paper');
  const inked = await inkPerBox(out.bytes, [{ xPct: 10, yPct: 79, wPct: 80, hPct: 12 }]);
  assert.ok(inked[0] > 1000, 'the scan must be kept');
  const bilingual = await generateInPlaceTranslatedPdf(bytes, doc, { bilingual: true });
  assert.equal((await readPdf(bilingual.bytes)).length, 1);
});
