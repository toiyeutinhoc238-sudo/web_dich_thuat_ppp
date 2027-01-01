'use strict';
// Layout regression on synthetic papers: text that the page rules used to drop by mistake must stay in the blocks, running furniture must still go.
// The papers are built with pdf-lib, so no sample PDF is needed. Needs puppeteer-core and Chrome (CHROME_PATH); skipped when one of them is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const zlib = require('zlib');
const { PDFDocument, StandardFonts, rgb, degrees, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, rectangle, clip, endPath } = require('pdf-lib');
const { ROOT, crc32 } = require('./helpers.js');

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

/** A grey picture with dark lines, standing for a scanned page. */
function stripesPng(w = 150, h = 212) {
  const raw = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0; // PNG filter byte of the row
    if (y % 8 < 3 && y > 20 && y < h - 20) raw.fill(40, y * (w + 1) + 16, y * (w + 1) + w - 15);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8 bit grey
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Width of a line as it is printed: pdf-lib draws the letters without kerning. */
const printed = (font, text, size) => [...text].reduce((w, c) => w + font.widthOfTextAtSize(c, size), 0);

/** A page of text, a bare scan, a scan that only carries a repository's stamp, and a title slide over a background picture. */
async function buildScanPaper() {
  const { pdf, reg, put, center } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  for (let i = 0; i < 40; i++) put(p1, sentence(1200 + i), 72, 90 + i * 14, 10);
  const scan = await pdf.embedPng(stripesPng());
  for (let i = 0; i < 3; i++) pdf.addPage([W, H]).drawImage(scan, { x: 0, y: 0, width: W, height: H });
  put(pdf.getPage(2), 'NII-Electronic Library Service', 420, 824, 9);
  center(pdf.getPage(3), 'A title slide over a background picture', 380, 20, reg);
  return Buffer.from(await pdf.save());
}

/**
 * One justified column in which the word spaces of four lines happen to sit one above the other in several places
 * ("rivers"), and one line has a wide word space at the page centre: none of them is a column gap.
 */
async function buildRiverPaper() {
  const { pdf, reg, put } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  const long = Array.from({ length: 6 }, (_, i) => sentence(1300 + i, 20).toLowerCase()).join(' ');
  // one run of text of exactly the wanted width (the type size absorbs the difference, a few percent at most)
  const fill = (text, x0, x1, yTop) => {
    let t = '';
    for (const ch of text) {
      if (printed(reg, t + ch, 12) > x1 - x0) break;
      t += ch;
    }
    t = t.trim();
    put(p1, t, x0, yTop, (12 * (x1 - x0)) / printed(reg, t, 12));
  };
  // words of a justified line placed one by one, drawn from the right so that pdf.js does not fill the gaps with space items
  const piece = (text, x0, x1, yTop) => {
    let t = '';
    for (const ch of text) {
      if (printed(reg, t + ch, 12) > x1 - x0) break;
      t += ch;
    }
    put(p1, t.trim(), x0, yTop, 12);
  };
  const cuts = [72, 158, 246, 338, 426, 523];
  for (let i = 0; i < 34; i++) {
    const y = 90 + i * 15;
    const rest = long.slice((i * 37) % 200);
    // five pieces a line, the four spaces between them one above the other
    if (i >= 8 && i < 12) for (let k = 4; k >= 0; k--) piece(`${k ? 'after' : 'RIVER'}${i} ${rest.slice(k * 23)}`, cuts[k] + (k ? 7 : 0), cuts[k + 1], y);
    // one wide word space at the page centre
    else if (i === 22) {
      piece(`resumes ${rest}`, 301, 523, y);
      piece(`CENTRE ${rest}`, 72, 291, y);
    } else fill(`ROW${i} ${rest}`, 72, 523, y);
  }
  return Buffer.from(await pdf.save());
}

/** Two tightly set columns (a gap of a little over one letter height): they must still be read one after the other. */
async function buildTightColumnsPaper(byRow = false) {
  const { pdf, reg, put } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  const fit = (text, width) => {
    let t = '';
    for (const ch of text) {
      if (printed(reg, t + ch, 10) > width) break;
      t += ch;
    }
    return { t: t.trim(), size: (10 * width) / printed(reg, t.trim(), 10) };
  };
  const left = (i) => { const l = fit(`LEFT ${sentence(1400 + i, 20).toLowerCase()}`, 236); put(p1, l.t, 54, 90 + i * 13, l.size); };
  const right = (i) => { const r = fit(`RIGHT ${sentence(1500 + i, 20).toLowerCase()}`, 236); put(p1, r.t, 301, 90 + i * 13, r.size); };
  const rows = [...Array(50).keys()];
  if (byRow) rows.forEach((i) => { left(i); right(i); });
  else { rows.forEach(left); rows.forEach(right); }
  return Buffer.from(await pdf.save());
}

/**
 * Nested sub- and superscripts in a sentence, and an unnumbered display equation whose sum sign comes from TeX's extension font
 * (a Latin font renamed to CMEX10 stands in for it).
 */
async function buildFormulaPaper() {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(require('@pdf-lib/fontkit'));
  const bytes = (file) => fs.readFileSync(path.join(ROOT, 'lib/fonts', file));
  const text = await pdf.embedFont(bytes('Tinos-Regular.ttf'), { subset: false });
  const big = await pdf.embedFont(bytes('Arimo-Regular.ttf'), { subset: false, customName: 'CMEX10' });
  const page = pdf.addPage([W, H]);
  const put = (str, x, y, font = text, size = 11) => {
    page.drawText(str, { x, y: H - y - 9, size, font });
    return x + printed(font, str, size);
  };
  const line = (i, y) => {
    let t = sentence(i, 9);
    while (printed(text, `${t} ${WORDS[t.length % WORDS.length]}`, 11) < 449) t += ` ${WORDS[t.length % WORDS.length]}`;
    put(t, 72, y);
  };
  for (let i = 0; i < 18; i++) line(i, 80 + i * 13);
  // "(a_{1+(i-1)p^{n-1}}, ..., b)": the scripts are wider than the biggest word space the line accepts
  // a paragraph of its own, so that the report (which keeps the first 200 letters of a block) shows the sentence
  let x = put('Here every vector (a', 90, 336);
  // TeX sets the digits, operators and italic letters of a script as separate runs
  const italic = await pdf.embedFont(bytes('Tinos-Italic.ttf'), { subset: false });
  const symbol = await pdf.embedFont(bytes('Arimo-Regular.ttf'), { subset: false });
  for (const [s, f] of [['1', text], ['+', symbol], ['(', text], ['i', italic], ['-', symbol], ['1)', text], ['p', italic]]) x = put(s, x, 339, f, 7.7);
  for (const [s, f] of [['n', italic], ['-', symbol], ['1', text]]) x = put(s, x, 336, f, 5.5);
  put(', . . . , b) of the new system is kept in order.', x + 1, 336);
  for (let i = 30; i < 34; i++) line(i, 349 + (i - 30) * 13);
  // the display equation: a big sum with its limit, then the terms
  put('\u2211', 250, 414, big, 17);
  put('i=1', 250, 432, text, 7.7);
  put('x y = 0.', 270, 418);
  for (let i = 40; i < 60; i++) line(i, 454 + (i - 40) * 13);
  return Buffer.from(await pdf.save());
}

/** A page scanned and then read by OCR: an invisible text layer whose words sit at uneven heights and sizes over the scan. */
async function buildOcrLayerPaper() {
  const { pdf, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  p1.drawImage(await pdf.embedPng(stripesPng()), { x: 0, y: 0, width: W, height: H });
  const jitter = [0, -1.4, 1, 0.3, -0.8, 1.3, -0.4];
  let n = 0;
  for (let row = 0; row < 24; row++) {
    let x = 72;
    const words = sentence(1600 + row, 14).toLowerCase().split(' ');
    for (const word of words) {
      const size = 11 + [0, -2.2, 0.6, -0.3, -1.9][n % 5];
      if (x + printed(reg, word, size) > 523) break;
      p1.drawText(word, { x, y: H - 90 - row * 14 - 8 + jitter[n % jitter.length], size, font: reg, opacity: 0 });
      x += printed(reg, word, size) + 3;
      n++;
    }
  }
  return Buffer.from(await pdf.save());
}

/** An older journal page whose title is set in capitals of the text size, under a small running line. */
async function buildCapsTitlePaper() {
  const { pdf, put, center, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  put(p1, 'THE JOURNAL OF EXAMPLES, VOL. 12, NO. 3, 1976', 72, 30, 8);
  center(p1, 'STRUCTURAL STUDIES ON EXAMPLE COMPOUNDS C, D AND E', 100, 10, reg);
  center(p1, 'M. Aigner and D. Salaberger', 120, 10, reg);
  for (let i = 0; i < 50; i++) put(p1, sentence(1700 + i), 72, 160 + i * 12, 10);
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

/** A thesis: the title page is printed three times over (cover, inner cover, approval), then the text starts at the same height. */
async function buildThesisPaper() {
  const { pdf, bold, put, center, reg } = await newPaper();
  for (let p = 0; p < 4; p++) {
    const page = pdf.addPage([W, H]);
    center(page, 'THESISTITLE PLANNING FOR A VILLAGE SUGAR BUSINESS', 80, 14, bold);
    center(page, 'SUBTITLEROW (A Case Study of One Village Enterprise)', 106, 12, bold);
    center(page, `Cover copy number ${p + 1}`, 300, 12, reg);
  }
  for (let p = 0; p < 3; p++) {
    const page = pdf.addPage([W, H]);
    for (let i = 0; i < 55; i++) put(page, sentence(1100 + p * 60 + i), 72, 78 + i * 12, 10);
  }
  return Buffer.from(await pdf.save());
}

/** Numbered equations with dotted numbers ("(2.1)") between short indented sentences, one of which ends by citing a number. */
async function buildDottedNumberPaper() {
  const { pdf, put, reg } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  let y = 70;
  const line = (text, x = 72, size = 11) => { put(p1, text, x, y, size, reg); y += 14; };
  const number = (n) => put(p1, n, 500, y, 11, reg);
  for (let i = 0; i < 8; i++) line(sentence(1600 + i, 14), 72);
  line('LEMMALINE let n be a whole number that is not negative, then', 100);
  line('the sphere equation of this kind is written down as follows', 72);
  y += 6; number('(2.1)'); line('x y + 2 x y + ( a x - n ( n + 1 ) ) y = 0 , y ( a ) = 0 .', 130); y += 6;
  line('SOLUTIONLINE then we have the answers of the equation as below', 100);
  y += 6; line('y ( x ) = j ( a x ) , n = 1 , 2 , j = 1 , 2', 130); y += 6;
  line('where each root is positive and is taken in order from the list', 100);
  y += 6; number('(2.2)'); line('P ( x ) = 1 / 2 S ( -1 ) x ( 2 n - 2 m ) ! / m ! ( n - m ) !', 130); y += 6;
  line('CITELINE here the other kind of solution is taken from equation  (2.1)', 100);
  line('and the second kind of function has the form that is shown here', 72);
  y += 6; number('(2.3)'); line('Q ( x ) = P ( x ) a 1 / ( P ( x ) ( 1 - x ) ) d x , n = 0 , 1', 130); y += 6;
  for (let i = 0; i < 20; i++) line(sentence(1700 + i, 14), 72);
  return Buffer.from(await pdf.save());
}

/** One picture on page 1; on page 2 the same picture four times in a row, which pdf.js joins into one operator when it draws. */
async function buildRepeatedPicturePaper() {
  const { pdf, put } = await newPaper();
  const picture = await pdf.embedPng(stripesPng());
  for (let p = 0; p < 2; p++) {
    const page = pdf.addPage([W, H]);
    for (let i = 0; i < 12; i++) put(page, sentence(1800 + p * 20 + i), 72, 70 + i * 12, 10);
    if (p === 0) {
      page.drawImage(picture, { x: 170, y: H - 500, width: 250, height: 200 });
      continue;
    }
    // written by hand: drawImage() puts several transforms before the picture, and only a single one is joined
    const name = page.node.newXObject('Im', picture.ref);
    for (let k = 0; k < 4; k++) page.pushOperators(pushGraphicsState(), concatTransformationMatrix(100, 0, 0, 90, 90 + k * 104, H - 400), drawObject(name), popGraphicsState());
  }
  return Buffer.from(await pdf.save());
}

test('layout (synthetic paper): pictures are found where they are, also a row of one repeated picture', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildRepeatedPicturePaper());
  const found = JSON.stringify(report.figures);
  const span = (page) => {
    const f = report.figures.filter((x) => x.page === page);
    return f.length ? [Math.min(...f.map((x) => x.x)), Math.max(...f.map((x) => x.x + x.w))] : [999, -999];
  };
  const near = (a, b) => Math.abs(a - b) < 3;
  assert.ok(near(span(1)[0], (170 / W) * 100) && near(span(1)[1], (420 / W) * 100), found);
  assert.ok(near(span(2)[0], (90 / W) * 100) && near(span(2)[1], (502 / W) * 100), found);
});

test('layout (synthetic paper): a figure is drawn again for sharpness without its page being read a second time', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildRepeatedPicturePaper());
  // page 1: one picture, drawn again for a sharp crop. Page 2: its joined pictures still need the second list (drawnListMatches)
  assert.ok(report.figures.some((f) => f.page === 1), JSON.stringify(report.figures));
  assert.equal(report.parses['1'], 1, JSON.stringify(report.parses));
  assert.ok(report.parses['2'] <= 2, JSON.stringify(report.parses));
});

test('layout (synthetic paper): numbered equations do not take the sentences around them into their pictures', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildDottedNumberPaper());
  const texts = report.list.filter((b) => b.type !== 'figure').map((b) => b.source).join(' | ');
  const missing = ['LEMMALINE', 'sphere equation', 'SOLUTIONLINE', 'where each root', 'CITELINE', 'second kind of function'].filter((t) => !texts.includes(t));
  assert.deepEqual(missing, [], JSON.stringify(report.list.map((b) => [b.type, String(b.source).slice(0, 60)])));
});

test('layout (synthetic paper): a title repeated on the cover pages of a thesis is not a running head', { skip: skipAll, timeout: 300000 }, async () => {
  const { kept } = auditPdf(await buildThesisPaper());
  const problems = [];
  for (const p of [2, 3, 4]) {
    if (!kept(p, 'THESISTITLE')) problems.push(`page ${p}: the title was dropped as a running head`);
    if (!kept(p, 'SUBTITLEROW')) problems.push(`page ${p}: the subtitle was dropped as a running head`);
  }
  assert.deepEqual(problems, []);
});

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

test('layout (synthetic paper): word spaces lined up by justification do not cut sentences', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildRiverPaper());
  const prose = report.list.filter((b) => b.type === 'paragraph').map((b) => b.source);
  assert.ok(prose.length >= 1, JSON.stringify(report.list));
  assert.ok(!prose.some((t) => /^after\d|^resumes/.test(t)), `a sentence was cut: ${JSON.stringify(prose.map((t) => t.slice(0, 40)))}`);
});

/** The report cuts long texts off, so how each block starts and whether every line is still there are checked one by one. */
const assertTwoColumns = ({ report, kept }) => {
  const texts = report.list.map((b) => b.source);
  const seen = JSON.stringify(texts.map((t) => t.slice(0, 60)));
  assert.ok(!texts.some((t) => /LEFT/.test(t) && /RIGHT/.test(t)), `the columns were merged: ${seen}`);
  assert.deepEqual(texts.map((t) => t.slice(0, t.indexOf(' ', t.indexOf('line ') + 5))), ['LEFT line 1400', 'RIGHT line 1500'], seen);
  for (let i = 0; i < 50; i++) assert.ok(kept(1, `LEFT line ${1400 + i}`) && kept(1, `RIGHT line ${1500 + i}`), `row ${i} lost a line: ${seen}`);
};

test('layout (synthetic paper): two tightly set columns are still read one after the other', { skip: skipAll, timeout: 300000 }, async () => {
  assertTwoColumns(auditPdf(await buildTightColumnsPaper()));
});

// Known limit: in a file that writes the page row by row, pdf.js widens each left line over so tight a gutter, and the
// engine reads straight across. Kept as a test so the limit stays in view.
test('layout (synthetic paper): tight columns written row by row are read one after the other', { skip: skipAll, todo: 'pdf.js widens the left line over the gutter', timeout: 300000 }, async () => {
  assertTwoColumns(auditPdf(await buildTightColumnsPaper(true)));
});

test('layout (synthetic paper): a scanned page keeps its picture to be read by OCR, a title over a background does not', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildScanPaper());
  assert.deepEqual(report.list.filter((b) => b.scan).map((b) => b.p), [2, 3], JSON.stringify(report.list.map((b) => [b.p, b.type, b.source.slice(0, 30)])));
  assert.equal(report.scannedPages, 2);
  assert.ok(report.list.some((b) => b.p === 4 && /title slide/.test(b.source)));
});

test('layout (synthetic paper): nested scripts do not cut a sentence, an unnumbered sum is kept as a picture', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildFormulaPaper());
  const texts = report.list.filter((b) => b.type !== 'figure').map((b) => b.source);
  const all = report.list.map((b) => `${b.type}: ${b.source.slice(0, 50)}`).join(' | ');
  assert.ok(texts.some((t) => t.includes('Here every vector') && t.includes('of the new system is kept in order')), all);
  assert.equal(report.figures.length, 1, all);
  assert.ok(!texts.some((t) => t.includes('\u2211') || t.includes('x y = 0')), `the equation must be part of the picture: ${all}`);
});

test('layout (synthetic paper): the uneven words of an OCR layer are read as lines of text, not as scripts', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildOcrLayerPaper());
  const texts = report.list.filter((b) => b.type !== 'figure').map((b) => b.source);
  assert.ok(!texts.some((t) => /[_^]\{/.test(t)), JSON.stringify(texts));
  assert.ok(texts.length <= 8, `the page fell apart into ${texts.length} blocks: ${JSON.stringify(texts.map((t) => t.slice(0, 40)))}`);
});

test('layout (synthetic paper): a title in capitals of the text size is not taken for the journal banner', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildCapsTitlePaper());
  assert.ok(report.list.some((b) => b.source.includes('STRUCTURAL STUDIES ON EXAMPLE COMPOUNDS C, D AND E')), JSON.stringify(report.list.map((b) => b.source.slice(0, 40))));
});

/** A first page with the authors' e-mails in a narrow left column beside the abstract, and the article in two columns under them. */
async function buildMarginColumnPaper() {
  const { pdf, reg, bold, put, center } = await newPaper();
  const fill = (start, i, width) => {
    let line = start;
    for (let k = 0; ; k++) {
      const next = `${line} ${WORDS[(i * 5 + k * 3) % WORDS.length]}`;
      if (reg.widthOfTextAtSize(next, 9.5) > width) return line;
      line = next;
    }
  };
  const p1 = pdf.addPage([W, H]);
  center(p1, 'MARGINCOLUMN A PAPER WITH ITS ADDRESSES BESIDE THE ABSTRACT', 48, 13, bold);
  put(p1, 'Alice Example, Bob Sample, Carol Person', 40, 80, 10, bold);
  for (let i = 0; i < 14; i++) put(p1, i % 2 ? 'Example University' : `${i / 2 + 1} Email: person${i}@uni.org`, 40, 130 + i * 11, 8);
  put(p1, '18 Example Road, Sampletown', 40, 130 + 14 * 11, 8);
  put(p1, fill('Abstract: ABSTRACTLINE', 0, 315), 240, 124, 9.5, bold);
  for (let i = 1; i < 13; i++) put(p1, fill('ABSTRACTLINE', i, 315), 240, 124 + i * 11.5, 9.5);
  put(p1, 'ABSTRACTLINE ends here.', 240, 124 + 13 * 11.5, 9.5);
  for (let i = 0; i < 32; i++) {
    put(p1, fill('LEFTBODY', 20 + i, 222), 40, 320 + i * 12.5, 9.5);
    put(p1, fill('RIGHTBODY', 70 + i, 222), 305, 320 + i * 12.5, 9.5);
  }
  return Buffer.from(await pdf.save());
}

test('layout (synthetic paper): two columns under a first-page address column are read as paragraphs, and the addresses stay out of the abstract', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildMarginColumnPaper());
  const texts = report.list.filter((b) => b.type !== 'figure').map((b) => b.source);
  const all = JSON.stringify(report.list.map((b) => [b.type, b.col, b.source.slice(0, 50)]));
  assert.ok(!texts.some((t) => /LEFTBODY/.test(t) && /RIGHTBODY/.test(t)), `the columns were merged: ${all}`);
  assert.ok(texts.filter((t) => /LEFTBODY|RIGHTBODY/.test(t)).length <= 6, `the body fell apart into lines: ${all}`);
  // (the report cuts long texts off: an address glued to the end of the abstract no longer starts a block)
  assert.ok(texts.some((t) => t.startsWith('18 Example Road')), `the address joined the abstract: ${all}`);
});

/** A line whose words no other line repeats. */
const unlike = (tag, i, n = 6) => `${tag} ${i} ${Array.from({ length: n }, (_, k) => WORDS[(i * i * 7 + k * k * 5 + i * k * 3 + k) % WORDS.length]).join(' ')}`;

/** Page 1 that opens with the end of the article before it, in two columns: each right-hand line is one piece that reaches into the top right corner. */
async function buildTwoColumnTailPaper() {
  const { pdf, bold, put, center } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  for (let i = 0; i < 5; i++) {
    put(p1, unlike('LEFTTAIL', i), 56, 40 + i * 12, 10);
    put(p1, unlike('RIGHTTAIL', 40 + i), 308, 40 + i * 12, 10);
  }
  center(p1, 'NEWARTICLE TITLE OF THE ARTICLE THAT STARTS HERE', 150, 16, bold);
  for (let i = 0; i < 40; i++) {
    put(p1, unlike('LEFTBODY', 60 + i), 56, 200 + i * 12, 10);
    put(p1, unlike('RIGHTBODY', 110 + i), 308, 200 + i * 12, 10);
  }
  return Buffer.from(await pdf.save());
}

test('layout (synthetic paper): the right column at the top of page 1 is not taken for a publisher logo', { skip: skipAll, timeout: 300000 }, async () => {
  const { kept } = auditPdf(await buildTwoColumnTailPaper());
  const dropped = [0, 1, 2, 3, 4].filter((i) => !kept(1, `RIGHTTAIL ${40 + i}`));
  assert.deepEqual(dropped, [], 'lines at the top of the right column were dropped');
});

/** A page that carries, mirrored, the text of some other page (seen in journals set from one file): nobody sees it on the sheet. */
async function buildMirroredLayerPaper() {
  const { pdf, bold, put, center } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  center(p1, 'MIRRORTITLE A PAPER WITH A HIDDEN LAYER', 60, 15, bold);
  for (let i = 0; i < 30; i++) put(p1, unlike('BODYLINE', i, 12), 72, 110 + i * 13, 10);
  p1.pushOperators(pushGraphicsState(), concatTransformationMatrix(-1, 0, 0, 1, W, 0));
  for (let i = 0; i < 20; i++) put(p1, unlike('GHOSTLINE', 50 + i, 8), 72, 116 + i * 13, 10);
  p1.pushOperators(popGraphicsState());
  return Buffer.from(await pdf.save());
}

test('layout (synthetic paper): mirrored text on an upright page is not read', { skip: skipAll, timeout: 300000 }, async () => {
  const { report, kept } = auditPdf(await buildMirroredLayerPaper());
  const all = JSON.stringify(report.list.map((b) => [b.type, b.source.slice(0, 40)]));
  assert.ok(!report.list.some((b) => b.source.includes('GHOSTLINE')), `the hidden layer became blocks: ${all}`);
  for (let i = 0; i < 30; i++) assert.ok(kept(1, `BODYLINE ${i} `), `body line ${i} was lost: ${all}`);
});

/** A page drawn the way some converters do it: the text three times over, each copy cut to a clip of its own. */
async function buildClippedCopiesPaper() {
  const { pdf, bold, put, center } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  center(p1, 'CLIPTITLE A PAPER DRAWN SEVERAL TIMES OVER', 60, 15, bold);
  const body = () => { for (let i = 0; i < 30; i++) put(p1, unlike('BODYLINE', i, 12), 72, 110 + i * 13, 10); };
  body();
  // two more copies, a few points off, each shown only inside a small patch in the corner where none of their text falls
  for (const [dx, dy] of [[-15, 3], [40, -4]]) {
    p1.pushOperators(pushGraphicsState(), rectangle(2, 2, 20, 12), clip(), endPath(), concatTransformationMatrix(1, 0, 0, 1, dx, dy));
    body();
    p1.pushOperators(popGraphicsState());
  }
  return Buffer.from(await pdf.save());
}

test('layout (synthetic paper): copies of the text cut away by their clip are not read', { skip: skipAll, timeout: 300000 }, async () => {
  const { page, report, kept } = auditPdf(await buildClippedCopiesPaper());
  const once = [...Array(30).keys()].reduce((n, i) => n + unlike('BODYLINE', i, 12).replace(/[^a-z0-9]/gi, '').length, 0);
  const all = JSON.stringify(report.list.map((b) => [b.type, b.source.slice(0, 60)]));
  assert.ok(page(1).blkChars < once * 1.2, `the hidden copies were read too (${page(1).blkChars} letters, the text has ${once}): ${all}`);
  for (let i = 0; i < 30; i++) assert.ok(kept(1, `BODYLINE ${i} `), `line ${i} was lost: ${all}`);
});

/** Sentences that go on below a full line: hanging entries, bullets marked with a middle dot, a caption over two lines. */
async function buildRunOnLinesPaper() {
  const { pdf, reg, put } = await newPaper();
  const p1 = pdf.addPage([W, H]);
  const RIGHT = 523;
  // words up to the right margin, closed by a filler word so that no room is left for another one
  const full = (start, x, end = '') => {
    let s = start;
    const width = (t) => reg.widthOfTextAtSize(t, 10);
    for (const w of ['water', 'soil', 'and', 'plant', 'growth', 'under', 'long', 'term', 'field', 'trials', 'across', 'many', 'regions', 'with', 'care']) {
      if (x + width(`${s} ${w} zzzzzzzz${end}`) > RIGHT) break;
      s += ` ${w}`;
    }
    s += ' z';
    while (x + width(`${s}z${end}`) <= RIGHT) s += 'z';
    return s + end;
  };
  let y = 80;
  const line = (text, x, gap = 12) => { put(p1, text, x, y, 10); y += gap; };
  for (let i = 0; i < 8; i++) line(full(`Body line ${i} of the text about`, 72, i === 7 ? '.' : ''), 72);
  y += 14;
  for (const [n, end] of [[1, ''], [2, ''], [3, '.']]) {
    line(full(`HEAD${n} Author, A. (2020). A study of`, 72, end), 72);
    line(`TAIL${n} Green Fields Press.`, 108, 20);
  }
  y += 10;
  line(full('Figure 1. CAPHEAD the layout of the', 72), 72);
  line('CAPTAIL two switches.', 72, 26);
  for (const n of [1, 2]) {
    line(full(`\u00B7   DOTHEAD${n} Testing involves the`, 90), 90);
    line(`DOTTAIL${n} of the whole system.`, 106);
  }
  return Buffer.from(await pdf.save());
}

test('layout (synthetic paper): a sentence that goes on below a full line stays in one block', { skip: skipAll, timeout: 300000 }, async () => {
  const { report } = auditPdf(await buildRunOnLinesPaper());
  const all = JSON.stringify(report.list.map((b) => [b.type, b.source.slice(0, 40)]));
  const together = (a, b) => report.list.some((x) => x.source.includes(a) && x.source.includes(b));
  const apart = (a, b) => !together(a, b);
  for (const n of [1, 2, 3]) assert.ok(together(`HEAD${n} `, `TAIL${n} `), `entry ${n} was split: ${all}`);
  assert.ok(apart('HEAD1 ', 'HEAD2 ') && apart('HEAD2 ', 'HEAD3 '), `two entries were joined: ${all}`);
  assert.ok(together('CAPHEAD', 'CAPTAIL'), `the caption was split: ${all}`);
  for (const n of [1, 2]) assert.ok(together(`DOTHEAD${n} `, `DOTTAIL${n} `), `bullet ${n} was split: ${all}`);
  assert.ok(apart('DOTHEAD1 ', 'DOTHEAD2 '), `two bullets were joined: ${all}`);
});
