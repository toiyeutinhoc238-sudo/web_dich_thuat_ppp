#!/usr/bin/env node
'use strict';
/**
 * Cuts the Noto Sans CJK variable fonts (SIL OFL 1.1, https://github.com/google/fonts/tree/main/ofl) down to the characters a translation can
 * need, at weight 400, as small static TrueType fonts for the in-place PDF export (lib/fonts/NotoSans{SC,TC,JP,KR}-Subset.ttf).
 *   download NotoSans{SC,TC,JP,KR}[wght].ttf from google/fonts into <fontDir> as NotoSansSC.ttf ... then
 *   node scripts/build-cjk-fonts.js <fontDir> <cedict_ts.u8> <jmdict-eng.json> <outDir>
 * The fonts are rebuilt glyph by glyph (outlines at wght=400 from the variable font) so no variation tables are needed.
 */
const fs = require('fs');
const path = require('path');
const fontkit = require('@pdf-lib/fontkit');
const { buildStaticFont } = require('./lib-fontbuild');
const [, , FD, CEDICT, JMDICT, OUT] = process.argv;
if (!OUT) { console.error('usage: build-cjk-fonts.js fontDir cedict_ts.u8 jmdict.json outDir'); process.exit(1); }
const WGHT = 400;
const range = (a, b) => { const o = []; for (let i = a; i <= b; i++) o.push(i); return o; };
const han = (s) => [...s].map((c) => c.codePointAt(0)).filter((c) => c >= 0x3400);
const BASE = [...range(0x20, 0x24f), ...range(0x370, 0x3ff), ...range(0x400, 0x4ff), ...range(0x1ea0, 0x1ef9),
  ...range(0x2000, 0x206f), ...range(0x2070, 0x209f), ...range(0x20a0, 0x20cf), ...range(0x2100, 0x214f), ...range(0x2150, 0x218f), ...range(0x2190, 0x21ff),
  ...range(0x2200, 0x22ff), ...range(0x2460, 0x24ff), ...range(0x25a0, 0x25ff), ...range(0x2600, 0x26ff), ...range(0x3000, 0x303f), ...range(0x3040, 0x30ff),
  ...range(0x31f0, 0x31ff), ...range(0xff00, 0xffef)];
const sc = new Set(), tc = new Set(), ja = new Set();
for (const l of fs.readFileSync(CEDICT, 'utf8').split('\n')) {
  if (l.startsWith('#')) continue;
  const m = /^(\S+) (\S+) \[/.exec(l);
  if (m) { for (const c of han(m[1])) tc.add(c); for (const c of han(m[2])) sc.add(c); }
}
for (const w of JSON.parse(fs.readFileSync(JMDICT, 'utf8')).words) for (const k of w.kanji || []) for (const c of han(k.text)) ja.add(c);
const SETS = { SC: [...sc], TC: [...tc], JP: [...ja], KR: [...range(0xac00, 0xd7a3), ...range(0x3130, 0x318f)] };

function build(name, extra) {
  const vf = fontkit.create(fs.readFileSync(path.join(FD, `NotoSans${name}.ttf`))).getVariation({ wght: WGHT });
  const { buf, count } = buildStaticFont(vf, [...BASE, ...extra], `NotoSans${name}-Subset`);
  fs.writeFileSync(path.join(OUT, `NotoSans${name}-Subset.ttf`), buf);
  console.log(name, count, 'glyphs', (buf.length / 1e6).toFixed(2), 'MB');
}
fs.mkdirSync(OUT, { recursive: true });
for (const [name, extra] of Object.entries(SETS)) build(name, extra);
