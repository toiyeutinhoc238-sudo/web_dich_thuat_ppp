#!/usr/bin/env node
'use strict';
/**
 * Noto Sans Math (SIL OFL 1.1) cut down to the mathematical symbols that the text fonts of the PDF export lack (∈ ∇ ⊗ ⌊ ⃗ …):
 * lib/fonts/NotoSansMath-Subset.ttf, used only for the characters no other embedded font has.
 *   download NotoSansMath-Regular.ttf from https://github.com/google/fonts/tree/main/ofl/notosansmath as <file>
 *   node scripts/build-math-font.js <file>
 */
const fs = require('fs');
const path = require('path');
const fontkit = require('@pdf-lib/fontkit');
const { buildStaticFont } = require('./lib-fontbuild');

const [, , SRC] = process.argv;
if (!SRC) { console.error('usage: build-math-font.js NotoSansMath-Regular.ttf'); process.exit(1); }

const RANGES = [
  [0x00ac, 0x00ac], [0x00b1, 0x00b1], [0x00b7, 0x00b7], [0x00d7, 0x00d7], [0x00f7, 0x00f7], // operators next to Latin
  [0x2016, 0x2016], // double vertical line (norm)
  [0x0300, 0x036f], // combining hats, bars, dots
  [0x2032, 0x2037], [0x2057, 0x2057], // primes
  [0x2070, 0x209f], // superscripts and subscripts
  [0x20d0, 0x20ff], // combining marks for symbols (vector arrows)
  [0x2100, 0x214f], // letterlike (ℝ ℕ ℓ)
  [0x2190, 0x23ff], // arrows, operators, technical
  [0x25a0, 0x25ff], // geometric shapes
  [0x27c0, 0x27ff], [0x2900, 0x2aff] // supplemental operators and arrows
];

const font = fontkit.create(fs.readFileSync(SRC));
const have = new Set(font.characterSet);
const wanted = [];
for (const [a, b] of RANGES) for (let cp = a; cp <= b; cp++) if (have.has(cp)) wanted.push(cp);
// Combining marks are placed by the font's positioning tables, which the PDF export does not apply: without them the mark would sit
// after its letter, so it is moved back to sit centred over the letter before it (about 0.3 em to the left of the pen).
const overLetter = {
  unitsPerEm: font.unitsPerEm,
  ascent: font.ascent,
  descent: font.descent,
  lineGap: font.lineGap,
  getGlyph: (id) => font.getGlyph(id),
  glyphForCodePoint: (cp) => {
    const g = font.glyphForCodePoint(cp);
    const mark = (cp >= 0x300 && cp <= 0x36f) || (cp >= 0x20d0 && cp <= 0x20ff);
    if (!mark || !g || g.bbox.minX < -font.unitsPerEm * 0.05) return g;
    const dx = -0.3 * font.unitsPerEm - (g.bbox.minX + g.bbox.maxX) / 2;
    return { id: g.id, advanceWidth: 0, path: g.path.translate(dx, 0) };
  }
};
const { buf, count } = buildStaticFont(overLetter, wanted, 'NotoSansMathSubset');
const out = path.join(__dirname, '..', 'lib', 'fonts', 'NotoSansMath-Subset.ttf');
fs.writeFileSync(out, buf);
console.log(count, 'glyphs', (buf.length / 1e3).toFixed(0), 'KB ->', out);
