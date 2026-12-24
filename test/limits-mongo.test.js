'use strict';
// The same limits on a real MongoDB (what production uses). Skipped unless TEST_MONGODB_URI points at a throwaway server:
//   TEST_MONGODB_URI=mongodb://127.0.0.1:27017/ node --test test/limits-mongo.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const uri = process.env.TEST_MONGODB_URI;
const skip = uri ? false : 'set TEST_MONGODB_URI to run';
const DB = 'ppp_limits_test';
const MB = 1024 * 1024;

/** A fresh copy of the storage layer with its own limits (they are read when the module loads). */
function loadStore(env = {}) {
  const names = ['MAX_DOCUMENT_MB', 'MAX_USER_DOCUMENTS_MB', 'MAX_USER_PDF_MB', 'MAX_CLOUD_PDFS_PER_USER', 'PDF_STORAGE_BUDGET_MB', 'DB_SOFT_LIMIT_MB', 'DB_HARD_LIMIT_MB'];
  for (const n of names) delete process.env[n];
  Object.assign(process.env, { MONGODB_URI: uri, MONGODB_DB: DB }, env);
  for (const m of ['../lib/limits', '../lib/store']) delete require.cache[require.resolve(m)];
  return require('../lib/store');
}

async function withDb(fn) {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri);
  await client.connect();
  try {
    return await fn(client.db(DB));
  } finally {
    await client.close();
  }
}

test.before(async () => { if (uri) await withDb((db) => db.dropDatabase()); });
test.after(async () => { if (uri) await withDb((db) => db.dropDatabase()); });

test('daily counters: atomic under parallel requests, all or nothing, next to the run list', { skip }, async () => {
  const store = loadStore();
  const chars = () => ({ field: 'translateChars', add: 100, max: 1000 });
  const requests = () => ({ field: 'translateRequests', add: 1, max: 50 });
  const results = await Promise.all(Array.from({ length: 25 }, () => store.chargeDailyUsage('racer', [requests(), chars()])));
  assert.equal(results.filter((r) => r.ok).length, 10);
  assert.ok(results.filter((r) => !r.ok).every((r) => r.field === 'translateChars'));

  const run = await store.takeTranslationRun('racer', 2);
  assert.equal(run.ok, true);
  assert.equal(await store.hasTranslationRun('racer', run.runId), true);
  const doc = await withDb((db) => db.collection('usage').findOne({ userId: 'user:racer' }));
  assert.deepEqual(doc.used, { translateRequests: 10, translateChars: 1000 }, 'refused requests were not counted');
  assert.equal(doc.runs.length, 1);

  // a record written before counters existed
  await withDb((db) => db.collection('usage').updateOne({ _id: doc._id }, { $unset: { used: '' } }));
  assert.equal((await store.chargeDailyUsage('racer', [chars()])).ok, true);
  assert.equal((await store.chargeDailyUsage('racer', [{ field: 'assist', add: 5, max: 4 }])).ok, false);
  await store.closeStorage();
});

test('saved documents: per-document and per-account caps', { skip }, async () => {
  const store = loadStore({ MAX_DOCUMENT_MB: '0.01', MAX_USER_DOCUMENTS_MB: '0.02' });
  const doc = (id, chars) => ({ id, title: id, blocks: [{ id: 'p', source: 'y'.repeat(chars) }] });
  await assert.rejects(store.saveDocument(doc('big', 12000), 'u1'), { code: 'DOC_TOO_LARGE' });
  await store.saveDocument(doc('d1', 8000), 'u1');
  await store.saveDocument(doc('d2', 8000), 'u1');
  await assert.rejects(store.saveDocument(doc('d3', 8000), 'u1'), { code: 'STORAGE_FULL', statusCode: 413 });
  await store.saveDocument(doc('d1', 8100), 'u1'); // editing still works
  await store.saveDocument(doc('d1', 8000), 'u2');
  await store.closeStorage();
});

test('original PDFs: own share first, then the shared budget; translated documents stay', { skip }, async () => {
  const store = loadStore({ MAX_CLOUD_PDFS_PER_USER: '3', MAX_USER_PDF_MB: '3', PDF_STORAGE_BUDGET_MB: '5' });
  const pdf = Buffer.alloc(MB, 1);
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const ids = async () => (await withDb((db) => db.collection('pdf_files').find({}, { projection: { _id: 1 } }).sort({ updatedAt: 1 }).toArray())).map((r) => r._id);

  await store.saveDocument({ id: 'p1', title: 'p1', blocks: [] }, 'a');
  for (const id of ['p1', 'p2', 'p3', 'p4']) {
    await store.saveDocumentPdf(id, pdf, 'a');
    await tick();
  }
  assert.deepEqual(await ids(), ['user:a::p2', 'user:a::p3', 'user:a::p4']);
  for (const id of ['q1', 'q2', 'q3']) {
    await store.saveDocumentPdf(id, pdf, 'b');
    await tick();
  }
  assert.deepEqual(await ids(), ['user:a::p3', 'user:a::p4', 'user:b::q1', 'user:b::q2', 'user:b::q3']);
  assert.ok(await store.getDocument('p1', 'a'), 'the translated document is still there');
  assert.equal((await store.getDocumentPdf('q3', 'b')).length, MB);
  await store.closeStorage();
});

test('near the database limit the lookup cache goes first; past it nothing new is stored', { skip }, async () => {
  await withDb(async (db) => {
    await db.dropDatabase();
    await db.collection('lookup_cache').insertMany(
      Array.from({ length: 40 }, (_, i) => ({ _id: `word:${i}`, t: i, v: 'z'.repeat(50000), at: new Date(Date.now() - (40 - i) * 1000) }))
    ); // about 2 MB
  });
  const store = loadStore({ DB_SOFT_LIMIT_MB: '1.5', DB_HARD_LIMIT_MB: '50' });
  await store.saveDocumentPdf('p1', Buffer.alloc(1000, 1), 'a');
  const left = await withDb((db) => db.collection('lookup_cache').find().toArray());
  assert.equal(left.length, 20);
  assert.ok(left.every((r) => r.t >= 20), 'the oldest entries went');
  await store.closeStorage();

  const full = loadStore({ DB_SOFT_LIMIT_MB: '0.0001', DB_HARD_LIMIT_MB: '0.0002' });
  await assert.rejects(full.saveDocument({ id: 'new', title: 'new', blocks: [] }, 'a'), { code: 'STORAGE_FULL' });
  assert.equal((await full.saveDocumentPdf('p2', Buffer.alloc(1000, 1), 'a')).saved, false);
  await full.lookupCacheSet('word:late', { t: Date.now(), v: 1 });
  assert.equal(await full.lookupCacheGet('word:late'), undefined);
  await full.closeStorage();
});

test('paper-search pages expire after days, dictionary entries after the usual two months', { skip }, async () => {
  await withDb((db) => db.dropDatabase());
  const store = loadStore();
  const now = Date.now();
  await store.lookupCacheSet('papers:search=x', { t: now, v: [] });
  await store.lookupCacheSet('word:x', { t: now, v: [] });
  const rows = await withDb((db) => db.collection('lookup_cache').find().toArray());
  const age = Object.fromEntries(rows.map((r) => [r._id, Math.round((now - r.at.getTime()) / 86400000)]));
  assert.deepEqual(age, { 'papers:search=x': 57, 'word:x': 0 });
  assert.equal((await store.lookupCacheGet('papers:search=x')).t, now);
  await store.closeStorage();
});
