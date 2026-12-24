'use strict';
// Daily volume and storage limits of one account, against the real HTTP routes (local file storage, no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppp-limits-'));
Object.assign(process.env, {
  PPP_DATA_DIR: dataDir,
  SESSION_SECRET: 'limits-test-secret',
  DAILY_TRANSLATE_CHARS: '1000',
  DAILY_TRANSLATE_REQUESTS: '5',
  MAX_CHARS_PER_TRANSLATE_REQUEST: '600',
  DAILY_ASSIST_LIMIT: '2',
  DAILY_EXPLAIN_LIMIT: '3',
  MAX_DOCUMENT_MB: '0.01', // about 10 KB
  MAX_USER_DOCUMENTS_MB: '0.02' // about 20 KB
});
const server = require('../server.js');
// server.js reads .env: these tests must never reach a real model or database
for (const name of ['GEMINI_API_KEY', 'GROQ_API_KEY', 'MONGODB_URI', 'OLLAMA_URL']) delete process.env[name];
const { planPdfPrune, MB } = require('../lib/limits');

let base;
test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function account(sub) {
  const data = Buffer.from(JSON.stringify({ sub, email: `${sub}@example.com`, name: sub, exp: Date.now() + 3600e3 })).toString('base64url');
  const sig = crypto.createHmac('sha256', 'limits-test-secret').update(data).digest('base64url');
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${data}.${sig}` };
  return async (route, body) => {
    const res = await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
}
// "authors" blocks are never translated, so nothing leaves the machine, yet their characters count
const blocksOf = (chars) => [{ id: 'a', type: 'authors', source: 'x'.repeat(chars) }];

test('a translation run unlocks a daily volume, not unlimited requests', async () => {
  const post = account('volume-user');
  const { body: run } = await post('/api/translation-run', {});
  const send = (chars) => post('/api/translate', { runId: run.runId, blocks: blocksOf(chars) });

  assert.equal((await send(500)).status, 200);
  const huge = await send(700);
  assert.equal(huge.status, 413);
  assert.equal(huge.body.code, 'REQUEST_TOO_LARGE');
  assert.equal((await send(500)).status, 200, 'the refused request was not charged');
  const over = await send(1);
  assert.equal(over.status, 429);
  assert.equal(over.body.code, 'VOLUME_LIMIT');

  const second = await post('/api/translation-run', {});
  assert.equal(second.status, 200);
  assert.equal((await send(1)).status, 429, 'a new run does not reset the daily volume');
});

test('the number of translation requests per day is limited too', async () => {
  const post = account('request-user');
  const { body: run } = await post('/api/translation-run', {});
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await post('/api/translate', { runId: run.runId, blocks: blocksOf(1) })).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test('summary and chat share one daily allowance, term explanations have their own', async () => {
  const post = account('assist-user');
  const explain = () => post('/api/explain-term', { phrase: 'entropy' });
  assert.deepEqual([(await explain()).status, (await explain()).status, (await explain()).status], [200, 200, 200]);
  assert.equal((await post('/api/chat-paper', { question: 'gì?', passages: [] })).status, 200, 'explanations did not use up chat');
  assert.equal((await post('/api/summarize', { document: { blocks: [] } })).status, 200);
  const third = await post('/api/chat-paper', { question: 'gì?', passages: [] });
  assert.equal(third.status, 429);
  assert.equal(third.body.code, 'ASSIST_LIMIT');
  assert.equal((await explain()).status, 429);
  assert.equal((await account('another-user')('/api/explain-term', { phrase: 'entropy' })).status, 200);
});

test('saved documents have a per-document and a per-account size limit', async () => {
  const post = account('storage-user');
  const doc = (id, chars) => ({ id, title: id, blocks: [{ id: 'p', type: 'paragraph', source: 'y'.repeat(chars) }] });

  const tooLarge = await post('/api/documents', doc('doc-big', 12000));
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.code, 'DOC_TOO_LARGE');

  assert.equal((await post('/api/documents', doc('doc-1', 8000))).status, 200);
  assert.equal((await post('/api/documents', doc('doc-2', 8000))).status, 200);
  const full = await post('/api/documents', doc('doc-3', 8000));
  assert.equal(full.status, 413);
  assert.equal(full.body.code, 'STORAGE_FULL');
  assert.equal((await post('/api/documents', doc('doc-1', 8100))).status, 200, 'editing a saved document still works');
  assert.equal((await account('other-storage-user')('/api/documents', doc('doc-1', 8000))).status, 200);
});

test('dictionary entries are cut to a sane length', async () => {
  const post = account('glossary-user');
  const r = await post('/api/glossary', { source: 's'.repeat(5000), target: 't'.repeat(5000), note: 'n'.repeat(5000) });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.source.length, r.body.target.length, r.body.note.length], [200, 200, 300]);
});

test('old original PDFs are pruned: own share first, then the oldest of anyone', () => {
  const row = (id, userId, size, day) => ({ _id: id, userId, size: size * MB, updatedAt: `2026-01-${String(day).padStart(2, '0')}` });
  const opts = { userId: 'me', keepId: 'new', userMaxCount: 3, userMaxBytes: 10 * MB, globalMaxBytes: 100 * MB };
  const mine = [row('new', 'me', 4, 9), row('b', 'me', 4, 8), row('c', 'me', 4, 7), row('d', 'me', 1, 6), row('e', 'me', 1, 5)];
  // 4 + 4 fits; the third 4 MB file passes 10 MB; d still fits as the third file; e would be a fourth
  assert.deepEqual(planPdfPrune(mine, opts).sort(), ['c', 'e']);

  const many = [row('new', 'me', 4, 9), row('old-a', 'other', 5, 1), row('old-b', 'other', 5, 2), row('late', 'other', 5, 8)];
  assert.deepEqual(planPdfPrune(many, { ...opts, globalMaxBytes: 10 * MB }), ['old-a', 'old-b']);

  // the file just saved is never removed, even when it alone is over the budget
  assert.deepEqual(planPdfPrune([row('new', 'me', 12, 9)], { ...opts, globalMaxBytes: 1 * MB }), []);
});
