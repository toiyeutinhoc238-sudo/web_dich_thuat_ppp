// Word writes a wrong text map for Cambria Math (maths letters doubled, script-size letters all alike): the map is rebuilt from the
// glyph numbers. These tests use hand-made maps and a hand-made PDF, so no Microsoft font is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cambriaMathTable, doubledMathCount, parseToUnicode, rebuildMap, repairMathTextMap, writeToUnicode } from '../public/js/math-tounicode.mjs';

const require = createRequire(import.meta.url);
const PDFLib = require('pdf-lib');
const { PDFDocument, PDFName, decodePDFRawStream } = PDFLib;

const R = '\u{1D445}'; // mathematical italic R
const G = '\u{1D43A}';

test('the signature of the broken map is a doubled maths letter', () => {
  assert.equal(doubledMathCount(`${R}${R} and ${G}${G}`), 2);
  assert.equal(doubledMathCount(`${R}${G} aa 11`), 0);
});

test('a text map is read (single values, ranges, lists) and written back unchanged', () => {
  const cmap = `beginbfchar\n<0003> <0020>\n<0010> <D835DC45D835DC45>\nendbfchar\nbeginbfrange\n<0020> <0022> <0041>\n<0030> <0031> [<0078> <0079>]\nendbfrange`;
  const map = parseToUnicode(cmap);
  assert.deepEqual([...map], [[3, ' '], [16, R + R], [32, 'A'], [33, 'B'], [34, 'C'], [48, 'x'], [49, 'y']]);
  assert.deepEqual([...parseToUnicode(writeToUnicode(map))], [...map]);
});

test('the map is rebuilt only when it shows the fault and the glyph numbers fit the table', () => {
  const table = new Map([[1, 0x31], [2, 0x2b], [3, 0x3d], [9, 0x1d445], [10, 0x1d445]]);
  const broken = new Map([[1, '1'], [2, '+'], [3, '='], [9, R + R], [10, G]]);
  const fixed = rebuildMap(broken, table);
  assert.equal(fixed.get(9), R);
  assert.equal(fixed.get(10), R, 'a wrong maths letter is corrected too');
  assert.equal(rebuildMap(new Map([[1, '1'], [9, R]]), table), null, 'no doubled letter: the map is left alone');
  const otherVersion = new Map([[1, '7'], [2, 'x'], [3, '%'], [9, R + R]]);
  assert.equal(rebuildMap(otherVersion, table), null, 'the digits disagree with the table: another version of the font');
});

/** A PDF holding one Type0 font object named like Word's subset of Cambria Math, with the given text map. */
async function pdfWithMathFont(map, { name = 'BCDEEE+CambriaMath', gidMap = 'Identity' } = {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  const toUnicode = pdf.context.register(pdf.context.flateStream(writeToUnicode(map)));
  const descendant = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name, CIDToGIDMap: gidMap }));
  pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H', DescendantFonts: [descendant], ToUnicode: toUnicode }));
  return pdf.save({ useObjectStreams: false });
}

async function mapOf(bytes) {
  const pdf = await PDFDocument.load(bytes);
  for (const [, font] of pdf.context.enumerateIndirectObjects()) {
    const ref = font.get?.(PDFName.of('ToUnicode'));
    if (ref) return parseToUnicode(new TextDecoder('latin1').decode(decodePDFRawStream(pdf.context.lookup(ref)).decode()));
  }
  return null;
}

test('a Word PDF is repaired from the Cambria Math glyph numbers; other fonts and renumbered glyphs are left alone', async () => {
  const table = await cambriaMathTable();
  const glyphOf = (ch) => [...table].find(([, cp]) => cp === ch.codePointAt(0))[0];
  const map = new Map([[glyphOf(R), R + R], [glyphOf(G), G + G]]);
  const repaired = await repairMathTextMap(await pdfWithMathFont(map), PDFLib);
  assert.deepEqual([...(await mapOf(repaired)).values()], [R, G]);
  assert.equal(await repairMathTextMap(await pdfWithMathFont(map, { name: 'ABCDEF+Cambria' }), PDFLib), null);
  assert.equal(await repairMathTextMap(await pdfWithMathFont(map, { gidMap: PDFName.of('Custom') }), PDFLib), null);
});
