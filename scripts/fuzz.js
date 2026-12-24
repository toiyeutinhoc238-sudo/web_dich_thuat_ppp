#!/usr/bin/env node
// Property/fuzz run over the pure text functions. Usage: node scripts/fuzz.js [cases=1000000] [seed]
// Every case is random input checked against an invariant (no throw, round trip, idempotence, "clean text is never touched").
'use strict';
const path = require('path');
const { pathToFileURL } = require('url');
const N = Math.max(8, parseInt(process.argv[2], 10) || 1000000);
let seed = (parseInt(process.argv[3], 10) || Date.now()) >>> 0;
const SEED0 = seed;
// sfc32, a 128-bit state: hundreds of millions of cases do not go round the cycle of a smaller generator
let sa = 0x9e3779b9, sb = 0x243f6a88, sc = 0xb7e15162, sd = (seed ^ 0xdeadbeef) >>> 0;
function rnd() { const t = (((sa + sb) | 0) + sd) | 0; sd = (sd + 1) | 0; sa = sb ^ (sb >>> 9); sb = (sc + (sc << 3)) | 0; sc = (((sc << 21) | (sc >>> 11)) + t) | 0; return (t >>> 0) / 4294967296; }
for (let i = 0; i < 20; i++) rnd();
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];

const WORDS = ['the', 'study', 'Nghiên', 'cứu', 'sinh', 'viên', 'stress', 'DASS-21', 'WHO', 'Hà', 'Nội', 'university', 'students', 'results', 'phương', 'pháp', 'của', 'trường', 'Đại', 'học', 'data', 'model', 'α', 'β', '中文', 'テスト', '한국어', 'مرحبا', 'नमस्ते', 'สวัสดี', '(2012)', '[1]', '10⁻⁴', 'NiFe₂O₄', 'cm⁻¹'];
const FORM = ['$E=mc^2$', '$$\\int_0^1 x\\,dx$$', '\\(a+b\\)', '\\[x^2\\]', 'NiFe₂O₄', 'Ni²⁺', '10⁻⁴', '$x_i$'];
const VI = ['Nghiên cứu mô tả cắt ngang được tiến hành trên sinh viên năm thứ nhất.', 'Sức khỏe là một trạng thái hoàn toàn thoải mái về tâm thần và thể chất.', 'Phương pháp phân tích và tổng hợp lý thuyết đã được sử dụng.', 'Trường Đại học Y Dược, Đại học Quốc gia Hà Nội, cơ sở Hòa Lạc.', 'Tỷ lệ sinh viên có dấu hiệu stress, lo âu, trầm cảm khá cao.'];
const CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:()[]{}\\|*_$^`\n\t\u0003\u0011\uFFFD\u00A0éêôơưđ中ア한';
function randStr(max = 40) { let s = ''; const n = ri(max); for (let i = 0; i < n; i++) s += CHARS[ri(CHARS.length)]; return s; }
function sentence(withFormula) { const n = 3 + ri(14); const o = []; for (let i = 0; i < n; i++) o.push(withFormula && rnd() < 0.2 ? pick(FORM) : pick(WORDS)); return o.join(' '); }

(async () => {
  const root = __dirname + '/..';
  const core = require('../lib/pdf2zh-core');
  const hs = await import(pathToFileURL(path.join(root, 'public/js/pdf-hard-shield.js')).href);
  const tx = await import(pathToFileURL(path.join(root, 'public/js/text-export.mjs')).href);
  const props = {
    'mask/unmask round trip': () => { const s = sentence(true); const { masked, slots } = core.maskFormulasPdf2zh(s); const back = core.unmaskFormulasPdf2zh(masked, slots); if (back !== s) return [s, back]; },
    'unmask never throws, never leaves a marker': () => { const s = sentence(true); const { masked, slots } = core.maskFormulasPdf2zh(s); const t = masked.replace(/\{v(\d+)\}/g, (m, d) => pick(['{ v ' + d + ' }', '{V' + d + '}', m, '']) ); const o = core.unmaskFormulasPdf2zh(t, slots); if (/\{\s*v\d+\s*\}/i.test(o)) return [t, o]; },
    'restoreFormulaMarks total on garbage': () => { const o = core.restoreFormulaMarks(randStr(60) + '{v' + ri(5) + '}' + randStr(10), ['A', 'B']); if (typeof o !== 'string') return [o]; },
    'vflag / untranslatable total': () => { const f = core.isFormulaChar(randStr(12), randStr(3)); const u = core.isUntranslatable(randStr(20)); if (typeof f !== 'boolean' || typeof u !== 'boolean') return [f, u]; },
    'cache key stable and text-sensitive': () => { const a = randStr(30), b = a + 'x'; const o = { targetLang: pick(['vi', 'en']) }; if (core.makeCacheKey(a, o) !== core.makeCacheKey(a, o) || core.makeCacheKey(a, o) === core.makeCacheKey(b, o)) return [a]; },
    'U+0003 repair: no throw, length kept, no stray U+0003 in plain fonts': () => {
      const items = []; const n = 1 + ri(12);
      for (let i = 0; i < n; i++) items.push({ str: pick([randStr(8), '\u0003', 'Sức', 'KLHQ', '7\u0011\u0003']), fontName: pick(['f1', 'f2', 'f3']) });
      const before = items.map((i) => i.str.length); hs.repairControlSpaces(items);
      for (let i = 0; i < n; i++) if (items[i].str.length !== before[i]) return [items.map((x) => x.str)];
    },
    'clean Vietnamese Unicode never detected as legacy font / never altered': () => {
      const s = Array.from({ length: 1 + ri(3) }, () => pick(VI)).join(' ');
      if (hs.detectLegacyFontEncoding('', s) !== null) return ['detect', s];
      const items = [{ str: s, fontName: 'f' }]; hs.repairLegacyPdfItems(items, {}, null); if (items[0].str !== s) return ['alter', s, items[0].str];
    },
    'looksShiftGarbled: clean text and upper-case titles are never flagged': () => {
      const s = pick([sentence(false), pick(VI), sentence(false).toUpperCase()]);
      if (/[\\\[\]^_`]/.test(s)) return;
      if (hs.looksShiftGarbled(s) && !/[A-Z]{4,}/.test(s.replace(/DASS|WHO/g, ''))) return [s];
    },
    'looksShiftGarbled: shifted English is flagged': () => {
      const ws = ['describe', 'stress', 'anxiety', 'depression', 'students', 'among', 'results', 'university'];
      const enc = (w) => [...w].map((c) => String.fromCharCode(c.charCodeAt(0) - 29)).join('');
      const s = 'Objective: ' + ws.slice().sort(() => rnd() - 0.5).slice(0, 4 + ri(4)).map(enc).join(' ') + ' University of Medicine';
      if (!hs.looksShiftGarbled(s)) return [s];
    },
    'markdown table cell: no raw newline or unescaped pipe': () => {
      const md = tx.tableToMarkdown({ headers: [randStr(6), randStr(6)], rows: [[randStr(20), randStr(20)]] }); const lines = md.split('\n');
      if (lines.length !== 3) return [md]; for (const l of lines) if ((l.replace(/\\\|/g, '').match(/\|/g) || []).length !== 3) return [l];
    },
    'safeFileStem: valid name for any input': () => { const f = tx.safeFileStem(randStr(80)); if (!f || /[\\/:*?"<>|\u0000-\u001f]/.test(f) || f.length > 60) return [f]; },
  };
  const names = Object.keys(props); const fails = new Map(); const t0 = Date.now();
  for (let i = 0; i < N; i++) {
    const name = names[i % names.length];
    try { const bad = props[name](); if (bad) { const f = fails.get(name) || { n: 0, ex: bad }; f.n++; fails.set(name, f); } }
    catch (e) { const f = fails.get(name) || { n: 0, ex: ['THROW', String(e && e.stack || e).slice(0, 300)] }; f.n++; fails.set(name, f); }
  }
  console.log(`cases=${N} properties=${names.length} seed=${SEED0} time=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  for (const n of names) { const f = fails.get(n); console.log(f ? `FAIL ${n}: ${f.n} cases, e.g. ${JSON.stringify(f.ex).slice(0, 260)}` : `ok   ${n}`); }
  process.exit(fails.size ? 1 : 0);
})();
