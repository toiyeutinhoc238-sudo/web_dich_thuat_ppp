#!/usr/bin/env node
// Fault-injection evaluation of PPP Check (runQualityAudit): how many injected translation faults does it flag (recall),
// and how many clean, real translations does it flag (false alarms)?
//
//   node scripts/eval-ppp-check.js [cases=1000000] [--pairs=a.json,b.json] [--seed=1] [--show=8]
//
// A pairs file is a saved document ({sourceLang, targetLang, blocks:[{type, source, translated}]}). Without --pairs a small
// built-in English->Vietnamese pool is used. Faults are injected into the translation of a real pair; a fault counts as
// detected when PPP Check reports a NEW issue (of the matching kind) for that block that the clean pair did not have.
// This measures the structural checks only (lost numbers, citations, links, formulas, leaked placeholders, copies, loops,
// brackets, length). It cannot tell a fluent translation from a wrong one.
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const argv = process.argv.slice(2);
const flag = (n, d) => { const a = argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.slice(n.length + 3) : d; };
const N = Math.max(100, parseInt(argv.find((a) => /^\d+$/.test(a)), 10) || 1000000);
let seed = (parseInt(flag('seed', ''), 10) || Date.now()) >>> 0; const SEED0 = seed;
function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const SHOW = +flag('show', 8);

const BUILTIN = {
  sourceLang: 'en', targetLang: 'vi',
  blocks: [
    ['paragraph', 'Previous studies reported that 36.5% of the students had symptoms of stress [12], while anxiety was found in 24.1% [13, 14].', 'Các nghiên cứu trước đây báo cáo rằng 36,5% sinh viên có triệu chứng căng thẳng [12], trong khi lo âu được ghi nhận ở 24,1% [13, 14].'],
    ['paragraph', 'The model is defined by $y = \\alpha x + \\beta$ and trained for 120 epochs on the data from https://data.example.org/set1 (see also doi 10.1016/j.jcis.2020.01.001).', 'Mô hình được xác định bởi $y = \\alpha x + \\beta$ và được huấn luyện trong 120 epoch trên dữ liệu từ https://data.example.org/set1 (xem thêm doi 10.1016/j.jcis.2020.01.001).'],
    ['heading', '2.1. Study design and participants', '2.1. Thiết kế nghiên cứu và đối tượng tham gia'],
    ['paragraph', 'Samples were collected from 360 students of the University of Medicine in 2021-2022 using a self-completed questionnaire [3-5].', 'Mẫu được thu thập từ 360 sinh viên Trường Đại học Y trong năm học 2021-2022 bằng bảng câu hỏi tự điền [3-5].'],
    ['paragraph', 'Contact the corresponding author (e-mail: a.nguyen@hmu.edu.vn) for the full protocol, which includes 14 items and a pilot of 30 participants.', 'Liên hệ tác giả liên hệ (e-mail: a.nguyen@hmu.edu.vn) để có quy trình đầy đủ, gồm 14 mục và một nghiên cứu thử nghiệm trên 30 người tham gia.'],
    ['caption', 'Figure 3. Prevalence of depression by academic year (n = 360).', 'Hình 3. Tỷ lệ trầm cảm theo năm học (n = 360).']
  ].map(([type, source, translated]) => ({ type, source, translated }))
};

function loadPools() {
  const files = String(flag('pairs', '')).split(',').filter(Boolean);
  const pools = [];
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8')); const blocks = (Array.isArray(j) ? j : j.blocks || (j.doc && j.doc.blocks) || []);
      const sl = j.sourceLang || (j.doc && j.doc.sourceLang), tl = j.targetLang || (j.doc && j.doc.targetLang);
      if (!sl || !tl) { console.log('skip (no languages):', path.basename(f)); continue; }
      pools.push({ name: path.basename(f), sourceLang: sl, targetLang: tl, blocks });
    } catch (e) { console.log('skip', f, e.message); }
  }
  if (!pools.length) pools.push({ name: 'built-in', ...BUILTIN });
  return pools;
}

const PROSE = new Set(['paragraph', 'bullet', 'caption', 'heading', 'note-line', 'abstract']);
const CITE = /\[\d+(?:\s*[,\u2013\u2014-]\s*\d+)*\]/g;
const LINK = /https?:\/\/[^\s<>"'\]]+|\b10\.\d{4,9}\/[^\s<>"']+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const MATH = /\$[^$\n]{2,}\$/g;
const NUM = /\d+(?:[.,]\d+)*/g;
const citeNums = (t) => { const s = new Set(); for (const m of String(t).matchAll(/\[([\d\s,\u2013\u2014-]+)\]/g)) for (const x of m[1].match(/\d+/g) || []) s.add(x); return s; };
const wordsOf = (t) => (String(t).toLowerCase().match(/\p{L}{3,}/gu) || []);
const stripLinks = (t) => String(t).replace(/https?:\/\/\S+|\b10\.\d{4,9}\/\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ');
const balanced = (t) => { const x = String(t).replace(/[\uff08]/g, '(').replace(/[\uff09]/g, ')'); return (x.match(/\(/g) || []).length === (x.match(/\)/g) || []).length && (x.match(/\[/g) || []).length === (x.match(/\]/g) || []).length; };
let RX = null;

// Each fault: apply(src, trg, type) -> mutated translation, or null when it does not apply to this pair.
// truth(src, mut, type) -> true when the mutation really loses/damages something (so a miss counts against the check).
const FAULTS = {
  'drop-citation': { cats: ['Tr\u00edch d\u1eabn'], apply: (s, t) => { const m = [...t.matchAll(CITE)]; if (!m.length) return null; const x = pick(m); return t.slice(0, x.index) + t.slice(x.index + x[0].length); }, truth: (s, m) => [...citeNums(s)].some((n) => !citeNums(m).has(n)) },
  'alter-number': { cats: ['S\u1ed1 li\u1ec7u'], types: ['paragraph'], apply: (s, t) => { const m = [...t.matchAll(NUM)].filter((x) => x[0].replace(/\D/g, '').length >= 2 && s.includes(x[0])); if (!m.length) return null; const x = pick(m); const d = x[0].replace(/\d/, (c) => String((+c + 1 + ri(8)) % 10)); return t.slice(0, x.index) + d + t.slice(x.index + x[0].length); }, truth: () => true },
  'drop-number': { cats: ['S\u1ed1 li\u1ec7u'], types: ['paragraph'], apply: (s, t) => { const m = [...t.matchAll(NUM)].filter((x) => x[0].replace(/\D/g, '').length >= 2 && s.includes(x[0])); if (!m.length) return null; const x = pick(m); return t.slice(0, x.index) + t.slice(x.index + x[0].length); }, truth: () => true },
  'break-link': { cats: ['Li\u00ean k\u1ebft'], apply: (s, t) => { const m = [...t.matchAll(LINK)].filter((x) => s.includes(x[0].replace(/[.,;:)\]]+$/, ''))); if (!m.length) return null; const x = pick(m); const p = x.index + 4 + ri(Math.max(1, x[0].length - 5)); return t.slice(0, p) + (t[p] === 'x' ? 'y' : 'x') + t.slice(p + 1); }, truth: () => true },
  'leak-placeholder': { cats: ['K\u00fd hi\u1ec7u gi\u1eef ch\u1ed7'], apply: (s, t) => { const p = ri(t.length + 1); return t.slice(0, p) + pick(['\u27e6CITE_3\u27e7', '{v2}', '\u27e6MATH_1\u27e7', '{ v 0 }']) + t.slice(p); }, truth: (s) => !/\u27e6|\{\s*v\s*\d/.test(s) },
  'copy-source': { cats: ['Ch\u01b0a d\u1ecbch'], apply: (s) => s, truth: (s, m, ty, pool) => wordsOf(stripLinks(s)).length >= 4 && RX.looksLikeLanguage(s, pool.sourceLang) && !RX.looksLikeLanguage(s, pool.targetLang) },
  'empty': { cats: ['Ch\u01b0a d\u1ecbch'], apply: () => '', truth: (s, m, ty, pool) => /\p{L}{3,}/u.test(s) && !RX.looksLikeLanguage(s, pool.targetLang) },
  'repetition-loop': { cats: ['L\u1eb7p t\u1eeb'], apply: (s, t) => { const w = t.split(/\s+/).filter((x) => /\p{L}{2,}/u.test(x)); if (w.length < 4) return null; const one = rnd() < 0.5; const ph = one ? w[ri(w.length)] : w.slice(0, 2 + ri(3)).join(' '); return t + ' ' + Array(one ? 5 + ri(5) : 3 + ri(4)).fill(ph).join(' '); }, truth: () => true },
  'drop-formula': { cats: ['LaTeX Math'], apply: (s, t) => { const m = [...t.matchAll(MATH)]; if (!m.length) return null; const x = pick(m); return t.slice(0, x.index) + t.slice(x.index + x[0].length); }, truth: () => true },
  'drop-heading-number': { cats: ['\u0110\u00e1nh s\u1ed1 m\u1ee5c'], types: ['heading'], apply: (s, t) => { const m = /^\s*\d+(?:\.\d+)*[.)]?\s+/.exec(t); return m && /^\s*\d/.test(s) ? t.slice(m[0].length) : null; }, truth: () => true },
  'unbalance-bracket': { cats: ['D\u1ea5u ngo\u1eb7c'], apply: (s, t) => { if (s.length < 30 || !balanced(s) || !balanced(t)) return null; const k = []; for (let q = 0; q < t.length; q++) if (t[q] === ')' || t[q] === ']') k.push(q); if (!k.length) return null; const i = pick(k); return t.slice(0, i) + t.slice(i + 1); }, truth: () => true },
  'truncate-70%': { cats: ['Thi\u1ebfu \u00fd'], types: ['paragraph'], apply: (s, t) => { if (s.length < 90 || t.length < 60) return null; const cut = t.slice(0, Math.floor(t.length * (0.2 + rnd() * 0.15))); return cut.replace(/\s+\S*$/, ''); }, truth: () => true },
  'drop-sentence': { cats: ['Thi\u1ebfu \u00fd'], types: ['paragraph'], apply: (s, t) => { if (s.length < 150) return null; const sp = t.split(/(?<=[.!?\u3002])\s+/); if (sp.length < 4) return null; sp.splice(ri(sp.length), 1); return sp.join(' '); }, truth: (s, m, ty, pool, orig) => m.length < orig.length * 0.85 },
  'double-length': { cats: ['Tr\u00e0n b\u1ed1 c\u1ee5c'], types: ['paragraph'], apply: (s, t) => (s.length < 90 ? null : t + ' ' + t), truth: () => true }
};

(async () => {
  const root = path.join(__dirname, '..');
  const rx = await import(pathToFileURL(path.join(root, 'public/js/rosettex-pipeline.js')).href);
  RX = rx;
  const pools = loadPools();
  const clean = [];
  for (const p of pools) for (const b of p.blocks) {
    if (!PROSE.has(b.type) || typeof b.source !== 'string' || typeof b.translated !== 'string' || b.source.length < 25 || !b.translated.trim()) continue;
    clean.push({ pool: p, type: b.type, source: b.source, translated: b.translated });
  }
  if (!clean.length) { console.error('no usable pairs'); process.exit(2); }
  for (const p of pools) { const r = p.blocks.filter((b) => b.type === 'paragraph' && typeof b.source === 'string' && typeof b.translated === 'string' && b.source.length >= 90 && b.translated.trim()).map((b) => b.translated.length / b.source.length).sort((a, b) => a - b); p.typical = r.length >= 8 ? r[Math.floor((r.length - 1) / 2)] : 0; }
  const audit = (pool, type, source, translated) => rx.runQualityAudit({ sourceLang: pool.sourceLang, targetLang: pool.targetLang, typicalLengthRatio: pool.typical, blocks: [{ id: 'b', type, source, translated }] }, []);
  // 1. clean pairs: every issue reported is a false alarm unless the translation really is damaged
  const cleanIssues = new Map(); const cleanBy = new Map(); let flagged = 0;
  for (const c of clean) {
    const r = audit(c.pool, c.type, c.source, c.translated); c.base = new Set(r.issues.map((i) => i.category));
    if (r.issues.length) { flagged++; for (const i of r.issues) { cleanIssues.set(i.category, (cleanIssues.get(i.category) || 0) + 1); if (!cleanBy.has(i.category)) cleanBy.set(i.category, []); cleanBy.get(i.category).push({ pool: c.pool.name, msg: i.message.slice(0, 110), src: c.source.slice(0, 90) }); } }
  }
  console.log(`pairs ${clean.length} from ${pools.map((p) => p.name).join(', ')} | seed ${SEED0}`);
  console.log(`clean pairs flagged: ${flagged}/${clean.length} (${(100 * flagged / clean.length).toFixed(1)}%)  ${JSON.stringify([...cleanIssues.entries()])}`);
  for (const [cat, list] of cleanBy) for (const x of list.slice(0, SHOW > 3 ? 3 : SHOW)) console.log(`   [${cat}] ${x.pool}: ${x.msg} | src: ${x.src}`);

  // 2. injected faults
  const names = Object.keys(FAULTS); const stat = {}; for (const n of names) stat[n] = { tried: 0, na: 0, applied: 0, truth: 0, detected: 0, misses: [] };
  const t0 = Date.now(); let cases = 0, i = 0;
  while (cases < N && i < N * 20) {
    i++; const name = names[i % names.length]; const F = FAULTS[name]; const c = pick(clean); const st = stat[name];
    st.tried++;
    if (F.types && !F.types.includes(c.type)) { st.na++; continue; }
    const mut = F.apply(c.source, c.translated, c.type);
    if (mut == null || mut === c.translated && name !== 'copy-source') { st.na++; continue; }
    cases++; st.applied++;
    if (F.cats.some((k) => c.base.has(k)) || !F.truth(c.source, mut, c.type, c.pool, c.translated)) { st.na++; st.applied--; cases--; continue; }
    st.truth++;
    const r = audit(c.pool, c.type, c.source, mut);
    const hit = r.issues.some((x) => F.cats.includes(x.category) && !c.base.has(x.category));
    if (hit) st.detected++; else if (st.misses.length < SHOW) { let a = 0; while (a < mut.length && a < c.translated.length && mut[a] === c.translated[a]) a++; st.misses.push({ src: c.source.slice(0, 100), trg: '...' + String(mut).slice(Math.max(0, a - 40), a + 40) + '...   (was: ...' + c.translated.slice(Math.max(0, a - 40), a + 45) + '...)' }); }
  }
  console.log(`\ninjected faults: ${cases} cases in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log('fault                  applied   detected   recall');
  let totT = 0, totD = 0;
  for (const n of names) { const s = stat[n]; totT += s.truth; totD += s.detected; console.log(`${n.padEnd(22)} ${String(s.truth).padStart(7)}  ${String(s.detected).padStart(8)}   ${s.truth ? (100 * s.detected / s.truth).toFixed(1).padStart(5) + '%' : '  n/a'}`); }
  console.log(`${'ALL'.padEnd(22)} ${String(totT).padStart(7)}  ${String(totD).padStart(8)}   ${(100 * totD / Math.max(1, totT)).toFixed(1)}%`);
  for (const n of names) { const s = stat[n]; if (s.misses.length && s.detected < s.truth) { console.log(`\nmissed ${n}:`); for (const m of s.misses.slice(0, 3)) console.log(`   src: ${m.src}\n   trg: ${m.trg}`); } }
  process.exit(0);
})();
