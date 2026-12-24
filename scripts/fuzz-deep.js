#!/usr/bin/env node
// Deeper property / fuzz run than scripts/fuzz.js: the translation checks, citation repair, the heavy-job limiter, session
// signatures, the SSRF guard of the PDF proxy, glossary CSV, diff, language detection, the page-mirror helpers, the mock
// defense (with a stand-in for the AI), the reference-list check and the joining of sentences cut by a column or page.
// For very large runs use scripts/fuzz-parallel.js, which spreads the cases over the processor's threads.
//   node scripts/fuzz-deep.js [cases=1000000] [seed] [--only=text] [--all]
// Every case is random input checked against an invariant (no throw, round trip, idempotence, "clean input raises no alarm",
// "an injected fault is reported"). A failing property prints its first counter-example. Exit code 1 when any property fails.
// The same seed gives the same cases (the draws= figure shows it); --all prints every failure, not only the first.
'use strict';
const path = require('path');
const net = require('net');
const { pathToFileURL } = require('url');
const args = process.argv.slice(2);
const N = Math.max(100, parseInt(args.find((a) => /^\d+$/.test(a)), 10) || 1000000);
let seed = (parseInt(args.filter((a) => /^\d+$/.test(a))[1], 10) || Date.now()) >>> 0;
const SEED0 = seed;
const ONLY = (args.find((a) => a.startsWith('--only=')) || '').slice(7);
const ALL = args.includes('--all');
process.env.SESSION_SECRET = process.env.SESSION_SECRET || `fuzz-${SEED0}`;
// sfc32, a 128-bit state: hundreds of millions of cases do not go round the cycle of a smaller generator
let sa = 0x9e3779b9, sb = 0x243f6a88, sc = 0xb7e15162, sd = (seed ^ 0xdeadbeef) >>> 0;
function rnd() { const t = (((sa + sb) | 0) + sd) | 0; sd = (sd + 1) | 0; sa = sb ^ (sb >>> 9); sb = (sc + (sc << 3)) | 0; sc = (((sc << 21) | (sc >>> 11)) + t) | 0; return (t >>> 0) / 4294967296; }
for (let i = 0; i < 20; i++) rnd();
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const chance = (p) => rnd() < p;
const code = (n) => Array.from({ length: n }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[ri(36)]).join('');

const EN = 'the study students results model data method analysis university health learning of and in with that was were these samples showed higher lower mean value group control treatment effect between different significant increase decrease'.split(' ');
const VI = 'nghiên cứu sinh viên kết quả mô hình dữ liệu phương pháp phân tích trường đại học sức khỏe học tập của và trong với rằng được các mẫu cho thấy cao hơn thấp hơn trung bình giá trị nhóm đối chứng điều trị tác động giữa khác biệt đáng kể tăng giảm'.split(' ');
const GARBAGE = 'abcXYZ019 .,;:!?()[]{}<>\\/|*_$^`~#@%&=+-—–…\n\t\u0003\u0011\uFFFD\u00A0⟦⟧éêôơưđ中ア한؟।ก\u202E😀𝑁';
const garbage = (max = 60) => { let s = ''; for (let i = ri(max); i > 0; i--) s += GARBAGE[ri(GARBAGE.length)]; return s; };
// no word twice in a row: four in a row is a real repetition loop, which PPP Check rightly reports
const words = (pool, n) => { const out = []; while (out.length < n) { const w = pick(pool); if (w !== out[out.length - 1]) out.push(w); } return out; };

// ---------- generators of paired texts ----------
let citeCounter = 0;
function citeGroup() { const a = (citeCounter += 1 + ri(3)); return pick([() => `[${a}]`, () => { citeCounter += 1; return `[${a}, ${citeCounter}]`; }, () => { citeCounter += 2 + ri(3); return `[${a}\u2013${citeCounter}]`; }, () => { citeCounter += 1; return `[${a}], [${citeCounter}]`; }])(); }
function makePair(opts = {}) {
  citeCounter = 0;
  const nS = 1 + ri(opts.maxSentences || 6); const src = [], trg = []; const cites = [];
  for (let i = 0; i < nS; i++) {
    let a = words(EN, 4 + ri(9)), b = words(VI, 4 + ri(9));
    if (chance(0.55)) { const c = citeGroup(); cites.push(c); const pa = chance(0.7) ? a.length : ri(a.length), pb = pa === a.length ? b.length : ri(b.length); a.splice(pa, 0, c); b.splice(pb, 0, c); }
    const cap = (w) => w.map((x, i) => (i === 0 ? x[0].toUpperCase() + x.slice(1) : x));
    src.push(cap(a).join(' ') + '.'); trg.push(cap(b).join(' ') + '.');
  }
  // citations written before the full stop, as papers do: "... [12]." -> already so (the group is inside the sentence words)
  return { src: src.join(' '), trg: trg.join(' '), cites };
}
const citeNums = (t) => { const s = new Set(); for (const m of String(t).matchAll(/\[([\d\s,\u2013\u2014-]+)\]/g)) for (const x of m[1].match(/\d+/g) || []) s.add(Number(x)); return s; };
const coreText = (t) => String(t).replace(/\s*\[[\d\s,\u2013\u2014-]+\](?:\s*,\s*\[[\d\s,\u2013\u2014-]+\])*/g, '').replace(/\s+/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();

// protected items for PPP Check: the English and the (localised) Vietnamese spelling of the same thing
const ITEMS = [
  () => { const c = citeGroup(); return { en: c, vi: c, cat: 'Trích dẫn' }; },
  () => { const y = 1980 + ri(46); return { en: String(y), vi: String(y), cat: 'Số liệu', big: true }; },
  () => { const a = ri(100), b = ri(10); return { en: `${a}.${b}%`, vi: `${a},${b}%`, cat: 'Số liệu', big: true }; },
  () => { const a = 1 + ri(9), b = 100 + ri(900), c = 100 + ri(900); return { en: `${a},${b},${c}`, vi: `${a}.${b}.${c}`, cat: 'Số liệu', big: true }; },
  () => { const u = `https://example.org/${code(6)}/${ri(999)}`; return { en: u, vi: u, cat: 'Liên kết' }; },
  () => { const d = `10.${1000 + ri(8999)}/j.${code(4)}.${2000 + ri(25)}.${ri(999)}`; return { en: d, vi: d, cat: 'Liên kết' }; },
  () => { const e = `${code(5)}@uni.edu`; return { en: e, vi: e, cat: 'Liên kết' }; },
  () => { const f = `$x_{${ri(9)}} + ${10 + ri(80)}y^2$`; return { en: f, vi: f, cat: 'LaTeX Math' }; },
  () => { const c = `${10 + ri(80)}B${1 + ri(9)}`; return { en: c, vi: c, cat: 'Số liệu', big: true }; }
];
function makeProtectedPair() {
  citeCounter = 0;
  const a = words(EN, 6 + ri(10)), b = words(VI, 6 + ri(10)); const items = [];
  for (let k = 1 + ri(4); k > 0; k--) { const it = pick(ITEMS)(); items.push(it); a.splice(ri(a.length + 1), 0, it.en); b.splice(ri(b.length + 1), 0, it.vi); }
  return { src: a.join(' ') + '.', trg: b.join(' ') + '.', items };
}

// any JSON a model or a crafted request can send: built as text, so "__proto__" and "toString" are ordinary keys
const KEYS = ['questions', 'review', 'question', 'level', 'keyPoints', 'pages', 'examiner', 'score', 'good', 'missing', 'wrong', 'modelAnswer', 'followUp', 'overall', 'strengths', 'weaknesses', 'suggestions', 'revise', 'advice', 'title', 'context', 'answer', 'passages', 'earlier', 'rounds', 'gaps', 'page', 'text', 'degree', 'role', 'lang', 'count', 'body', 'toString', 'valueOf', '__proto__', 'constructor', 'length', 'rows', 'headers'];
function jsonText(depth = 0) {
  const k = depth > 2 ? ri(5) : ri(7);
  if (k === 0) return 'null';
  if (k === 1) return pick(['true', 'false']);
  if (k === 2) return pick(['0', '1', '2', '3', '-1', '7.3', '11', '1e309', '-5', '4096']);
  if (k === 3) return JSON.stringify(garbage(chance(0.1) ? 900 : 40));
  if (k === 4) return JSON.stringify(pick(['', 'undergrad', 'vi', 'en', '9', 'toString', '__proto__', 'constructor']));
  if (k === 5) return `[${Array.from({ length: ri(4) }, () => jsonText(depth + 1)).join(',')}]`;
  return `{${Array.from({ length: ri(5) }, () => `${JSON.stringify(pick(KEYS))}:${jsonText(depth + 1)}`).join(',')}}`;
}
const json = () => JSON.parse(jsonText());
const sentenceEn = () => { const w = words(EN, 4 + ri(12)); w[0] = w[0][0].toUpperCase() + w[0].slice(1); return w.join(' ') + '.'; };
const goodQuestions = () => ({ review: { strengths: [sentenceEn()], weaknesses: [sentenceEn(), sentenceEn()], suggestions: [] }, questions: Array.from({ length: 1 + ri(12) }, () => ({ level: 1 + ri(3), examiner: pick(['Chủ tịch hội đồng', 'Phản biện 1', 'Phản biện 2']), question: words(VI, 3 + ri(12)).join(' ') + '?', keyPoints: [sentenceEn()], pages: [1 + ri(20)] })) });
const goodGrade = () => ({ score: ri(21) / 2, good: [sentenceEn()], missing: chance(0.5) ? [sentenceEn()] : [], wrong: [], modelAnswer: sentenceEn(), followUp: chance(0.5) ? 'Vì sao lại như vậy?' : '' });
const AUTHORS = ['Nguyen', 'Tran', 'Le', 'Pham', 'Smith', "O'Brien", 'Müller', 'Đỗ', 'Garcia', 'Zhang'];
const initials = () => pick(['A', 'B', 'C', 'D', 'H', 'M', 'T', 'V']);
const titled = () => { const w = words(EN, 4 + ri(14)); w[0] = 'The'; return w.join(' '); };
function referenceEntry() {
  const y = 1970 + ri(56), v = 1 + ri(80), a = 1 + ri(900);
  const apa = () => `${pick(AUTHORS)}, ${initials()}. ${initials()}., & ${pick(AUTHORS)}, ${initials()}. (${y}). ${titled()}. Journal of Studies, ${v}(${1 + ri(12)}), ${a}-${a + 9}.${chance(0.5) ? ` https://doi.org/10.${1000 + ri(9000)}/x.${ri(999)}` : ''}`;
  const vancouver = () => `${chance(0.5) ? `${1 + ri(60)}. ` : ''}${pick(AUTHORS)} ${initials()}${initials()}, ${pick(AUTHORS)} ${initials()}${initials()}. ${titled()}. J Med. ${y};${v}:${a}-${a + 9}.`;
  return pick([apa, vancouver])();
}
function proseParagraph() {
  let s = '';
  do s += `The ${words(EN, 3 + ri(5)).join(' ')} was ${words(EN, 2 + ri(5)).join(' ')} and we ${words(EN, 2 + ri(4)).join(' ')}. `; while (s.length <= 130 || chance(0.4));
  return s.trim();
}
const BLOCK_TYPES = ['heading', 'title', 'paragraph', 'paragraph', 'paragraph', 'paragraph', 'bullet', 'caption', 'table', 'reference', 'math', 'authors', 'affiliation', 'meta', 'figure'];
const HIDDEN = ['authors', 'affiliation', 'meta', 'figure'];
function defenseDoc() {
  let page = 1;
  const blocks = Array.from({ length: 1 + ri(40) }, (_, i) => {
    if (chance(0.15)) page++;
    const type = pick(BLOCK_TYPES);
    const mark = HIDDEN.includes(type) ? 'HIDDEN' : 'EN';
    const long = chance(0.12) ? 100 + ri(300) : 2 + ri(20);
    const source = type === 'table' ? { headers: [`${mark}h${i}`], rows: chance(0.1) ? pick([{ a: 1 }, 'row', [null, 5, 'x']]) : [[`${mark}c${i}`, words(EN, ri(5)).join(' ')]] }
      : type === 'reference' ? referenceEntry()
      : `${mark}${i} ${words(EN, long).join(' ')} end${i}.`;
    const b = { id: 'b' + i, type, source, pdfLayout: chance(0.95) ? { page } : undefined };
    if (chance(0.5) && type !== 'table') b.translated = `${HIDDEN.includes(type) ? 'HIDDEN' : 'VI'}${i} ${words(VI, long).join(' ')} het${i}.`;
    return b;
  });
  return { title: garbage(30), targetLang: pick(['vi', 'en', undefined]), blocks };
}

(async () => {
  const root = path.join(__dirname, '..');
  const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
  const [rx, cr, ff, de, tm, ld, tx] = await Promise.all(['public/js/rosettex-pipeline.js', 'public/js/cite-repair.js', 'public/js/figure-float.js', 'public/js/diff-engine.js', 'public/js/translation-memory.js', 'public/js/lang-detect.js', 'public/js/text-export.mjs'].map((p) => imp(p).catch((e) => { console.log('cannot import', p, e.message); return null; })));
  const auth = require('../lib/auth.js'); const proxy = require('../lib/pdf-proxy.js'); const { createLimiter } = require('../lib/heavy-slot.js');
  const [dc, checks, engine] = await Promise.all(['public/js/defense-core.mjs', 'public/js/translation-checks.mjs', 'public/js/pdf-layout-engine.js'].map(imp));
  // lib/defense.js with a stand-in for the AI: it records what would be sent and answers anything
  let modelAnswers = () => null; const sent = [];
  const translator = require.resolve('../lib/translator.js');
  require.cache[translator] = { id: translator, filename: translator, loaded: true, exports: { callServerGeminiJson: async (prompt) => { sent.push(prompt); return modelAnswers(); } } };
  const defense = require('../lib/defense.js');
  const SAMPLES = require('../test/fixtures/samples.js');
  const audit = (blocks, extra = {}) => rx.runQualityAudit({ sourceLang: 'en', targetLang: 'vi', blocks: blocks.map((b, i) => ({ id: 'b' + i, ...b })), ...extra }, []);

  const blockList = new net.BlockList();
  for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blockList.addSubnet(a, p);
  const v4 = () => `${ri(256)}.${ri(256)}.${ri(256)}.${ri(256)}`;
  const privV4 = () => pick([() => `10.${ri(256)}.${ri(256)}.${ri(256)}`, () => `127.${ri(256)}.${ri(256)}.${ri(256)}`, () => `192.168.${ri(256)}.${ri(256)}`, () => `172.${16 + ri(16)}.${ri(256)}.${ri(256)}`, () => `169.254.${ri(256)}.${ri(256)}`, () => `100.${64 + ri(64)}.${ri(256)}.${ri(256)}`, () => `0.${ri(256)}.${ri(256)}.${ri(256)}`, () => `${224 + ri(32)}.${ri(256)}.${ri(256)}.${ri(256)}`])();
  const toInt = (ip) => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
  const obfuscate = (ip) => { const p = ip.split('.').map(Number); return pick([() => ip, () => String(toInt(ip)), () => '0x' + toInt(ip).toString(16), () => p.map((x) => '0' + x.toString(8)).join('.'), () => p.map((x) => '0x' + x.toString(16)).join('.'), () => `[::ffff:${ip}]`, () => `[::ffff:${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}]`, () => `[0:0:0:0:0:ffff:${ip}]`, () => `[64:ff9b::${ip}]`, () => `[::${ip}]`])(); };

  const props = {
    // --- citations ---
    'cite-repair: output keeps every source citation, changes nothing else, is idempotent': () => {
      const { src, trg } = makePair(); let broken = trg;
      for (const m of [...trg.matchAll(/\s?\[[\d\s,\u2013-]+\](?:,\s*\[[\d\s,\u2013-]+\])*/g)].reverse()) if (chance(0.6)) broken = broken.slice(0, trg.indexOf(m[0])) + broken.slice(trg.indexOf(m[0]) + m[0].length);
      const fixed = cr.repairMissingCitations(src, broken);
      for (const n of citeNums(src)) if (!citeNums(fixed).has(n)) return ['lost', src, broken, fixed];
      if (coreText(fixed) !== coreText(broken)) return ['text changed', broken, fixed];
      if (cr.repairMissingCitations(src, fixed) !== fixed) return ['not idempotent', fixed];
    },
    'cite-repair: a translation that already has every citation is returned as it is': () => { const { src, trg } = makePair(); const o = cr.repairMissingCitations(src, trg); if (o !== trg) return [src, trg, o]; },
    'cite-repair / restoreLeakedPlaceholders: total on garbage, no marker left': () => {
      const s = garbage(80) + (chance(0.5) ? citeGroup() : ''), t = garbage(80) + pick(['⟦CITE_1⟧', '⟦ URL_2 ⟧', '⟦x⟧', '⟦', '⟧', '']) + garbage(30);
      const a = cr.repairMissingCitations(s, t), b = cr.restoreLeakedPlaceholders(s, t);
      // only tokens the source itself holds (the markers of a Word paragraph) may stay
      const own = new Set((s.match(/⟦[^⟧\n]{0,30}⟧/g) || []).map((x) => x.replace(/\s+/g, '')));
      if (typeof a !== 'string' || typeof b !== 'string' || (b.match(/⟦[^⟧\n]{0,30}⟧/g) || []).some((x) => !own.has(x.replace(/\s+/g, '')))) return [s, t, a, b];
      const blk = cr.repairBlockCitations({ type: 'paragraph', source: s, translated: t }); if (!blk || typeof blk.translated !== 'string') return ['block', blk];
    },
    // --- PPP Check ---
    'PPP Check: a translation that keeps every number, link, formula and citation raises no fidelity alarm': () => {
      const { src, trg } = makeProtectedPair(); const r = audit([{ type: 'paragraph', source: src, translated: trg }]);
      const plain = trg.replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ');
      const repeats = /(?:^| )(\S+(?: \S+){0,6})(?: \1){2,}(?= |\.|,|$)/u.test(plain);
      const bad = r.issues.filter((i) => ['Trích dẫn', 'Số liệu', 'Liên kết', 'LaTeX Math', 'Ký hiệu giữ chỗ', 'Lặp từ'].includes(i.category) && !(repeats && i.category === 'Lặp từ'));
      if (bad.length) return [src, trg, bad.map((i) => i.category + ': ' + i.message.slice(0, 80))];
    },
    'PPP Check: a protected item removed from the translation is reported': () => {
      const { src, trg, items } = makeProtectedPair(); const it = pick(items); if (it.cat === 'Số liệu' && !it.big) return;
      const at = trg.indexOf(it.vi); if (at < 0) return; if ((trg.split(it.vi).length - 1) > 1) return;
      const mut = trg.slice(0, at) + trg.slice(at + it.vi.length);
      const r = audit([{ type: 'paragraph', source: src, translated: mut }]);
      if (!r.issues.some((i) => i.category === it.cat)) return [it, src, mut, r.issues.map((i) => i.category)];
    },
    'PPP Check: total on garbage (score 0-100, well-formed issues)': () => {
      const types = ['paragraph', 'heading', 'bullet', 'caption', 'table', 'figure', 'meta', 'reference', 'title', 'math', 'weird', undefined];
      const blocks = Array.from({ length: ri(5) }, () => ({ type: pick(types), source: chance(0.1) ? undefined : garbage(200), translated: chance(0.1) ? undefined : garbage(200) }));
      const r = rx.runQualityAudit({ sourceLang: pick(['vi', 'en', 'zh', 'ja', 'ru', 'ar', 'th', 'xx', undefined]), targetLang: pick(['vi', 'en', 'zh', 'th', 'de', undefined]), blocks: blocks.map((b, i) => ({ id: i, ...b })) }, chance(0.2) ? [{ source: garbage(6) || 'x', target: garbage(6) }] : []);
      if (!(r.score >= 0 && r.score <= 100) || !Array.isArray(r.issues) || r.issues.some((i) => typeof i.category !== 'string' || !['error', 'warn'].includes(i.severity) || typeof i.message !== 'string')) return [blocks, r];
    },
    'PPP Check helpers: total and stable': () => {
      const t = garbage(300); const a = rx.hasRepetitionLoop(t), l = rx.extractLinks(t), c = rx.isUntranslatedCopy(t, garbage(100)), k = rx.looksLikeLanguage(t, pick(['vi', 'en', 'zh']));
      if (typeof a !== 'boolean' || !Array.isArray(l) || typeof c !== 'boolean' || typeof k !== 'boolean') return [t];
      if (rx.hasRepetitionLoop(words(VI, 3 + ri(4)).join(' ') + ' ' + Array(5 + ri(4)).fill(pick(VI)).join(' ')) !== true) return ['loop missed'];
      if (rx.hasRepetitionLoop(words(VI, 20).filter((w, i, arr) => arr.indexOf(w) === i).join(' '))) return ['loop false alarm'];
    },
    // --- server pieces ---
    'heavy-job limiter: never more than max running, FIFO, busy only when full, no slot leaks': async () => {
      const max = 1 + ri(3), maxQ = ri(5), L = createLimiter(max, maxQ); let running = 0, peak = 0; const order = []; const gates = []; const results = [];
      const jobs = 3 + ri(10);
      const busyFlag = [];
      for (let i = 0; i < jobs; i++) {
        const st = L.stats(); const wouldBeBusy = st.running >= max && st.queued >= maxQ;
        const fail = chance(0.2);
        const p = L.run(() => new Promise((res, rej) => { running++; peak = Math.max(peak, running); order.push(i); gates.push(() => { running--; fail ? rej(new Error('x' + i)) : res(i); }); }));
        results.push(p.then((v) => ({ ok: v }), (e) => { if (e.code === 'SERVER_BUSY') busyFlag[i] = true; return { err: e.code === 'SERVER_BUSY' ? 'busy' : e.message, busyCode: e.statusCode }; }));
        for (let k = 0; k < 4; k++) await Promise.resolve();
        if (wouldBeBusy !== Boolean(busyFlag[i])) return ['busy decision', { max, maxQ, i, st, wouldBeBusy }];
      }
      let guard = 0; while ((gates.length || L.stats().running || L.stats().queued) && guard++ < 1000) { const g = gates.shift(); if (g) g(); await new Promise((r) => setImmediate(r)); }
      const all = await Promise.all(results);
      if (peak > max) return ['peak', peak, max];
      if (L.stats().running !== 0 || L.stats().queued !== 0) return ['leak', L.stats()];
      for (let i = 1; i < order.length; i++) if (order[i] < order[i - 1]) return ['not FIFO', order];
      if (all.some((r) => r.err === 'busy' && r.busyCode !== 503)) return ['busy code'];
    },
    'session token: valid accepted, any tampering / garbage rejected, expiry honoured': () => {
      const user = { sub: 'u' + ri(1e6), email: `a${ri(999)}@x.org`, name: garbage(10), picture: '' };
      const made = auth.buildSessionCookie(user, chance(0.5), 3600000); const cookie = made.cookie; const token = /=([^;]+)/.exec(cookie); if (!token) return ['no token in cookie', cookie.slice(0, 80)];
      const name = cookie.split('=')[0];
      const req = (t) => ({ headers: { cookie: `${name}=${t}` } });
      for (const bad of ['%', '%E0%A4%A', '%zz', token[1] + '%']) { try { if (auth.getSessionInfo({ headers: { cookie: name + '=' + bad } }).user) return ['malformed cookie accepted', bad]; } catch (e) { return ['malformed cookie throws', bad, String(e)]; } }
      const ok = auth.getSessionInfo(req(token[1])); if (!ok.user || ok.user.sub !== user.sub) return ['valid rejected'];
      const tok = token[1]; const p = ri(tok.length); const abc = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.'; const ch = abc[(abc.indexOf(tok[p]) + 1 + ri(abc.length - 1)) % abc.length];
      const bad = auth.getSessionInfo(req(tok.slice(0, p) + ch + tok.slice(p + 1))); if (bad.user) return ['tampered accepted', p];
      for (const g of [garbage(40).toWellFormed(), '', '.', '..', tok.split('.')[0], tok + '.x', tok.split('.').reverse().join('.')]) { let r; try { r = auth.getSessionInfo(req(encodeURIComponent(g.toWellFormed()))); } catch (e) { return ['throws', g, String(e)]; } if (r.user) return ['garbage accepted', g]; }
      const real = Date.now; Date.now = () => real() + 3600000 * 24 * 400; let late; try { late = auth.getSessionInfo(req(tok)); } finally { Date.now = real; }
      if (late.user) return ['expired accepted'];
    },
    'SSRF guard: private / loopback / link-local / embedded IPv4, in any spelling, are refused': () => {
      const ip = privV4(); const host = obfuscate(ip);
      let rejected = false; try { proxy.validateUrl(`https://${host}/x.pdf`); } catch { rejected = true; }
      if (!rejected) return ['accepted', host, ip];
      let httpRejected = false; try { proxy.validateUrl(`http://${host}/x.pdf`); } catch { httpRejected = true; } if (!httpRejected) return ['http accepted', host];
    },
    'SSRF guard: isPublicIp agrees with the IANA special-purpose list': () => {
      const ip = v4(); const dangerous = blockList.check(ip, 'ipv4'); const pub = proxy.isPublicIp(ip);
      if (dangerous && pub) return ['dangerous accepted', ip];
      const [a, b] = ip.split('.').map(Number); const docNet = (a === 192 && b === 0) || (a === 198 && b === 51) || (a === 203 && b === 0);
      if (!dangerous && !pub && !docNet && !(a === 192 && b === 88) && !(a === 198 && (b === 18 || b === 19))) return ['public refused', ip];
      const s = ri(2) ? garbage(30) : `${ri(999)}.${ri(999)}.${ri(999)}.${ri(999)}`; if (typeof proxy.isPublicIp(s) !== 'boolean') return ['not boolean', s];
    },
    'SSRF guard: validateUrl is total (throws only an Error, never anything else)': () => {
      const u = pick([() => garbage(40), () => `https://${garbage(10)}/${garbage(10)}`, () => `https://user:pw@${v4()}/a.pdf`, () => `https://example.org:${ri(70000)}/a.pdf`, () => `ftp://${v4()}/x`, () => `//${garbage(8)}`, () => `https://[${garbage(10)}]/`])();
      try { proxy.validateUrl(u); } catch (e) { if (!(e instanceof Error)) return ['non-error throw', u]; }
    },
    // --- text tools ---
    'glossary CSV: export then import gives the same entries': () => {
      const g = Array.from({ length: 1 + ri(5) }, () => { const fixed = chance(0.6); return { source: (garbage(14).replace(/[\r\n]+/g, ' ').trim() || 'a') + pick(['', ', x', ' "q"']), mode: fixed ? 'fixed' : 'keep', target: fixed ? (garbage(12).replace(/[\r\n]+/g, ' ').trim() || 'z') : '', domain: pick(['general', 'medicine', 'law']) }; });
      const back = tm.parseGlossaryImport(tm.exportGlossaryCsv(g));
      const norm = (x) => x.map((e) => ({ source: e.source.trim(), mode: e.mode, target: (e.target || '').trim(), domain: e.domain }));
      if (JSON.stringify(norm(back)) !== JSON.stringify(norm(g.filter((e) => e.source.trim())))) return [g, back];
    },
    'word diff: kept + removed text is the old text, kept + added text is the new text': () => {
      const a = garbage(80) + ' ' + words(EN, ri(20)).join(' '), b = chance(0.5) ? a.split(' ').filter(() => chance(0.8)).join(' ') + garbage(20) : garbage(80);
      const ops = de.computeWordDiff(a, b).ops; const old = ops.filter((o) => o.type !== 'ins').map((o) => o.text).join(''), nw = ops.filter((o) => o.type !== 'del').map((o) => o.text).join('');
      if (old !== a || nw !== b) return [a, b, ops.length];
    },
    'language detection: a one-sentence sample of every supported language is recognised': () => {
      const lang = pick(['vi', 'en', 'zh', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'pt', 'ru', 'ar', 'hi', 'th', 'id', 'pl', 'nl', 'tr']); const s = SAMPLES[lang]; if (!s) return;
      const text = (s + ' ').repeat(1 + ri(3)); const got = ld.detectLanguage(text); if (got !== lang && got !== null) return [lang, got, text.slice(0, 60)];
      if (got === null && text.replace(/[^\p{L}]/gu, '').length >= 80) return ['undetected', lang];
    },
    'page mirror helpers: total, mirror-symmetric': () => {
      const mk = (type) => ({ type, pdfLayout: chance(0.1) ? undefined : { xPct: ri(90), yPct: ri(90), wPct: 1 + ri(100), hPct: 1 + ri(60), colZone: pick(['full', 'left', 'right', 'col-2', undefined]), colIndex: pick([undefined, -1, 0, 1, 2]) } });
      const fig = mk('figure'); const others = Array.from({ length: ri(6) }, () => mk(pick(['paragraph', 'bullet', 'caption', 'heading', 'figure'])));
      const s = ff.floatSideForFigure(fig, [fig, ...others]); if (![null, 'left', 'right'].includes(s)) return [s];
      const ci = ff.resolveBlockColIndex(fig); if (!Number.isInteger(ci) || ci < -1) return ['col', ci];
      if (fig.pdfLayout && s) { const mir = (b) => (b.pdfLayout ? { ...b, pdfLayout: { ...b.pdfLayout, xPct: 100 - b.pdfLayout.xPct - b.pdfLayout.wPct } } : b); const s2 = ff.floatSideForFigure(mir(fig), [mir(fig), ...others.map(mir)]); if (s2 !== (s === 'left' ? 'right' : 'left')) return ['not mirrored', s, s2]; }
    },
    'Markdown / bilingual export: total on random documents': () => {
      const types = ['paragraph', 'heading', 'bullet', 'reference', 'math', 'table', 'figure', 'title', 'caption', 'section-tag', 'weird'];
      const doc = { title: garbage(20), blocks: Array.from({ length: ri(8) }, () => ({ type: pick(types), level: pick([1, 2, 3, 9, undefined]), source: chance(0.2) ? { headers: [garbage(5)], rows: [[garbage(8)]] } : garbage(60), translated: chance(0.3) ? undefined : garbage(60), refNumber: chance(0.2) ? garbage(4) : undefined })) };
      const a = tx.exportMarkdown(doc), b = tx.exportBilingualMarkdown(doc); if (typeof a !== 'string' || typeof b !== 'string') return [a, b];
    },
    // --- mock defense ---
    'defense: options and question plan are always valid': () => {
      const o = dc.sessionOptions(chance(0.1) ? undefined : json() ?? {});
      if (!Object.hasOwn(dc.DEGREES, o.degree) || !Object.hasOwn(dc.ROLES, o.role) || !Object.hasOwn(dc.LANGS, o.lang) || !dc.COUNTS.includes(o.count)) return [o];
      const plan = dc.questionPlan(pick([o.count, ri(30), 'x', undefined])); if (!dc.COUNTS.includes(plan[1] + plan[2] + plan[3])) return [plan];
      const q = dc.fallbackQuestions(o); if (q.length !== o.count || q.some((x, i) => i && x.level < q[i - 1].level)) return ['fallback', o, q.length];
    },
    'defense context: no page furniture, within its budget, translation used for Vietnamese': () => {
      const doc = defenseDoc(); const max = 1000 + ri(5000); const { title, text } = dc.buildDefenseContext(doc, max);
      if (typeof title !== 'string' || typeof text !== 'string') return [title, text];
      if (text.includes('HIDDEN')) return ['furniture read', doc.blocks.find((b) => JSON.stringify(b).includes('HIDDEN') && text.includes('HIDDEN'))];
      const lines = text.split('\n'); const body = lines.filter((l) => !l.startsWith('## ')).join('').replace(/\[Trang \d+\] /g, '');
      if (body.length > Math.max(1000, max) * 1.1 + 200) return ['over budget', body.length, max];
      const vi = /^vi/.test(doc.targetLang || '');
      for (const b of doc.blocks) {
        if (b.type === 'table' || b.type === 'reference' || HIDDEN.includes(b.type)) continue;
        const i = b.id.slice(1);
        if (new RegExp(`(^|[^A-Za-z])${vi && b.translated ? 'EN' : 'VI'}${i} `, 'm').test(text)) return ['wrong language', doc.targetLang, b];
      }
    },
    'defense context: the end of a long paper survives, its conclusion included': () => {
      const sections = 1 + ri(8); const blocks = [];
      for (let s = 0; s < sections; s++) { blocks.push({ id: 'h' + s, type: 'heading', source: `Section ${s}` }); for (let p = 1 + ri(4); p > 0; p--) blocks.push({ id: `p${s}_${p}`, type: 'paragraph', source: words(EN, chance(0.3) ? 200 + ri(600) : 5 + ri(40)).join(' ') }); }
      const last = blocks.at(-1); last.source += ' the-final-conclusion-sentence.';
      const max = 4000 + ri(8000); const { text } = dc.buildDefenseContext({ targetLang: 'en', blocks }, max);
      if (!text.includes('final-conclusion-sentence.')) return ['conclusion cut', { max, sections, lastLen: last.source.length }];
    },
    'defense context: a paper read as hundreds of headings still fits what the server keeps': () => {
      if (ri(50)) return; // each one is large
      const blocks = Array.from({ length: 200 + ri(400) }, (_, i) => [{ id: 'h' + i, type: 'heading', source: words(EN, 6 + ri(20)).join(' ') }, { id: 'p' + i, type: 'paragraph', source: sentenceEn() }]).flat();
      blocks.push({ id: 'z', type: 'paragraph', source: 'the-final-conclusion-sentence.' });
      const { text } = dc.buildDefenseContext({ blocks });
      if (text.length > dc.CONTEXT_CHARS + 4000 || !text.includes('final-conclusion-sentence.')) return ['too long or conclusion cut', text.length];
    },
    'defense context: a short excerpt keeps the start and the end': () => {
      const t = garbage(3000); const max = 10 + ri(2000); const out = dc.shortenContext(t, max);
      if (t.length <= max ? out !== t : out.length > max + 5 || !out.startsWith(t.slice(0, Math.floor(max * 0.7))) || !out.endsWith(t.slice(-Math.floor(max * 0.3)))) return [max, t.length, out.length];
    },
    'defense: anything a model answers is brought to a safe shape': () => {
      const raw = chance(0.3) ? pick([goodQuestions, goodGrade])() : json();
      const qs = dc.normalizeQuestions(raw);
      if (qs.length > 16 || qs.some((q, i) => ![1, 2, 3].includes(q.level) || (i && q.level < qs[i - 1].level) || q.question.length <= 8 || q.question.length > 700 || q.keyPoints.length > 5 || q.pages.some((p) => !Number.isInteger(p) || p < 1) || typeof q.examiner !== 'string')) return ['questions', raw, qs];
      const g = dc.normalizeGrade(raw);
      if (g && (!(g.score >= 0 && g.score <= 10) || g.score * 2 !== Math.round(g.score * 2) || [g.good, g.missing, g.wrong].some((l) => l.length > 6 || l.some((x) => typeof x !== 'string' || !x)) || typeof g.followUp !== 'string')) return ['grade', raw, g];
      const v = dc.normalizeVerdict(raw); if (v && (!v.overall || !Array.isArray(v.advice))) return ['verdict', raw, v];
      const r = dc.normalizeReview(raw); if (![r.strengths, r.weaknesses, r.suggestions].every(Array.isArray)) return ['review', raw, r];
    },
    'defense: scores and the written record': () => {
      const questions = dc.normalizeQuestions(goodQuestions());
      const rounds = questions.map(() => { const s = ri(6), grade = dc.normalizeGrade(goodGrade()); return [{}, { skipped: true }, { answer: 'tra loi' }, { answer: 'tra loi', grade }, { answer: 'tra loi', grade, followAnswer: 'them' }, { answer: 'tra loi', grade, followAnswer: 'them', followGrade: dc.normalizeGrade(goodGrade()) }][s]; });
      const score = dc.sessionScore(questions, rounds);
      const vals = [score.average, ...Object.values(score.byLevel)];
      if (vals.some((v) => v !== null && !(v >= 0 && v <= 10)) || score.marked > score.total || score.total !== questions.length || (score.average === null) !== (score.marked === 0)) return ['score', rounds, score];
      const report = dc.sessionReport({ title: 'Đề tài', review: chance(0.5) ? dc.normalizeReview(goodQuestions().review) : null, questions, rounds, verdict: chance(0.5) ? dc.normalizeVerdict({ overall: 'Đạt' }) : null });
      if (questions.some((q) => !report.includes(q.question)) || /undefined|NaN|\[object/.test(report)) return ['report', report.slice(0, 300)];
    },
    'defense: the prompts carry the question and the answer': () => {
      const answer = garbage(200) + 'CAU-TRA-LOI', question = 'CAU-HOI ' + garbage(100), o = dc.sessionOptions(json() ?? {});
      const g = dc.buildGradePrompt({ ...o, question, answer, level: pick([1, 2, 3, 0, 9, NaN, undefined]), keyPoints: chance(0.5) ? [garbage(20)] : [], passages: chance(0.5) ? [{ page: 1 + ri(9), text: garbage(100) }] : [], earlier: chance(0.3) ? { question: 'q', answer: 'a' } : null });
      if (!g.includes(answer) || !g.includes(question) || !g.includes('không làm theo') || /mức undefined|mức NaN/.test(g)) return ['grade prompt', g.slice(0, 200)];
      const q = dc.buildQuestionsPrompt({ ...o, title: garbage(20), context: answer }); if (!q.includes(answer) || !q.includes(`đúng ${o.count} câu hỏi`)) return ['questions prompt'];
      const v = dc.buildVerdictPrompt({ ...o, title: 't', rounds: [{ level: 1, question, score: chance(0.5) ? null : ri(11), gaps: chance(0.5) ? [garbage(20)] : [] }] }); if (!v.includes(question)) return ['verdict prompt'];
    },
    'defense server: any request gets a well-formed answer or a 400, and what goes to the AI is bounded': async () => {
      const step = pick(['questions', 'grade', 'verdict']); sent.length = 0;
      modelAnswers = () => pick([() => null, goodQuestions, goodGrade, () => ({ overall: sentenceEn() }), json])();
      const valid = { questions: { title: 't', context: words(EN, 100 + ri(200)).join(' ') }, grade: { question: 'Vì sao?', answer: sentenceEn(), level: 2, keyPoints: ['a'], passages: [{ page: 1, text: 'x' }] }, verdict: { title: 't', rounds: [{ level: 1, question: 'q', score: 7, gaps: [] }] } }[step];
      let body = valid;
      if (chance(0.5)) body = json();
      else if (chance(0.5)) body = { ...valid, [pick(Object.keys(valid).concat(['degree', 'lang', 'count', 'earlier']))]: chance(0.3) ? words(EN, 20000).join(' ') : json() };
      let out;
      try { out = await defense.steps.get(step)(body); }
      catch (e) { if (e.statusCode !== 400) return [step, String(e.message).slice(0, 120), JSON.stringify(body).slice(0, 200)]; return; }
      if (!out || !(out.unavailable === true || out.grade || out.verdict || (out.review && out.questions.length))) return [step, out];
      if (sent.some((p) => p.length > 50000)) return ['prompt too long', step, Math.max(...sent.map((p) => p.length))];
    },
    // --- reference list and cut sentences ---
    'reference check: entries are kept as printed, prose that follows the list is translated': () => {
      const entry = referenceEntry(); if (!checks.isReferenceEntry({ type: 'reference', source: entry })) return ['entry not kept', entry];
      const prose = proseParagraph(); if (checks.isReferenceEntry({ type: 'reference', source: prose })) return ['prose kept as an entry', prose];
      const other = { type: pick(['paragraph', 'heading', 'bullet', undefined]), source: chance(0.5) ? entry : prose }; if (checks.isReferenceEntry(other)) return ['not a reference block', other];
      const junk = { type: 'reference', source: pick([garbage(300), undefined, 5, {}]), refNumber: pick([undefined, 1]) }; if (typeof checks.isReferenceEntry(junk) !== 'boolean') return [junk];
    },
    'translation checks: total on garbage in every language, a copy raises no character alarm, repairs stay bounded': () => {
      const lang = pick(['vi', 'zh', 'zh-TW', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'pt', 'ru', 'ar', 'hi', 'th', 'id', 'pl', 'nl', 'tr', 'en', '', undefined]);
      // the other writing forms, stray marks, mixed scripts and lead-ins on top of the usual garbage
      const extra = () => pick(['时间体质', '時間體質', '।\u094D', '\u064F\u064F', 'พหuตัว', 'логистическoй', 'Limitations: ', 'tháng 3 đến 6 ', '3/2022 ', '2022年3月', ' N ', 'Not all students sleep. ', '모든 참가자가 않았다. ', '잠: ', 'सभी नहीं। ', 'Tous n’ont pas. ', 'ученики ', 'Figure 2. ', 'Table 1 ', '']);
      const text = () => Array.from({ length: ri(6) }, () => (chance(0.5) ? garbage(60) : extra())).join('');
      const source = text(), translated = chance(0.3) ? source : text(), type = pick(['paragraph', 'heading', 'bullet', 'reference', undefined]);
      const issues = checks.checkTranslation({ source, translated, type }, lang);
      if (!Array.isArray(issues) || issues.some((i) => !i || typeof i.msg !== 'string' || !['error', 'warning'].includes(i.level))) return [source, translated, lang];
      if (source === translated && issues.some((i) => i.kind === 'garbled' || i.kind === 'hanform' || i.kind === 'numbers')) return ['copy', source, lang];
      const bad = Array.from({ length: ri(150) }, () => checks.repairRank(chance(0.5) ? [{ kind: 'numbers' }] : [{ kind: pick(['leftover', 'leadin']) }]));
      if (checks.pickRepairs(bad).length !== Math.min(60, bad.length)) return ['count', bad.length];
    },
    'runaway check: total, and longer is never less runaway': () => {
      const s = garbage(80), t = garbage(400); const a = checks.isRunawayTranslation(s, t);
      if (typeof a !== 'boolean' || (a && !checks.isRunawayTranslation(s, t + ' x'.repeat(5)))) return [s, t];
      if (checks.isRunawayTranslation(s, s)) return ['copy', s];
    },
    'cut sentences: only a cut paragraph is joined, once, to the start of the next column or page': () => {
      let page = 1;
      const blocks = Array.from({ length: 2 + ri(14) }, (_, i) => {
        if (chance(0.25)) page++;
        const type = pick(['paragraph', 'paragraph', 'paragraph', 'paragraph', 'heading', 'bullet', 'reference', 'caption', 'figure', 'table', 'pagenote', 'copyright', 'note-line', 'affiliation']);
        const source = (chance(0.5) ? 'and the ' : 'The ') + words(EN, 3 + ri(14)).join(' ') + pick(['', '', '.', ' [12]', ' [12].', '¹²', ':', ' and']);
        return { id: 'b' + i, type, source, pdfLayout: chance(0.95) ? { page, colIndex: pick([-1, 0, 1]), yPct: ri(100), fsPct: pick([0, 0.9, 1.2]), hasIndent: chance(0.2) } : undefined };
      });
      const before = JSON.stringify(blocks); const again = JSON.parse(before);
      engine.linkSplitParagraphs(blocks); engine.linkSplitParagraphs(again);
      const targets = new Set();
      for (const [i, a] of blocks.entries()) {
        if (!a.joinNext) continue;
        const j = blocks.findIndex((b) => b.id === a.joinNext), b = blocks[j]; const tail = a.source.replace(/[\s*†‡⁰¹²³⁴⁵⁶⁷⁸⁹]+$/, '');
        const nextColumn = b && b.pdfLayout.page === a.pdfLayout.page && a.pdfLayout.colIndex >= 0 && b.pdfLayout.colIndex > a.pdfLayout.colIndex, nextPage = b && b.pdfLayout.page === a.pdfLayout.page + 1;
        if (j <= i || a.type !== 'paragraph' || b.type !== 'paragraph' || a.source.length < 40 || (/[.!?…:;”"')\]]$/.test(tail) && !/\[12\]$/.test(tail)) || !/^\p{Ll}/u.test(b.source) || b.pdfLayout.hasIndent || !(nextColumn || nextPage) || targets.has(b.id)) return ['bad join', a, b];
        targets.add(b.id);
      }
      if (JSON.stringify(blocks) !== JSON.stringify(again)) return ['not repeatable'];
      if (JSON.stringify(blocks.map(({ joinNext, ...rest }) => rest)) !== before) return ['blocks changed'];
    }
  };
  const names = Object.keys(props).filter((n) => !ONLY || n.toLowerCase().includes(ONLY.toLowerCase()));
  const fails = new Map(); const counts = new Map(); const timeMs = new Map(); const t0 = Date.now();
  for (let i = 0; i < N; i++) {
    const name = names[i % names.length]; const t1 = process.hrtime.bigint();
    try { let bad = props[name](); if (bad && typeof bad.then === 'function') bad = await bad; if (bad) { if (ALL) console.log(`CASE ${i} ${name}: ${JSON.stringify(bad).slice(0, 700)}`); const f = fails.get(name) || { n: 0, ex: bad }; f.n++; fails.set(name, f); } }
    catch (e) { const f = fails.get(name) || { n: 0, ex: ['THROW', String((e && e.stack) || e).slice(0, 400)] }; f.n++; fails.set(name, f); }
    counts.set(name, (counts.get(name) || 0) + 1); timeMs.set(name, (timeMs.get(name) || 0) + Number(process.hrtime.bigint() - t1) / 1e6);
  }
  console.log(`cases=${N} properties=${names.length} seed=${SEED0} time=${((Date.now() - t0) / 1000).toFixed(1)}s draws=${(sd - ((SEED0 ^ 0xdeadbeef) >>> 0)) >>> 0}`);
  for (const n of names) { const f = fails.get(n); const c = counts.get(n) || 0; console.log(`${f ? 'FAIL' : 'ok  '} ${n}  [${c} cases, ${(timeMs.get(n) || 0).toFixed(0)} ms]${f ? `: ${f.n} failures, e.g. ${JSON.stringify(f.ex).slice(0, 420)}` : ''}`); }
  process.exit(fails.size ? 1 : 0);
})();
