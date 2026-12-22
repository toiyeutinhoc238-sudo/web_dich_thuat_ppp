#!/usr/bin/env node
'use strict';
/**
 * Arimo (Apache 2.0, metric-compatible with Arial; Latin, Vietnamese, Cyrillic, Greek) as static TTFs for the in-place PDF export:
 * lib/fonts/Arimo-{Regular,Bold,Italic}.ttf, cut from the variable fonts at weight 400 / 700 / 400.
 *   download Arimo[wght].ttf and Arimo-Italic[wght].ttf from https://github.com/google/fonts/tree/main/ofl/arimo as <dir>/Arimo.ttf and <dir>/Arimo-Italic.ttf
 *   node scripts/build-sans-fonts.js <dir> <outDir>
 * (The static files have no GSUB/GPOS: pdf-lib ignores positioning anyway, and without ligature tables "fi" / "ffi" can no longer be drawn with wrong widths.)
 */
const fs = require('fs');
const path = require('path');
const fontkit = require('@pdf-lib/fontkit');
const { buildStaticFont } = require('./lib-fontbuild');
const [, , DIR, OUT] = process.argv;
if (!OUT) { console.error('usage: build-sans-fonts.js dir outDir'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
for (const [src, wght, name] of [['Arimo.ttf', 400, 'Regular'], ['Arimo.ttf', 700, 'Bold'], ['Arimo-Italic.ttf', 400, 'Italic']]) {
  const base = fontkit.create(fs.readFileSync(path.join(DIR, src)));
  const vf = base.getVariation({ wght });
  const { buf, count } = buildStaticFont(vf, base.characterSet, `Arimo-${name}`);
  fs.writeFileSync(path.join(OUT, `Arimo-${name}.ttf`), buf);
  console.log(name, count, 'glyphs', (buf.length / 1e3).toFixed(0), 'KB');
}
