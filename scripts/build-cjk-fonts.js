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

const pad4 = (n) => (n + 3) & ~3;
/** TrueType simple glyph (long loca) from a fontkit path. */
function encodeGlyph(path) {
  const contours = [];
  let cur = null;
  const pt = (x, y, on) => cur.push([Math.round(x), Math.round(y), on]);
  for (const c of path.commands) {
    const a = c.args;
    if (c.command === 'moveTo') { cur = []; contours.push(cur); pt(a[0], a[1], 1); }
    else if (c.command === 'lineTo') pt(a[0], a[1], 1);
    else if (c.command === 'quadraticCurveTo') { pt(a[0], a[1], 0); pt(a[2], a[3], 1); }
    else if (c.command === 'bezierCurveTo') { // not expected in TrueType outlines: approximate by its end point
      pt(a[4], a[5], 1);
    }
  }
  const cs = contours.map((p) => { // a closed contour repeats its first point at the end
    if (p.length > 1 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1] && p[p.length - 1][2]) p.pop();
    return p;
  }).filter((p) => p.length >= 2);
  if (!cs.length) return { buf: Buffer.alloc(0), bbox: [0, 0, 0, 0], points: 0, nc: 0 };
  const all = cs.flat();
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  const bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const n = all.length;
  const buf = Buffer.alloc(10 + cs.length * 2 + 2 + n + n * 4);
  const flags = [], xb = [], yb = [];
  buf.writeInt16BE(cs.length, 0);
  bbox.forEach((v, i) => buf.writeInt16BE(v, 2 + i * 2));
  let o = 10, end = -1;
  for (const p of cs) { end += p.length; buf.writeUInt16BE(end, o); o += 2; }
  buf.writeUInt16BE(0, o); o += 2; // no instructions
  // flags/coordinates in the compact TrueType form: 0 = repeat of the previous value, 1 byte when |delta| <= 255, else 2 bytes
  let px = 0, py = 0;
  for (const p of all) {
    let f = p[2] ? 1 : 0;
    const dx = p[0] - px, dy = p[1] - py;
    px = p[0]; py = p[1];
    if (dx === 0) f |= 0x10; else if (Math.abs(dx) <= 255) { f |= 0x02 | (dx > 0 ? 0x10 : 0); xb.push(Buffer.from([Math.abs(dx)])); } else { const b = Buffer.alloc(2); b.writeInt16BE(dx); xb.push(b); }
    if (dy === 0) f |= 0x20; else if (Math.abs(dy) <= 255) { f |= 0x04 | (dy > 0 ? 0x20 : 0); yb.push(Buffer.from([Math.abs(dy)])); } else { const b = Buffer.alloc(2); b.writeInt16BE(dy); yb.push(b); }
    flags.push(f);
  }
  const head = buf.subarray(0, o);
  return { buf: Buffer.concat([head, Buffer.from(flags), ...xb, ...yb]), bbox, points: n, nc: cs.length };
}

function sfnt(tables) {
  tables.sort((a, b) => (a.tag < b.tag ? -1 : 1));
  let off = 12 + tables.length * 16;
  const dir = Buffer.alloc(off);
  dir.writeUInt32BE(0x00010000, 0);
  dir.writeUInt16BE(tables.length, 4);
  const pow = 2 ** Math.floor(Math.log2(tables.length));
  dir.writeUInt16BE(pow * 16, 6); dir.writeUInt16BE(Math.log2(pow), 8); dir.writeUInt16BE(tables.length * 16 - pow * 16, 10);
  const parts = [dir];
  tables.forEach((t, i) => {
    const padded = Buffer.concat([t.data, Buffer.alloc(pad4(t.data.length) - t.data.length)]);
    let sum = 0;
    for (let k = 0; k < padded.length; k += 4) sum = (sum + padded.readUInt32BE(k)) >>> 0;
    const o = 12 + i * 16;
    dir.write(t.tag, o, 'latin1'); dir.writeUInt32BE(sum, o + 4); dir.writeUInt32BE(off, o + 8); dir.writeUInt32BE(t.data.length, o + 12);
    parts.push(padded); off += padded.length;
  });
  return Buffer.concat(parts);
}

function build(name, extra) {
  const vf = fontkit.create(fs.readFileSync(path.join(FD, `NotoSans${name}.ttf`))).getVariation({ wght: WGHT });
  const upm = vf.unitsPerEm;
  const glyphs = [{ cp: null, g: vf.getGlyph(0) }];
  for (const cp of [...new Set([...BASE, ...extra])].sort((a, b) => a - b)) { // the cmap groups must be sorted
    const g = vf.glyphForCodePoint(cp);
    if (g && g.id) glyphs.push({ cp, g });
  }
  const enc = glyphs.map(({ g }) => encodeGlyph(g.path));
  const N = glyphs.length;
  const loca = Buffer.alloc((N + 1) * 4), hmtx = Buffer.alloc(N * 4);
  const glyfParts = [];
  let off = 0, maxPts = 0, maxCon = 0, gx0 = 1e9, gy0 = 1e9, gx1 = -1e9, gy1 = -1e9, advMax = 0;
  enc.forEach((e, i) => {
    loca.writeUInt32BE(off, i * 4);
    const padded = Buffer.concat([e.buf, Buffer.alloc(pad4(e.buf.length) - e.buf.length)]);
    glyfParts.push(padded); off += padded.length;
    maxPts = Math.max(maxPts, e.points); maxCon = Math.max(maxCon, e.nc);
    if (e.points) { gx0 = Math.min(gx0, e.bbox[0]); gy0 = Math.min(gy0, e.bbox[1]); gx1 = Math.max(gx1, e.bbox[2]); gy1 = Math.max(gy1, e.bbox[3]); }
    const adv = Math.max(0, Math.min(65535, Math.round(glyphs[i].g.advanceWidth)));
    advMax = Math.max(advMax, adv);
    hmtx.writeUInt16BE(adv, i * 4); hmtx.writeInt16BE(e.points ? e.bbox[0] : 0, i * 4 + 2);
  });
  loca.writeUInt32BE(off, N * 4);
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x00010000, 0); head.writeUInt32BE(0x00010000, 4); head.writeUInt32BE(0x5f0f3cf5, 12); head.writeUInt16BE(0x000b, 16);
  head.writeUInt16BE(upm, 18); head.writeInt16BE(gx0, 36); head.writeInt16BE(gy0, 38); head.writeInt16BE(gx1, 40); head.writeInt16BE(gy1, 42);
  head.writeUInt16BE(8, 46); head.writeInt16BE(2, 48); head.writeInt16BE(1, 50);
  const hhea = Buffer.alloc(36);
  hhea.writeUInt32BE(0x00010000, 0); hhea.writeInt16BE(vf.ascent, 4); hhea.writeInt16BE(vf.descent, 6); hhea.writeInt16BE(vf.lineGap, 8);
  hhea.writeUInt16BE(advMax, 10); hhea.writeInt16BE(gx0, 12); hhea.writeInt16BE(0, 14); hhea.writeInt16BE(gx1, 16); hhea.writeInt16BE(1, 18);
  hhea.writeUInt16BE(N, 34);
  const maxp = Buffer.alloc(32);
  maxp.writeUInt32BE(0x00010000, 0); maxp.writeUInt16BE(N, 4); maxp.writeUInt16BE(maxPts, 6); maxp.writeUInt16BE(maxCon, 8); maxp.writeUInt16BE(1, 14);
  const ps = Buffer.from(`NotoSans${name}-Subset`, 'utf16le').swap16();
  const nameT = Buffer.alloc(18 + ps.length);
  nameT.writeUInt16BE(0, 0); nameT.writeUInt16BE(1, 2); nameT.writeUInt16BE(18, 4);
  nameT.writeUInt16BE(3, 6); nameT.writeUInt16BE(1, 8); nameT.writeUInt16BE(0x409, 10); nameT.writeUInt16BE(6, 12); nameT.writeUInt16BE(ps.length, 14);
  ps.copy(nameT, 18);
  const groups = [];
  glyphs.forEach(({ cp }, gid) => {
    if (cp == null) return;
    const last = groups[groups.length - 1];
    if (last && cp === last.end + 1 && gid === last.gid + (cp - last.start)) last.end = cp;
    else groups.push({ start: cp, end: cp, gid });
  });
  const cm = Buffer.alloc(36 + groups.length * 12);
  cm.writeUInt16BE(0, 0); cm.writeUInt16BE(2, 2);
  cm.writeUInt16BE(0, 4); cm.writeUInt16BE(4, 6); cm.writeUInt32BE(20, 8);
  cm.writeUInt16BE(3, 12); cm.writeUInt16BE(10, 14); cm.writeUInt32BE(20, 16);
  cm.writeUInt16BE(12, 20); cm.writeUInt32BE(16 + groups.length * 12, 24); cm.writeUInt32BE(groups.length, 32);
  groups.forEach((g, i) => { cm.writeUInt32BE(g.start, 36 + i * 12); cm.writeUInt32BE(g.end, 40 + i * 12); cm.writeUInt32BE(g.gid, 44 + i * 12); });
  const post = Buffer.alloc(32);
  post.writeUInt32BE(0x00030000, 0); post.writeInt16BE(-100, 8); post.writeInt16BE(50, 10);
  const buf = sfnt([
    { tag: 'head', data: head }, { tag: 'hhea', data: hhea }, { tag: 'maxp', data: maxp }, { tag: 'hmtx', data: hmtx },
    { tag: 'loca', data: loca }, { tag: 'glyf', data: Buffer.concat(glyfParts) }, { tag: 'cmap', data: cm }, { tag: 'name', data: nameT }, { tag: 'post', data: post }
  ]);
  fs.writeFileSync(path.join(OUT, `NotoSans${name}-Subset.ttf`), buf);
  console.log(name, N, 'glyphs', (buf.length / 1e6).toFixed(2), 'MB');
}
fs.mkdirSync(OUT, { recursive: true });
for (const [name, extra] of Object.entries(SETS)) build(name, extra);
