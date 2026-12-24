// Word formulas: Office Math and MathType / Equation Editor objects are read as LaTeX, and stay in place
// (never rewritten, never lost) when the translation is written back into the file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { ROOT, xmlProblem, readZip } = require('./helpers.js');
globalThis.window = { JSZip };
globalThis.DOMParser = DOMParser;
globalThis.XMLSerializer = XMLSerializer;
const load = (file) => import(pathToFileURL(path.join(ROOT, 'public/js', file)).href);
const { ommlToLatex, M_NS } = await load('omml-latex.mjs');
const { oleEquationToLatex, mtefToLatex } = await load('mathtype.mjs');
const { parseDocxForTranslation, buildTranslatedDocx } = await load('docx-inplace.js');
const { extractDocxFile } = await load('doc-extractor.js');
const { restoreLeakedPlaceholders } = await load('cite-repair.js');

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  `xmlns:m="${M_NS}" ` +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml"';

/* ---------- Office Math ---------- */

const r = (t, rPr = '') => `<m:r>${rPr}<m:t xml:space="preserve">${t}</m:t></m:r>`;
const upright = '<m:rPr><m:sty m:val="p"/></m:rPr>';
const el = (name, ...parts) => `<m:${name}>${parts.join('')}</m:${name}>`;
const pr = (name, props) => `<m:${name}>${Object.entries(props).map(([k, v]) => `<m:${k} m:val="${v}"/>`).join('')}</m:${name}>`;
const sup = (base, exp) => el('sSup', el('e', base), el('sup', exp));
const sub = (base, index) => el('sSub', el('e', base), el('sub', index));
const frac = (num, den, props = '') => el('f', props, el('num', num), el('den', den));
const delim = (inner, props = '') => el('d', props, el('e', inner));
const matrix = (rows) => el('m', ...rows.map((row) => el('mr', ...row.map((c) => el('e', c)))));

const omath = (inner) => new DOMParser().parseFromString(`<m:oMath xmlns:m="${M_NS}" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${inner}</m:oMath>`, 'application/xml').documentElement;
const tex = (inner) => ommlToLatex(omath(inner));

test('Office Math: fractions, roots, scripts, sums with limits, fences, matrices', () => {
  assert.equal(tex(r('E=m') + sup(r('c'), r('2'))), 'E=mc^{2}');
  assert.equal(tex(frac(r('a+1'), r('b'))), '\\frac{a+1}{b}');
  assert.equal(tex(el('rad', pr('radPr', { degHide: 1 }), el('deg'), el('e', r('x')))), '\\sqrt{x}');
  assert.equal(tex(el('rad', el('deg', r('3')), el('e', r('x')))), '\\sqrt[3]{x}');
  assert.equal(tex(el('nary', pr('naryPr', { chr: '∑' }), el('sub', r('i=1')), el('sup', r('n')), el('e', sub(r('x'), r('i'))))), '\\sum_{i=1}^{n}x_{i}');
  assert.equal(tex(delim(frac(r('1'), r('2')))), '\\left( \\frac{1}{2} \\right)');
  assert.equal(tex(delim(matrix([[r('1'), r('0')], [r('0'), r('1')]]))), '\\begin{pmatrix}1 & 0 \\\\ 0 & 1\\end{pmatrix}');
  assert.equal(tex(delim(frac(r('n'), r('k'), pr('fPr', { type: 'noBar' })))), '\\binom{n}{k}');
});

test('Office Math: accents, functions, Greek letters and operators', () => {
  assert.equal(tex(el('acc', pr('accPr', { chr: '̂' }), el('e', r('y')))), '\\hat{y}');
  assert.equal(tex(el('func', el('fName', r('sin', upright)), el('e', r('θ')))), '\\sin \\theta');
  assert.equal(tex(r('α≤β×γ')), '\\alpha\\le\\beta\\times\\gamma');
  assert.equal(tex(el('limLow', el('e', r('lim', upright)), el('lim', r('n→∞')))) , '\\lim_{n\\to\\infty}');
  assert.equal(tex(r('cost=$5', '<m:rPr><m:nor/></m:rPr>')), '\\text{cost=\\textdollar{}5}', 'no raw dollar sign inside a formula');
  assert.ok(!tex(r('a$b')).includes('$'));
});

test('Office Math: Word numbered equations ("#" before the number) read as the equation and its number', () => {
  const numbered = el('eqArr', pr('eqArrPr', { maxDist: 1 }), el('e', r('E=m') + sup(r('c'), r('2')) + r('#') + delim(r('1'))));
  assert.equal(tex(numbered), 'E=mc^{2} \\qquad \\left( 1 \\right)');
  // without the numbering property "#" is an ordinary symbol
  assert.equal(tex(el('eqArr', el('e', r('#A')))), '\\begin{gathered}\\#A\\end{gathered}');
});

/* ---------- MathType / Equation Editor (OLE compound file + MTEF) ---------- */

/** A minimal OLE compound file holding one stream (kept in the mini stream, as Word's equation objects are). */
function oleFile(streamName, data) {
  const END = 0xfffffffe;
  const miniCount = Math.ceil(data.length / 64);
  const miniSectors = Math.ceil((miniCount * 64) / 512);
  const out = Buffer.alloc(512 * (4 + miniSectors));
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(out, 0);
  out.writeUInt16LE(0x3e, 24);
  out.writeUInt16LE(3, 26);
  out.writeUInt16LE(0xfffe, 28);
  out.writeUInt16LE(9, 30); // 512-byte sectors
  out.writeUInt16LE(6, 32); // 64-byte mini sectors
  out.writeUInt32LE(1, 44);
  out.writeUInt32LE(1, 48); // directory
  out.writeUInt32LE(4096, 56);
  out.writeUInt32LE(2, 60); // mini FAT
  out.writeUInt32LE(1, 64);
  out.writeUInt32LE(END, 68);
  out.fill(0xff, 76, 512);
  out.writeUInt32LE(0, 76);
  const sector = (n) => 512 * (n + 1);
  out.fill(0xff, sector(0), sector(0) + 512);
  [0xfffffffd, END, END].forEach((v, i) => out.writeUInt32LE(v, sector(0) + i * 4));
  for (let i = 0; i < miniSectors; i++) out.writeUInt32LE(i === miniSectors - 1 ? END : 4 + i, sector(0) + (3 + i) * 4);
  const entry = (at, name, type, start, size) => {
    out.write(name, at, 'utf16le');
    out.writeUInt16LE((name.length + 1) * 2, at + 64);
    out.writeUInt8(type, at + 66);
    out.writeUInt32LE(start, at + 116);
    out.writeUInt32LE(size, at + 120);
  };
  entry(sector(1), 'Root Entry', 5, 3, miniCount * 64);
  entry(sector(1) + 128, streamName, 2, 0, data.length);
  out.fill(0xff, sector(2), sector(2) + 512);
  for (let i = 0; i < miniCount; i++) out.writeUInt32LE(i === miniCount - 1 ? END : i + 1, sector(2) + i * 4);
  Buffer.from(data).copy(out, sector(3));
  return out;
}
const equationNative = (mtef) => {
  const header = Buffer.alloc(28);
  header.writeUInt16LE(28, 0);
  header.writeUInt32LE(0x00020000, 2);
  header.writeUInt32LE(mtef.length, 8);
  return Buffer.concat([header, Buffer.from(mtef)]);
};
const ch = (c, typeface = 3) => [0x02, 128 + typeface, c.charCodeAt(0), c.charCodeAt(0) >> 8]; // MTEF 3 CHAR
const line = (...items) => [0x01, ...items.flat(), 0x00];

// Equation Editor 3 (MTEF 3): a \frac{2}{b}
const MTEF3 = [3, 1, 1, 3, 0, 0x0a, ...line(ch('a'), [0x03, 14, 0, 0, ...line(ch('2', 8)), ...line(ch('b')), 0x00]), 0x00];
// MathType 4+ (MTEF 5): \sqrt{x^{2}}
const ch5 = (c, typeface = 3) => [0x02, 0x00, 128 + typeface, c.charCodeAt(0), 0x00];
const NULL_LINE = [0x01, 0x01];
const MTEF5 = [
  5, 1, 0, 6, 0, ...Buffer.from('DSMT6\0'), 0,
  0x01, 0x00,
  0x03, 0x00, 10, 0, 0, // root
  0x01, 0x00, ...ch5('x'), 0x03, 0x00, 28, 0, 0, ...NULL_LINE, 0x01, 0x00, ...ch5('2', 8), 0x00, 0x00, 0x00, // radicand: x with a superscript
  ...NULL_LINE, 0x00, // no index, end of template
  0x00, 0x00
];

test('MathType objects: the OLE container and both MTEF versions', () => {
  assert.equal(oleEquationToLatex(oleFile('Equation Native', equationNative(MTEF3))), 'a\\frac{2}{b}');
  assert.equal(oleEquationToLatex(oleFile('Equation Native', equationNative(MTEF5))), '\\sqrt{x^{2}}');
  assert.equal(oleEquationToLatex(oleFile('Workbook', Buffer.from('not an equation at all, something else'))), null);
  assert.equal(oleEquationToLatex(Buffer.from('plain text')), null);
  assert.equal(mtefToLatex(Buffer.from([9, 9, 9])), null);
  assert.equal(mtefToLatex(Buffer.from(MTEF3.slice(0, 9))), null, 'truncated data gives nothing rather than half a formula');
});

/* ---------- a whole document ---------- */

const w = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const bold = (t) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (...parts) => `<w:p>${parts.join('')}</w:p>`;
const inline = (inner) => `<m:oMath>${inner}</m:oMath>`;
const EMC2 = inline(r('E=m') + sup(r('c'), r('2')));
const DISPLAY = `<m:oMathPara><m:oMath>${frac(r('a'), r('b'))}</m:oMath></m:oMathPara>`;
const OBJECT = '<w:r><w:object><v:shape style="width:20pt;height:12pt"/><o:OLEObject Type="Embed" ProgID="Equation.DSMT4" r:id="rId5"/></w:object></w:r>';
const FOOTNOTE = '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>';
const SYM = '<w:r><w:sym w:font="Symbol" w:char="F0B1"/></w:r>';

// a displayed MathType equation with MathType's own number "(2.1)": only the digits are text
const field = (type) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const code = (t) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`;
const seq = (name, value) => field('begin') + code(` SEQ ${name} \\c `) + field('separate') + w(value) + field('end');
const TAB = '<w:r><w:tab/></w:r>';
const MATHTYPE_NUMBERED = p(TAB, OBJECT, TAB, field('begin'), code(' MACROBUTTON MTPlaceRef '), code('('), seq('MTSec', '2'), code('.'), seq('MTEqn', '1'), code(')'), field('end'));

const BODY = [
  p(w('The energy is '), EMC2, w(' where c is the speed.')),
  p(DISPLAY, '<w:r><w:tab/></w:r>', w('(1)')),
  p(w('We use '), OBJECT, w(' as the ratio.')),
  p(w('An error of 5 '), SYM, w(' 2 was found.')),
  p(w('This was shown before'), FOOTNOTE, w(' and again later.')),
  p(bold('Note: '), w('the price was $3 for '), inline(r('n')), w(' items.')),
  MATHTYPE_NUMBERED,
  p(inline(r('x')), w(' = 5'))
];
const DOC = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${BODY.join('')}</w:body></w:document>`;

async function sample() {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types/>');
  z.file('word/document.xml', DOC);
  z.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/oleObject1.bin"/></Relationships>');
  z.file('word/embeddings/oleObject1.bin', oleFile('Equation Native', equationNative(MTEF3)));
  return z.generateAsync({ type: 'nodebuffer' });
}

const xmlOf = async (out) => (await JSZip.loadAsync(Buffer.from(await out.blob.arrayBuffer()))).file('word/document.xml').async('string');
/** The body paragraphs of a written file, each as the text a reader sees, formulas and marks named. */
function readBack(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagName('w:p')).map((para) => {
    let out = '';
    const walk = (node) => {
      for (const c of Array.from(node.childNodes)) {
        if (c.nodeType !== 1) continue;
        if (c.nodeName === 'w:t') out += c.textContent;
        else if (c.nodeName === 'm:oMath') out += '[math]';
        else if (c.nodeName === 'w:object') out += '[object]';
        else if (c.nodeName === 'w:sym') out += '[sym]';
        else if (c.nodeName === 'w:footnoteReference') out += '[fn]';
        else walk(c);
      }
    };
    walk(para);
    return out;
  });
}

test('parse: formulas are read in place; a displayed formula is its own block; text ids are unchanged', async () => {
  const parsed = await parseDocxForTranslation(await sample(), 'x.docx');
  const src = parsed.blocks.map((b) => b.source);
  assert.equal(src[0], 'The energy is $E=mc^{2}$ where c is the speed.');
  assert.deepEqual([parsed.blocks[1].type, parsed.blocks[1].eqNumber, src[1]], ['math', '1', '$$\\frac{a}{b} \\qquad (1)$$']);
  assert.equal(src[2], 'We use $a\\frac{2}{b}$ as the ratio.');
  assert.equal(src[3], 'An error of 5 ± 2 was found.');
  assert.equal(src[4], 'This was shown before⟦N1⟧ and again later.');
  assert.equal(src[5], '⟦F1⟧Note: ⟦F2⟧the price was ＄3 for $n$⟦F3⟧ items.');
  // no words at all: shown as formulas, never sent to the translator, never written back
  assert.equal(src[6], '$$a\\frac{2}{b} \\qquad (2.1)$$');
  assert.equal(src[7], '$$x \\quad \\text{= 5}$$');
  assert.deepEqual(parsed.blocks.map((b) => b.id), ['dx_0_0', 'dxm_0_0', 'dx_0_1', 'dx_0_2', 'dx_0_3', 'dx_0_4', 'dxm_0_1', 'dxm_0_2']);
});

test('the markers survive the citation repair that runs over every translation', () => {
  const source = 'This was shown before⟦N1⟧ and ⟦F1⟧again [3].';
  assert.equal(restoreLeakedPlaceholders(source, 'Điều này đã được chỉ ra⟦N1⟧ và ⟦F1⟧lần nữa [3].'), 'Điều này đã được chỉ ra⟦N1⟧ và ⟦F1⟧lần nữa [3].');
  assert.equal(restoreLeakedPlaceholders(source, 'ra⟦N1⟧ rồi ⟦N7⟧ ⟦CITE_4⟧.'), 'ra⟦N1⟧ rồi.');
});

const translate = (parsed, translations) => parsed.blocks.filter((b) => b.type !== 'math').map((b, i) => ({ id: b.id, translated: translations[i] }));
const VI = [
  '$E=mc^{2}$ là năng lượng, trong đó c là tốc độ.',
  'Chúng tôi dùng tỷ số $a\\frac{2}{b}$.',
  'Đã tìm thấy sai số 5 ± 2.',
  'Điều này đã được chỉ ra⟦N1⟧ và được nhắc lại sau.',
  '⟦F1⟧Lưu ý: ⟦F2⟧giá là ＄3 cho $n$⟦F3⟧ món.'
];

test('build: formulas follow the translated word order, footnote marks and symbols stay at their words', async () => {
  const buf = await sample();
  const parsed = await parseDocxForTranslation(buf, 'x.docx');
  const out = await buildTranslatedDocx(buf, translate(parsed, VI));
  assert.equal(out.replaced, out.total);
  const xml = await xmlOf(out);
  assert.equal(xmlProblem(xml), null);
  assert.deepEqual(readBack(xml), [
    '[math] là năng lượng, trong đó c là tốc độ.',
    '[math](1)',
    'Chúng tôi dùng tỷ số [object].',
    'Đã tìm thấy sai số 5 [sym] 2.',
    'Điều này đã được chỉ ra[fn] và được nhắc lại sau.',
    'Lưu ý: giá là $3 cho [math] món.',
    '[object]21',
    '[math] = 5'
  ]);
  assert.equal((xml.match(/<m:oMath>/g) || []).length, 4, 'every equation is still there');
  assert.ok(xml.includes(DISPLAY.replace(/ xml:space="preserve"/g, ' xml:space="preserve"')), 'the displayed formula is untouched');
});

test('build: a translation that lost or mangled a formula still keeps it, and shows no TeX', async () => {
  const buf = await sample();
  const parsed = await parseDocxForTranslation(buf, 'x.docx');
  const lost = ['Năng lượng là gì đó ở đây.', 'Chúng tôi dùng $x$ làm tỷ số và $y$ nữa.', 'Sai số 5 và 2.', 'Điều này đã được chỉ ra.', 'Lưu ý: giá là ba đồng.'];
  const out = await buildTranslatedDocx(buf, translate(parsed, lost));
  const xml = await xmlOf(out);
  assert.equal(xmlProblem(xml), null);
  const seen = readBack(xml);
  assert.equal(seen.join('').split('[math]').length - 1, 4);
  assert.equal(seen.join('').split('[object]').length - 1, 2);
  assert.equal(seen.join('').split('[sym]').length - 1, 1);
  assert.equal(seen.join('').split('[fn]').length - 1, 1);
  assert.ok(!seen.join('').includes('$'), seen.join(' | '));
  assert.ok(!seen.join('').includes('⟦'), seen.join(' | '));
});

test('the text extractor (used when the file cannot be rewritten) keeps formulas and symbols too', async () => {
  const buf = await sample();
  const file = { arrayBuffer: async () => buf };
  const { plainText } = await extractDocxFile(file);
  const lines = plainText.split('\n\n');
  assert.equal(lines[0], 'The energy is $E=mc^{2}$ where c is the speed.');
  assert.equal(lines[1], '$$\\frac{a}{b} \\qquad (1)$$');
  assert.equal(lines[2], 'We use $a\\frac{2}{b}$ as the ratio.');
  assert.equal(lines[3], 'An error of 5 ± 2 was found.');
});

/* ---------- the new Word file ---------- */

let puppeteer = null;
try { puppeteer = require('puppeteer-core'); } catch { /* not installed: the browser test is skipped */ }
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const noBrowser = !puppeteer ? 'puppeteer-core is not installed' : !fs.existsSync(chrome) ? 'Chrome not found (set CHROME_PATH)' : false;

test('new Word file: formulas read from a .docx become real Word equations (KaTeX in the browser)', { skip: noBrowser, timeout: 120000 }, async () => {
  const root = path.join(ROOT, 'public');
  const server = http.createServer((q, r) => {
    const url = q.url.split('?')[0];
    if (url === '/') return r.writeHead(200, { 'Content-Type': 'text/html' }).end('<!DOCTYPE html><meta charset="utf-8"><script src="/vendor/katex/katex.min.js"></script>');
    fs.readFile(path.join(root, url), (e, d) => {
      if (e) return r.writeHead(404).end();
      r.writeHead(200, { 'Content-Type': /\.m?js$/.test(url) ? 'text/javascript' : 'application/octet-stream' }).end(d);
    });
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    const blocks = [
      ['math', '$$a\\frac{2}{b} \\qquad (2.1)$$'],
      ['math', '$$\\left[\\begin{matrix}a & b \\\\ c & d\\end{matrix}\\right]$$'],
      ['math', '$$\\notacommand{x}$$'],
      ['math', '$$\\bar{y}+\\cancel{z}+u\\overset{w}{\\to}v=\\begin{cases}1 & t<0 \\\\ 0 & t\\ge0\\end{cases}$$'],
      ['paragraph', 'We use $a\\frac{2}{b}$ and $x_{1}$ here.']
    ].map(([type, value], i) => ({ id: `b${i}`, type, source: value, translated: value }));
    const bytes = await page.evaluate(async (list) => {
      const { generateAcademicDocx } = await import('/js/docx-exporter.js');
      const out = await generateAcademicDocx({ title: 'Formulas', sourceLang: 'en', targetLang: 'vi', blocks: list });
      return Array.from(out.bytes || new Uint8Array(await out.blob.arrayBuffer()));
    }, blocks);
    const xml = readZip(Uint8Array.from(bytes)).files.get('word/document.xml').toString('utf8');
    assert.equal(xmlProblem(xml), null);
    const paragraphs = xml.match(/<w:p>[\s\S]*?<\/w:p>/g);
    const equation = paragraphs.find((p) => p.includes('(2.1)'));
    assert.ok(equation.includes('<m:oMathPara>') && equation.includes('<m:f>'), 'the fraction is a Word fraction, its number beside it');
    assert.doesNotMatch(equation, /qquad|\$\$/);
    assert.ok(paragraphs.some((p) => p.includes('<m:oMathPara>') && p.includes('<m:m>')), 'the matrix is a Word matrix');
    assert.ok(paragraphs.some((p) => p.includes('notacommand')), 'what cannot be converted is kept as written');
    const marked = paragraphs.find((p) => p.includes('<m:strikeBLTR m:val="1"/>'));
    assert.ok(marked?.includes('<m:acc>'), 'the bar accent and the strike stay');
    assert.match(marked, /<m:limUpp><m:e>(?:(?!<\/m:e>).)*→/, 'what is set above the arrow stays above it');
    assert.match(marked, /<m:mcJc m:val="left"\/>/, 'the two columns of the cases are left-justified (Word ignores "&")');
    const inline = paragraphs.find((p) => p.includes('We use'));
    assert.equal(inline.match(/<m:oMath>/g)?.length, 1, 'only the fraction needs a Word equation inside the sentence');
    assert.ok(!inline.includes('<m:oMathPara>') && inline.includes('w:val="subscript"'), 'a plain subscript stays text');
  } finally {
    await browser.close();
    server.close();
  }
});
