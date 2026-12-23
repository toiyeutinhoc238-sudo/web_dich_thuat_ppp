'use strict';
// HTTP layer: static files, authentication gate, JSON error shape.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const server = require('../server.js');
let base;
test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((r) => server.close(r)));

test('serves the app shell', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  assert.match(await res.text(), /<script[^>]+type="module"/);
});

test('unknown API route answers JSON 404', async () => {
  const res = await fetch(base + '/api/does-not-exist');
  assert.ok([401, 404].includes(res.status));
  assert.match(res.headers.get('content-type') || '', /json/);
});

test('exports need a login: anonymous callers get 401 JSON, never a file', async () => {
  for (const [method, p] of [['POST', '/api/export-pdf-inplace'], ['POST', '/api/export'], ['POST', '/api/repair-pdf']]) {
    const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401, p);
    assert.match(res.headers.get('content-type') || '', /json/);
    const j = await res.json();
    assert.ok(j.error);
  }
});

test('path traversal is refused', async () => {
  const res = await new Promise((resolve, reject) => {
    const u = new URL(base);
    http.get({ host: u.hostname, port: u.port, path: '/..%2f..%2fpackage.json' }, resolve).on('error', reject);
  });
  assert.ok([400, 403, 404].includes(res.statusCode), `status ${res.statusCode}`);
  res.resume();
});
