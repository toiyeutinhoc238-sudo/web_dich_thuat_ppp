#!/usr/bin/env node
// Soak / abuse test of the real HTTP server (in-process, throw-away secret, no database, nothing is written).
//   node --expose-gc --max-old-space-size=400 scripts/soak-server.js [requests=1000000] [concurrency=64] [seed]
// Sends a mix of normal and hostile requests (static files, 304s, 404s, path traversal, malformed cookies / JSON / headers,
// HEAD, oversized headers) and checks every answer: no 5xx, no source file ever served for a traversal path, every request
// finishes. Heap after a forced GC is sampled every 100k requests: a leak shows as steady growth.
'use strict';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'soak-' + Math.random().toString(36).slice(2);
delete process.env.MONGODB_URI; delete process.env.GEMINI_API_KEY;
const http = require('http');
const path = require('path');
const N = Math.max(1000, parseInt(process.argv[2], 10) || 1000000);
const CONC = Math.max(1, parseInt(process.argv[3], 10) || 64);
let seed = (parseInt(process.argv[4], 10) || Date.now()) >>> 0; const SEED0 = seed;
function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const ri = (n) => Math.floor(rnd() * n); const pick = (a) => a[ri(a.length)];

const server = require(path.join(__dirname, '..', 'server.js'));
const TRAVERSAL = ['/../server.js', '/..%2fserver.js', '/%2e%2e/server.js', '/%2e%2e/%2e%2e/server.js', '/js/../../server.js', '/js/..%2f..%2fserver.js', '/..\\server.js', '/%5c..%5cserver.js', '//server.js', '/.env', '/data/store.json', '/lib/auth.js', '/package.json', '/%00', '/js/%00.js', '/node_modules/mupdf/package.json', '/.git/config'];
const SECRET_MARKERS = ['createServer', 'SESSION_SECRET', 'module.exports', '"dependencies"', '[core]'];

let sent = 0, done = 0, bad = 0, portWaits = 0; const badEx = []; const statusCount = {}; let etag = '';
const agent = new http.Agent({ keepAlive: true, maxSockets: CONC });
function plan() {
  const r = rnd();
  if (r < 0.34) return { name: 'health', method: pick(['GET', 'HEAD']), path: '/api/health', ok: [200] };
  if (r < 0.44) return { name: 'index', method: 'GET', path: '/', headers: pick([{}, { 'Accept-Encoding': 'gzip' }, { 'Accept-Encoding': 'br, gzip' }]), ok: [200] };
  if (r < 0.58) return { name: 'static', method: 'GET', path: pick(['/js/app.js', '/css/styles.css', '/js/pdf-layout-engine.js']), headers: etag && chance(0.6) ? { 'If-None-Match': etag } : {}, ok: [200, 304] };
  if (r < 0.66) return { name: '404', method: 'GET', path: '/nope-' + ri(1e9) + pick(['', '.js', '.pdf', '/x/y']), ok: [404] };
  if (r < 0.76) return { name: 'traversal', method: 'GET', path: pick(TRAVERSAL), ok: [200, 400, 403, 404, 301, 302], mustNotLeak: true }; // '//server.js' parses as a protocol-relative URL (path '/'): the home page, never the file
  if (r < 0.83) return { name: 'bad-cookie', method: 'GET', path: pick(['/api/state', '/api/health', '/api/me']), headers: { Cookie: 'ppp_session=' + pick(['%', '%E0%A4%A', '%zz', 'a.b.c', 'x'.repeat(2000), '..', '%00', encodeURIComponent('é'.repeat(50))]) }, ok: [200, 401, 403, 404] };
  if (r < 0.90) return { name: 'bad-json', method: 'POST', path: pick(['/api/state', '/api/translate', '/api/documents', '/api/export', '/api/inplace-pdf']), headers: { 'Content-Type': 'application/json' }, body: pick(['{', '[1,2', 'null', '{"a":', '\u0000\u0001', '{"blocks":"x"}', 'x'.repeat(5000)]), ok: [400, 401, 403, 404, 405, 413, 422, 429] };
  if (r < 0.94) return { name: 'bad-bearer', method: 'GET', path: '/api/state', headers: { Authorization: 'Bearer ' + pick(['x', 'a.b', '%', 'x'.repeat(3000), '...']) }, ok: [200, 401, 403] };
  if (r < 0.97) return { name: 'weird-query', method: 'GET', path: '/api/health?' + pick(['a=' + 'b'.repeat(3000), '%', '%zz=1', '__proto__[x]=1', 'q=' + encodeURIComponent('\u0000')]), ok: [200, 400] };
  return { name: 'big-header', method: 'GET', path: '/api/health', headers: { 'X-Junk': 'j'.repeat(pick([1000, 7000, 20000])) }, ok: [200, 431], allowReset: true };
}
const chance = (p) => rnd() < p;

function fire(p) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method: p.method, path: p.path, headers: { Host: 'localhost', ...(p.headers || {}), ...(p.body ? { 'Content-Length': Buffer.byteLength(p.body) } : {}) }, agent, timeout: 15000 }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { if (p.mustNotLeak && size < 65536) { chunks.push(c); size += c.length; } });
      res.on('end', () => resolve({ status: res.statusCode, etag: res.headers.etag, body: p.mustNotLeak ? Buffer.concat(chunks).toString('utf8') : '' }));
      res.on('error', () => resolve({ error: 'response error' }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.on('error', (e) => resolve({ error: e.code || e.message }));
    if (p.body) req.write(p.body);
    req.end();
  });
}
let PORT = 0; const samples = [];
async function worker() {
  while (sent < N) {
    sent++; const p = plan(); let r = await fire(p);
    // a Windows client runs out of ephemeral ports when the server closes many connections (431, early 4xx): that is the load generator's limit, not an answer of the server.
    // Wait for TIME_WAIT sockets to be released and ask again instead of counting it.
    for (let tries = 0; r.error && /^(?:EADDRINUSE|EADDRNOTAVAIL)$/.test(r.error) && tries < 60; tries++) { portWaits++; await new Promise((res) => setTimeout(res, 250)); r = await fire(p); }
    done++;
    statusCount[r.status || r.error] = (statusCount[r.status || r.error] || 0) + 1;
    let why = '';
    if (r.error) { if (!p.allowReset) why = 'no answer: ' + r.error; }
    else if (r.status >= 500) why = 'HTTP ' + r.status;
    else if (!p.ok.includes(r.status)) why = 'unexpected HTTP ' + r.status;
    else if (p.mustNotLeak && r.status === 200 && SECRET_MARKERS.some((m) => r.body.includes(m))) why = 'LEAK';
    if (p.name === 'static' && r.status === 200 && r.etag && !etag) etag = r.etag;
    if (why) { bad++; if (badEx.length < 8) badEx.push(`${p.method} ${p.path.slice(0, 60)} -> ${why}`); }
    if (done % 100000 === 0) { if (global.gc) global.gc(); const m = process.memoryUsage(); samples.push({ at: done, heapMB: +(m.heapUsed / 1048576).toFixed(1), rssMB: +(m.rss / 1048576).toFixed(0) }); process.stdout.write(`\r${done} requests, heap ${samples[samples.length - 1].heapMB} MB, rss ${samples[samples.length - 1].rssMB} MB   `); }
  }
}
server.listen(0, '127.0.0.1', async () => {
  PORT = server.address().port; const t0 = Date.now();
  await Promise.all(Array.from({ length: CONC }, worker));
  const secs = (Date.now() - t0) / 1000;
  console.log(`\nrequests=${done} concurrency=${CONC} seed=${SEED0} time=${secs.toFixed(0)}s (${Math.round(done / secs)} req/s)`);
  console.log('statuses:', JSON.stringify(statusCount));
  if (portWaits) console.log(`client waited ${portWaits} time(s) for free local ports (the load generator's own limit, not the server's)`);
  console.log('samples after GC (heap MB / rss MB):', samples.map((s) => `${s.at / 1000}k: ${s.heapMB}/${s.rssMB}`).join('  '));
  let leak = false;
  if (samples.length >= 4) { const a = samples[1].heapMB, b = samples[samples.length - 1].heapMB; leak = b > a * 1.3 + 8; console.log(`heap growth from ${samples[1].at / 1000}k to ${samples[samples.length - 1].at / 1000}k: ${a} -> ${b} MB ${leak ? '  <-- LEAK?' : '(flat)'}`); }
  console.log(bad ? `FAIL ${bad} bad answers, e.g.\n  ${badEx.join('\n  ')}` : 'ok: every answer was one of the expected ones, nothing leaked, nothing hung');
  server.close(); agent.destroy(); process.exit(bad || leak ? 1 : 0);
});
