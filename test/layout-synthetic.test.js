'use strict';
// Layout regression on synthetic papers: text that the page rules used to drop by mistake must stay in the blocks, running furniture must still go.
// The papers are built with pdf-lib, so no sample PDF is needed. Needs puppeteer-core and Chrome (CHROME_PATH); skipped when one of them is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');
const { ROOT } = require('./helpers.js');

let puppeteerOk = true;
try { require.resolve('puppeteer-core'); } catch { puppeteerOk = false; }
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const skipAll = !puppeteerOk ? 'puppeteer-core is not installed' : !fs.existsSync(chrome) ? 'Chrome not found (set CHROME_PATH)' : false;

const WORDS = 'alpha beta gamma delta epsilon theta kappa lambda sigma omega method sample result model signal layer figure table design factor value trend range'.split(' ');
const sentence = (i, n = 15) => {
  const out = [];
  for (let k = 0; k < n; k++) out.push(WORDS[(i * 7 + k * 3 + (k % 4)) % WORDS.length]);
  return `Line ${i} ${out.join(' ')}`;
};

const W = 595;
const H = 842;
async function newPaper() {
  const pdf = await PDFDocument.create();
  const reg = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const put = (page, text, x, yTop, size, font = reg) => page.drawText(text, { x, y: H - yTop - size * 0.8, size, font });
  const center = (page, text, yTop, size, font) => put(page, text, (W - font.widthOfTextAtSize(text, size)) / 2, yTop, size, font);
  return { pdf, reg, bold, put, center };
}

/** A three page paper: a second title, a numbered heading of body size at the top of a page, a reference line in the bottom margin, body lines under the header zone. */
async function buildPaper() {
  const { pdf, bold, put, center, reg } = await newPaper();

  // page 1: a main title only a little bigger than the text, a second (translated) title under it, then text
  const p1 = pdf.addPage([W, H]);
  center(p1, 'A STUDY OF MIRROR LAYOUTS IN TRANSLATED PAPERS', 48, 12.9, bold);
  center(p1, 'SECONDTITLE LINE ABOUT SAFETY NETS FOR PAGE RULES', 80, 12, reg);
  put(p1, 'Alice Example, Bob Sample', 72, 118, 10);
  for (let i = 0; i < 52; i++) put(p1, sentence(i), 72, 160 + i * 12, 10);

  // page 2: running header, a numbered heading of body size at the very top, text down to the bottom margin, last line = a reference entry
  const p2 = pdf.addPage([W, H]);
  put(p2, 'Journal of Tests, Vol. 3, No. 2, 2024  ISSN 1234-5678', 72, 14, 8);
  put(p2, '2', 520, 14, 8);
  put(p2, '4. Results and discussion', 72, 38, 10, bold);
  for (let i = 0; i < 61; i++) put(p2, sentence(100 + i), 72, 56 + i * 12, 10);
  put(p2, 'Journal of Research and Technology, vol. 215, no. 2, pp. 149-157, 2002.', 72, 56 + 61 * 12, 10); // 93.6% of the page height

  // page 3: the page is mostly small print (references), but its first lines are text in the larger size, right under the header zone
  const p3 = pdf.addPage([W, H]);
  put(p3, 'Journal of Tests, Vol. 3, No. 2, 2024  ISSN 1234-5678', 72, 14, 8);
  put(p3, '3', 520, 14, 8);
  for (let i = 0; i < 4; i++) put(p3, `Continued from the previous page ${sentence(200 + i, 11)}`, 72, 38 + i * 11.6, 9.6);
  for (let i = 0; i < 70; i++) put(p3, `[${i + 1}] ${sentence(300 + i, 12)} Journal of Things, 20${10 + (i % 12)}.`, 72, 100 + i * 9.6, 8);
  return Buffer.from(await pdf.save());
}

/** A first page whose title is bold but barely larger than the text, right at the top (many journals): it is the title, not a journal banner. */
async function buildSmallTitlePaper() {
  const { pdf, bold, put, center, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  center(p1, 'SMALLTITLE ONE: A BOLD TITLE THAT IS ONLY A LITTLE', 52, 10.6, bold);
  center(p1, 'LARGER THAN THE TEXT OF THE ARTICLE', 66, 10.6, bold);
  center(p1, 'Alice Example', 100, 10, bold);
  center(p1, 'Example University', 114, 10, reg);
  for (let i = 0; i < 50; i++) put(p1, sentence(400 + i), 72, 160 + i * 12, 10);
  return Buffer.from(await pdf.save());
}

/** Page 1 with personal names above the title and a journal banner above them: the names are content, the banner is furniture. */
async function buildAuthorsAboveTitlePaper() {
  const { pdf, bold, put, center } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  put(p1, 'Journal of Applied Tests  ISSN 1234-5678', 72, 18, 8);
  put(p1, 'Original Research Article', 72, 29, 9);
  put(p1, 'Ivan Petrov, Maria Sidorova, Anna Kuznetsova', 72, 46, 10);
  center(p1, 'AUTHORSFIRST TITLE OF A PAPER THAT HAS ITS AUTHORS ABOVE IT', 84, 17, bold);
  put(p1, 'Example University, Department of Tests', 72, 124, 9);
  for (let i = 0; i < 48; i++) put(p1, sentence(500 + i), 72, 165 + i * 12, 10);
  return Buffer.from(await pdf.save());
}

/** Page 1 that starts with the last lines of the previous article (body text), then the title of this article. */
async function buildPreviousArticleTailPaper() {
  const { pdf, bold, put, center } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  for (let i = 0; i < 4; i++) put(p1, `TAILOFPREVIOUS ${sentence(600 + i, 12)}`, 72, 24 + i * 12, 10);
  center(p1, 'NEWARTICLE TITLE OF THE ARTICLE THAT STARTS HERE', 100, 16, bold);
  put(p1, 'Alice Example', 72, 134, 10);
  for (let i = 0; i < 46; i++) put(p1, sentence(700 + i), 72, 175 + i * 12, 10);
  return Buffer.from(await pdf.save());
}

/** A journal page that starts with the end of the article before it: its reference list, then the next article. */
async function buildArticleAfterReferencesPaper() {
  const { pdf, bold, put, center } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  for (let i = 0; i < 4; i++) put(p1, `TAILOFPREVIOUS ${sentence(480 + i, 12)}`, 72, 64 + i * 12, 10);
  put(p1, 'References', 72, 130, 10, bold);
  for (let i = 0; i < 8; i++) put(p1, `[${i + 1}] ${sentence(500 + i, 10)} Journal of Things, 20${10 + i}.`, 72, 150 + i * 10, 8);
  center(p1, 'NEXTARTICLE A STUDY PRINTED RIGHT UNDER THE LIST', 270, 14, bold);
  for (let i = 0; i < 30; i++) put(p1, `ABSTRACTLINE ${sentence(550 + i, 12)} in 2021.`, 72, 310 + i * 12, 10);
  const p2 = pdf.addPage([W, H]);
  for (let i = 0; i < 50; i++) put(p2, `BODYLINE ${sentence(900 + i, 12)}`, 72, 60 + i * 12, 10);
  return Buffer.from(await pdf.save());
}

/** A reference list that runs over a page: only a running head in small type stands above the first entry there. */
async function buildReferencesOverPagesPaper() {
  const { pdf, bold, put } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  for (let i = 0; i < 20; i++) put(p1, `BODYLINE ${sentence(950 + i, 12)}`, 72, 60 + i * 12, 10);
  put(p1, 'References', 72, 320, 11, bold);
  for (let i = 0; i < 8; i++) put(p1, `[${i + 1}] FIRSTPAGE ${sentence(970 + i, 9)} Journal of Things, 20${10 + i}.`, 72, 340 + i * 12, 10);
  const p2 = pdf.addPage([W, H]);
  put(p2, 'Alice Example and others, a small note above the list', 72, 64, 7);
  for (let i = 0; i < 30; i++) put(p2, `NEXTPAGE ${sentence(1000 + i, 11)}`, 72, 84 + i * 13, 11);
  return Buffer.from(await pdf.save());
}

/** Page 2 whose body column starts directly under the running header, in a script with short lines (CJK / Thai: few characters but a full line in width; wide letters stand in for it). */
async function buildShortLinePaper() {
  const { pdf, put, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  for (let i = 0; i < 50; i++) put(p1, sentence(800 + i), 72, 80 + i * 12, 10);
  const p2 = pdf.addPage([W, H]);
  put(p2, 'Journal of Applied Tests, Vol. 3, No. 2, 2024  ISSN 1234-5678', 72, 14, 9);
  put(p2, '2', 520, 14, 8);
  put(p2, 'MMWWMMWWMMWWMMWWMMWW', 72, 44, 10, reg); // its baseline is at 6.2% of the page height, inside the header zone: the first line of the column
  for (let i = 1; i < 60; i++) put(p2, 'MWMWMWMWMWMWMWMWMWMW', 72, 44 + i * 12, 10, reg);
  return Buffer.from(await pdf.save());
}

/** Two columns of text on cream paper (many old and regional journals): the paper tint must not make the whole page one shaded table. */
async function buildCreamPaper() {
  const { pdf, put } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  p1.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(1, 0.933, 0.753) });
  for (let i = 0; i < 52; i++) {
    put(p1, sentence(900 + i, 7), 52, 90 + i * 13, 10);
    put(p1, sentence(1000 + i, 7), 318, 90 + i * 13, 10);
  }
  return Buffer.from(await pdf.save());
}

/** A page whose text is printed sideways (a landscape table set on a portrait page): the lines run bottom-to-top. */
async function buildSidewaysPaper() {
  const { pdf, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  for (let k = 0; k < 40; k++) p1.drawText(sentence(1100 + k, 22), { x: 64 + k * 13, y: 60, size: 10, font: reg, rotate: degrees(90) });
  return Buffer.from(await pdf.save());
}

/** A first page with two author columns under the title: name, an institution wrapped over two lines, an e-mail. */
async function buildAuthorGridPaper() {
  const { pdf, bold, put, center, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  const under = (text, cx, yTop, font = reg) => put(p1, text, cx - font.widthOfTextAtSize(text, 10) / 2, yTop, 10, font);
  center(p1, 'GRIDTITLE TWO AUTHORS SIDE BY SIDE', 80, 15, bold);
  [['Alice Example', 'Northern Advanced Institute of', 'Science and Technology', 'alice@example.edu', 180],
    ['Bob Sample', 'Harbour City University', 'of Technology', 'bob@example.org', 420]].forEach(([name, a, b, mail, cx]) => {
    under(name, cx, 112, bold);
    under(a, cx, 125);
    under(b, cx, 137);
    under(mail, cx, 149);
  });
  center(p1, 'Abstract', 184, 10, bold);
  for (let i = 0; i < 48; i++) put(p1, sentence(1200 + i), 72, 205 + i * 12, 10);
  return Buffer.from(await pdf.save());
}

/** A lettered list: an item that wraps with a hanging indent, items with a title / description / example on their own lines, a stray 1 pt mark. */
async function buildLetterListPaper() {
  const { pdf, put, center, bold, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  center(p1, 'LETTERLIST PAPER TITLE', 60, 15, bold);
  for (let i = 0; i < 50; i++) put(p1, sentence(1400 + i), 72, 120 + i * 12, 10);
  const p2 = pdf.addPage([W, H]);
  let y = 100;
  const line = (text, x = 90, size = 11) => { put(p2, text, x, y, size, reg); y += 13.5; };
  const full = (start, x = 72) => { // a line that reaches the right margin of the body text
    let t = start;
    while (reg.widthOfTextAtSize(`${t} more`, 11) < W - 72 - x) t += ' more';
    return t;
  };
  for (let i = 0; i < 6; i++) line(full(`BODY${i} text of the paper`), 72);
  line('The phrase labels include the following:', 72);
  line(full('a) Noun Phrase (NP) describes a group of words, for example HANGSTART', 90), 90);
  line('HANGEND of mine"]', 107);
  p2.drawText('_ ~ y', { x: 90, y: H - y + 3, size: 1, font: reg });
  line('b) Verb Phrase (VP)');
  line('It describes a group of words with a verb and the words that complete it');
  line('For example: Birds fly high');
  line('c) ADVP and ADJP');
  line('Equivalent to adjective phrases and adverb phrases.');
  line(full('AFTERLIST We observe that these labels are similar to those of other languages'), 72);
  line('and can be used for Vietnamese as well.', 72);
  for (let i = 0; i < 6; i++) line(full(`MORE${i} body text`), 72);
  // a numbered list whose second item enumerates inside its own text: a "3) …" after a full line is no new item
  line('Our contributions are:', 72);
  line(full('1) We propose a way of estimating saliency ITEMONE', 90), 90);
  line('based on human perception ITEMONEEND.', 107);
  line(full('2) A computation model is proposed ENUMSTART', 90), 90);
  line(`${full('with properties. 1) It is robust and distinct in both camera views', 107)}.`, 107);
  line(full('3) Human saliency itself is a useful descriptor for matching', 107), 107);
  line('and a lower body that differs means another person ENUMEND.', 107);
  line(full('4) saliency matching and patch matching are integrated', 90), 90);
  for (let i = 0; i < 8; i++) line(full(`LAST${i} body text`), 72);
  // a narrow box, far short of the column's edge: its lines wrap there, they are not deliberate breaks
  y += 30;
  line('1. Weighing All', 380);
  line('Child At Once', 394);
  line('(BOXEND)', 394);
  return Buffer.from(await pdf.save());
}

// maths italic letters (what a maths font holds)
const mathItalic = (word) => [...word].map((c) => (c === 'h' ? '\u210E' : /[a-z]/.test(c) ? String.fromCodePoint(0x1d44e + c.charCodeAt(0) - 97) : /[A-Z]/.test(c) ? String.fromCodePoint(0x1d434 + c.charCodeAt(0) - 65) : c)).join('');

/** A page whose paragraph holds written-out maths scripts (F_RGB, as Word sets them) and whose numbered equation sits tight between two text lines. */
async function buildMathPaper() {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(require('@pdf-lib/fontkit'));
  const face = (file) => pdf.embedFont(fs.readFileSync(path.join(ROOT, 'lib/fonts', file)), { subset: false });
  const text = await face('Tinos-Regular.ttf');
  const maths = await face('Arimo-Regular.ttf'); // stands in for a maths font: its letters are read as maths italic below
  const page = pdf.addPage([W, H]);
  const RIGHT = 523;
  const full = (start, i) => {
    let line = sentence(i, 9);
    while (text.widthOfTextAtSize(`${start}${line} ${WORDS[line.length % WORDS.length]}`, 11) < RIGHT - 72 - 3) line += ` ${WORDS[line.length % WORDS.length]}`;
    while (text.widthOfTextAtSize(`${start}${line}.`, 11) < RIGHT - 72) line += '.';
    return start + line;
  };
  let y = 80;
  const put = (str, x, font = text, size = 11, drop = 0) => {
    page.drawText(str, { x, y: H - y - 9 - drop, size, font });
    return x + font.widthOfTextAtSize(str, size);
  };
  const body = (i, start = '') => {
    put(full(start, i), 72);
    y += 13;
  };
  for (let i = 0; i < 18; i++) body(i);
  // "... are F_RGB, F_skeletons of the branches": each script is small, lower and tucked under its base letter
  let x = put('The two feature vectors of the branches are ', 72);
  for (const word of ['RGB', 'skeletons']) {
    x = put('F', x, maths);
    x = put(word, x - 1.2, maths, 7.7, 2.4);
    x = put(', ', x);
  }
  put('as the next formula shows:', x);
  y += 13;
  // capital scripts with no Unicode form: both the letter and its place must survive (D_R is neither "DR" nor "Dᵣ")
  x = put('The diffusivity D', 72);
  x = put('R', x - 0.6, text, 7.7, 2.4);
  x = put(' and the momentum p', x);
  x = put('T', x - 0.6, text, 7.7, 2.4);
  put(' were measured in every run of the experiment.', x);
  y += 13;
  // a numbered equation on one line, the text above and below as close as the other lines
  put('M = F x F', 250, maths);
  put('(2)', RIGHT - text.widthOfTextAtSize('(2)', 11));
  y += 13;
  for (let i = 40; i < 62; i++) body(i);
  const { parseToUnicode, writeToUnicode } = await import('../public/js/math-tounicode.mjs');
  const { PDFName, PDFDict, decodePDFRawStream } = require('pdf-lib');
  const saved = await PDFDocument.load(await pdf.save());
  for (const [, font] of saved.context.enumerateIndirectObjects()) {
    if (!(font instanceof PDFDict) || String(font.get(PDFName.of('Subtype'))) !== '/Type0' || !/Arimo/.test(String(font.get(PDFName.of('BaseFont'))))) continue;
    const ref = font.get(PDFName.of('ToUnicode'));
    const map = parseToUnicode(new TextDecoder('latin1').decode(decodePDFRawStream(saved.context.lookup(ref)).decode()));
    for (const [code, t] of map) if (/^[A-Za-z]$/.test(t)) map.set(code, mathItalic(t));
    saved.context.assign(ref, saved.context.flateStream(writeToUnicode(map)));
  }
  return Buffer.from(await saved.save());
}

/** A centred title whose first line spans the page while the next ones start further in: one title, not a title and a line of authors. */
async function buildSplitTitlePaper() {
  const { pdf, bold, put, center, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  center(p1, 'Determining the orientation, distributions, and concentration of glass', 70, 17, bold);
  center(p1, 'fibers in polymer matrix using X-ray computed tomography and', 90, 17, bold);
  center(p1, 'optical coherence tomography images', 110, 17, bold);
  center(p1, 'M. Aigner, D. Salaberger, T. Koplmayr', 140, 10, reg);
  for (let i = 0; i < 48; i++) put(p1, sentence(500 + i, 17), 51, 180 + i * 12, 10);
  return Buffer.from(await pdf.save());
}

let port = 8900 + Math.floor(Math.random() * 90);
function auditPdf(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-syn-'));
  try {
    const pdfPath = path.join(dir, 'synthetic.pdf');
    const out = path.join(dir, 'report.json');
    fs.writeFileSync(pdfPath, buffer);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/audit-layout.js'), pdfPath, out, String(port++)], { encoding: 'utf8', timeout: 280000, env: { ...process.env, CHROME_PATH: chrome } });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const rep = JSON.parse(fs.readFileSync(out, 'utf8'));
    const page = (n) => rep.pages.find((p) => p.p === n);
    const outside = (n, frag) => page(n).uncovered.some((u) => u.s.includes(frag));
    const missing = (n, frag) => page(n).lost.some((u) => u.s.includes(frag));
    return { outside, kept: (n, frag) => !outside(n, frag) && !missing(n, frag), page, report: rep };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('layout (synthetic paper): wrongly dropped text is kept, running furniture is still dropped', { skip: skipAll, timeout: 300000 }, async () => {
  const { outside, kept } = auditPdf(await buildPaper());
  const problems = [];
  const expect = (ok, msg) => { if (!ok) problems.push(msg); };
  expect(kept(1, 'SECONDTITLE'), 'page 1: the second title under the main title was dropped as masthead');
  expect(kept(2, '4. Results'), 'page 2: a bold numbered heading of body size at the top was dropped as running header');
  expect(kept(2, 'vol. 215'), 'page 2: a reference line with "vol. 215" at the bottom margin was dropped as footer text');
  expect(kept(3, 'Continued from the previous page Line 200'), 'page 3: the first line of the page (larger than the small print below) was dropped as running header');
  expect(kept(3, 'Continued from the previous page Line 201'), 'page 3: the second line of the page was dropped as running header');
  // furniture must still go: the journal header is not body text
  expect(outside(2, 'ISSN 1234-5678'), 'page 2: the running journal header should not become a text block');
  expect(outside(3, 'ISSN 1234-5678'), 'page 3: the running journal header should not become a text block');
  assert.deepEqual(problems, []);
});

test('layout (synthetic paper): a bold title barely larger than the text is a title, not a journal banner', { skip: skipAll, timeout: 300000 }, async () => {
  const { kept } = auditPdf(await buildSmallTitlePaper());
  const problems = [];
  if (!kept(1, 'SMALLTITLE ONE')) problems.push('page 1: the first title line was dropped as masthead (left as a picture of the page top)');
  if (!kept(1, 'LARGER THAN THE TEXT')) problems.push('page 1: the second title line was dropped as masthead');
  assert.deepEqual(problems, []);
});

test('layout (synthetic paper): authors printed above the title are kept, the journal banner above them still goes', { skip: skipAll, timeout: 300000 }, async () => {
  const { outside, kept } = auditPdf(await buildAuthorsAboveTitlePaper());
  const problems = [];
  if (!kept(1, 'Ivan Petrov')) problems.push('page 1: the authors above the title were dropped as journal banner');
  if (!kept(1, 'AUTHORSFIRST')) problems.push('page 1: the title was dropped');
  if (!outside(1, 'ISSN 1234-5678')) problems.push('page 1: the journal banner should not become a text block');
  if (!outside(1, 'Original Research Article')) problems.push('page 1: the "Original Research Article" label should not become a text block');
  assert.deepEqual(problems, []);
});

test('layout (synthetic paper): the tail of the previous article above the title is kept', { skip: skipAll, timeout: 300000 }, async () => {
  const { kept } = auditPdf(await buildPreviousArticleTailPaper());
  const problems = [];
  for (let i = 0; i < 4; i++) if (!kept(1, `TAILOFPREVIOUS Line ${600 + i}`)) problems.push(`page 1: line ${i + 1} of the text above the title was dropped as journal banner`);
  if (!kept(1, 'NEWARTICLE')) problems.push('page 1: the title was dropped');
  assert.deepEqual(problems, []);
});

test('layout (synthetic paper): a first body line of a script with short lines (CJK / Thai) under the header zone is kept', { skip: skipAll, timeout: 300000 }, async () => {
  const { outside, kept } = auditPdf(await buildShortLinePaper());
  const problems = [];
  if (!kept(2, 'MMWWMMWWMMWW')) problems.push('page 2: the first body line (few characters, full width) was dropped as running header');
  if (!outside(2, 'ISSN 1234-5678')) problems.push('page 2: the running journal header should not become a text block');
  assert.deepEqual(problems, []);
});

test('layout (synthetic paper): text on cream paper stays text (the tint of the paper is not a shaded table)', { skip: skipAll, timeout: 300000 }, async () => {
  const { page } = auditPdf(await buildCreamPaper());
  const p1 = page(1);
  assert.ok((p1.byType.figure || 0) < 40, `the body of the page became a picture (${p1.byType.figure} letters swallowed by a figure block)`);
  assert.ok(p1.blkChars > p1.pdfChars * 0.85, `the text should be in text blocks (${p1.blkChars} of ${p1.pdfChars} letters)`);
});

test('layout (synthetic paper): a page whose text is printed sideways is read from the side', { skip: skipAll, timeout: 300000 }, async () => {
  const { page } = auditPdf(await buildSidewaysPaper());
  const p1 = page(1);
  assert.ok(p1.blkChars > p1.pdfChars * 0.8, `the sideways text should be in text blocks (${p1.blkChars} of ${p1.pdfChars} letters)`);
});

test('layout (synthetic paper): two author columns are read one after the other, wrapped institutions joined', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildAuthorGridPaper());
  const head = report.list.slice(1, 7).map((b) => [b.type, b.col, b.source]);
  assert.deepEqual(head, [
    ['authors', 0, 'Alice Example'],
    ['affiliation', 0, 'Northern Advanced Institute of Science and Technology'],
    ['affiliation', 0, 'alice@example.edu'],
    ['authors', 1, 'Bob Sample'],
    ['affiliation', 1, 'Harbour City University of Technology'],
    ['affiliation', 1, 'bob@example.org']
  ]);
});

test('layout (synthetic paper): the lines of a lettered list stay apart, a hanging line stays with its item', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildLetterListPaper());
  const page2 = report.list.filter((b) => b.p === 2).map((b) => b.source);
  const starts = page2.map((s) => s.slice(0, 12));
  const at = starts.findIndex((s) => s.startsWith('a) Noun'));
  assert.ok(at >= 0, starts.join(' | '));
  assert.match(page2[at], /HANGSTART.*HANGEND of mine"\]$/);
  assert.deepEqual(starts.slice(at + 1, at + 7), ['b) Verb Phra', 'It describes', 'For example:', 'c) ADVP and ', 'Equivalent t', 'AFTERLIST We']);
  assert.match(page2[at + 6], /Vietnamese as well\.$/);
  assert.ok(!page2.some((s) => s.includes('_ ~ y')), 'the 1 pt mark should not be read');
  const one = page2.findIndex((s) => s.startsWith('1) We propose'));
  assert.match(page2[one], /ITEMONE.*ITEMONEEND\.$/);
  // the report cuts a block's text at 200 letters: item 2 is whole when the block after it is item 4
  assert.match(page2[one + 1], /^2\) A computation.*ENUMSTART.*3\) Human saliency/);
  assert.match(page2[one + 2], /^4\) saliency/);
  assert.ok(page2.includes('1. Weighing All Child At Once (BOXEND)'), starts.join(' | '));
});

test('layout (synthetic paper): the article printed under another article\'s references is not read as references', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildArticleAfterReferencesPaper());
  const typesOf = (mark) => [...new Set(report.list.filter((b) => b.source.includes(mark)).map((b) => b.type))];
  assert.deepEqual(typesOf('Journal of Things'), ['reference']);
  for (const mark of ['NEXTARTICLE', 'ABSTRACTLINE', 'BODYLINE']) {
    const types = typesOf(mark);
    assert.ok(types.length && !types.includes('reference'), `${mark}: ${types}`);
  }
});

test('layout (synthetic paper): a reference list that goes on over a page stays a reference list', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildReferencesOverPagesPaper());
  const typesOf = (mark) => [...new Set(report.list.filter((b) => b.source.includes(mark)).map((b) => b.type))];
  assert.deepEqual(typesOf('FIRSTPAGE'), ['reference']);
  assert.deepEqual(typesOf('NEXTPAGE'), ['reference']);
});

test('layout (synthetic paper): written-out maths scripts stay with their letters, a tight numbered equation is kept as a picture', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildMathPaper());
  const texts = report.list.filter((b) => b.type !== 'figure').map((b) => b.source);
  const all = report.list.map((b) => b.source).join(' | ');
  assert.ok(texts.some((t) => t.includes(`${mathItalic('F')}_${mathItalic('RGB')}, ${mathItalic('F')}_${mathItalic('skeletons')}`)), all);
  assert.ok(texts.some((t) => t.includes('diffusivity D_{R} and the momentum p_{T}')), all);
  assert.ok(!texts.some((t) => t.includes('(2)')), `the equation number must be part of a picture: ${all}`);
  assert.equal(report.figures.length, 1, JSON.stringify(report.figures));
});

test('layout (synthetic paper): a centred title cut after its first line is joined again', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildSplitTitlePaper());
  const holding = report.list.filter((b) => /Determining the orientation|fibers in polymer|coherence tomography images/.test(b.source));
  assert.deepEqual(holding.map((b) => b.type), ['title'], JSON.stringify(holding, null, 1));
  assert.match(holding[0].source, /glass fibers in polymer matrix using X-ray computed tomography and optical coherence tomography images/);
});
