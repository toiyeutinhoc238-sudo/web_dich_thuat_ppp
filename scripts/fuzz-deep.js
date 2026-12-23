#!/usr/bin/env node
// Deeper property / fuzz run than scripts/fuzz.js: the translation checks, citation repair, the heavy-job limiter, session
// signatures, the SSRF guard of the PDF proxy, glossary CSV, diff, language detection and the page-mirror helpers.
//   node scripts/fuzz-deep.js [cases=1000000] [seed] [--only=text]
// Every case is random input checked against an invariant (no throw, round trip, idempotence, "clean input raises no alarm",
// "an injected fault is reported"). A failing property prints its first counter-example. Exit code 1 when any property fails.
'use strict';
const path = require('path');
const net = require('net');
const { pathToFileURL } = require('url');
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'fuzz-' + Math.random().toString(36).slice(2) + Date.now();
const args = process.argv.slice(2);
const N = Math.max(100, parseInt(args.find((a) => /^\d+$/.test(a)), 10) || 1000000);
let seed = (parseInt(args.filter((a) => /^\d+$/.test(a))[1], 10) || Date.now()) >>> 0;
const SEED0 = seed;
const ONLY = (args.find((a) => a.startsWith('--only=')) || '').slice(7);
function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const chance = (p) => rnd() < p;

const EN = 'the study students results model data method analysis university health learning of and in with that was were these samples showed higher lower mean value group control treatment effect between different significant increase decrease'.split(' ');
const VI = 'nghiên cứu sinh viên kết quả mô hình dữ liệu phương pháp phân tích trường đại học sức khỏe học tập của và trong với rằng được các mẫu cho thấy cao hơn thấp hơn trung bình giá trị nhóm đối chứng điều trị tác động giữa khác biệt đáng kể tăng giảm'.split(' ');
const GARBAGE = 'abcXYZ019 .,;:!?()[]{}<>\\/|*_$^`~#@%&=+-—–…\n\t\u0003\u0011\uFFFD\u00A0⟦⟧éêôơưđ中ア한؟।ก\u202E😀𝑁';
const garbage = (max = 60) => { let s = ''; for (let i = ri(max); i > 0; i--) s += GARBAGE[ri(GARBAGE.length)]; return s; };
const words = (pool, n) => Array.from({ length: n }, () => pick(pool));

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
  () => { const u = `https://example.org/${Math.random().toString(36).slice(2, 8)}/${ri(999)}`; return { en: u, vi: u, cat: 'Liên kết' }; },
  () => { const d = `10.${1000 + ri(8999)}/j.${Math.random().toString(36).slice(2, 6)}.${2000 + ri(25)}.${ri(999)}`; return { en: d, vi: d, cat: 'Liên kết' }; },
  () => { const e = `${Math.random().toString(36).slice(2, 7)}@uni.edu`; return { en: e, vi: e, cat: 'Liên kết' }; },
  () => { const f = `$x_{${ri(9)}} + ${10 + ri(80)}y^2$`; return { en: f, vi: f, cat: 'LaTeX Math' }; },
  () => { const c = `${10 + ri(80)}B${1 + ri(9)}`; return { en: c, vi: c, cat: 'Số liệu', big: true }; }
];
function makeProtectedPair() {
  citeCounter = 0;
  const a = words(EN, 6 + ri(10)), b = words(VI, 6 + ri(10)); const items = [];
  for (let k = 1 + ri(4); k > 0; k--) { const it = pick(ITEMS)(); items.push(it); a.splice(ri(a.length + 1), 0, it.en); b.splice(ri(b.length + 1), 0, it.vi); }
  return { src: a.join(' ') + '.', trg: b.join(' ') + '.', items };
}

(async () => {
  const root = path.join(__dirname, '..');
  const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
  const [rx, cr, ff, de, tm, ld, tx] = await Promise.all(['public/js/rosettex-pipeline.js', 'public/js/cite-repair.js', 'public/js/figure-float.js', 'public/js/diff-engine.js', 'public/js/translation-memory.js', 'public/js/lang-detect.js', 'public/js/text-export.mjs'].map((p) => imp(p).catch((e) => { console.log('cannot import', p, e.message); return null; })));
  const auth = require('../lib/auth.js'); const proxy = require('../lib/pdf-proxy.js'); const { createLimiter } = require('../lib/heavy-slot.js');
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
      if (typeof a !== 'string' || typeof b !== 'string' || /⟦[^⟧\n]{0,30}⟧/.test(b)) return [s, t, a, b];
      const blk = cr.repairBlockCitations({ type: 'paragraph', source: s, translated: t }); if (!blk || typeof blk.translated !== 'string') return ['block', blk];
    },
    // --- PPP Check ---
    'PPP Check: a translation that keeps every number, link, formula and citation raises no fidelity alarm': () => {
      const { src, trg } = makeProtectedPair(); const r = audit([{ type: 'paragraph', source: src, translated: trg }]);
      const bad = r.issues.filter((i) => ['Trích dẫn', 'Số liệu', 'Liên kết', 'LaTeX Math', 'Ký hiệu giữ chỗ', 'Lặp từ'].includes(i.category));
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
      const tok = token[1]; const p = ri(tok.length); const ch = pick('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.'.split('')); if (ch === tok[p]) return;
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
    }
  };
  const names = Object.keys(props).filter((n) => !ONLY || n.toLowerCase().includes(ONLY.toLowerCase()));
  const fails = new Map(); const counts = new Map(); const timeMs = new Map(); const t0 = Date.now();
  for (let i = 0; i < N; i++) {
    const name = names[i % names.length]; const t1 = process.hrtime.bigint();
    try { let bad = props[name](); if (bad && typeof bad.then === 'function') bad = await bad; if (bad) { const f = fails.get(name) || { n: 0, ex: bad }; f.n++; fails.set(name, f); } }
    catch (e) { const f = fails.get(name) || { n: 0, ex: ['THROW', String((e && e.stack) || e).slice(0, 400)] }; f.n++; fails.set(name, f); }
    counts.set(name, (counts.get(name) || 0) + 1); timeMs.set(name, (timeMs.get(name) || 0) + Number(process.hrtime.bigint() - t1) / 1e6);
  }
  console.log(`cases=${N} properties=${names.length} seed=${SEED0} time=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  for (const n of names) { const f = fails.get(n); const c = counts.get(n) || 0; console.log(`${f ? 'FAIL' : 'ok  '} ${n}  [${c} cases, ${(timeMs.get(n) || 0).toFixed(0)} ms]${f ? `: ${f.n} failures, e.g. ${JSON.stringify(f.ex).slice(0, 420)}` : ''}`); }
  process.exit(fails.size ? 1 : 0);
})();
