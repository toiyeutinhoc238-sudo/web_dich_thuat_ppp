const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_DIR = path.join(DATA_DIR, 'users');
const PDF_FILES_DIR = path.join(DATA_DIR, 'pdf_files');
const DEFAULT_DB_NAME = 'web_dich_thuat';
const MAX_PDF_BYTES = 13 * 1024 * 1024; // 13 MB (safe under MongoDB 16 MB BSON limit)
const MAX_CLOUD_PDFS_PER_USER = Math.max(2, Number(process.env.MAX_CLOUD_PDFS_PER_USER) || 8);

const EMPTY_STORE = {
  folders: [
    { id: 'all', name: 'Tất cả tài liệu', icon: 'layers', system: true }
  ],
  glossary: [],
  documents: []
};

/* ==========================================================================
   MONGODB ATLAS CONNECTION MANAGER (Database: web_dich_thuat)
   ========================================================================== */
let mongoClient = null;
let mongoDb = null;
let mongoConnectPromise = null;
let mongoLastError = null;

function isMongoConfigured() {
  return Boolean(process.env.MONGODB_URI && process.env.MONGODB_URI.trim());
}

function getDbName() {
  return (process.env.MONGODB_DB || DEFAULT_DB_NAME).trim() || DEFAULT_DB_NAME;
}

async function getMongoDb() {
  if (!isMongoConfigured()) return null;
  if (mongoDb) return mongoDb;

  if (!mongoConnectPromise) {
    mongoConnectPromise = (async () => {
      try {
        const { MongoClient } = require('mongodb');
        const uri = process.env.MONGODB_URI.trim();
        const client = new MongoClient(uri, {
          serverSelectionTimeoutMS: 8000,
          connectTimeoutMS: 8000
        });
        await client.connect();
        const db = client.db(getDbName());
        // Ensure clean indexes for fast per-user document & PDF queries
        await db.collection('documents').createIndex({ userId: 1, updatedAt: -1 }).catch(() => {});
        await db.collection('pdf_files').createIndex({ userId: 1, updatedAt: -1 }).catch(() => {});
        // dictionary / Wikipedia lookup cache: documents vanish 60 days after they were written
        await db.collection('lookup_cache').createIndex({ at: 1 }, { expireAfterSeconds: 60 * 24 * 3600 }).catch(() => {});
        // per-user daily OCR quota records auto-expire after 7 days
        await db.collection('ocr_usage').createIndex({ at: 1 }, { expireAfterSeconds: 7 * 24 * 3600 }).catch(() => {});
        // massive multilingual dictionary collection (Kaikki / Wiktionary / EN-VI datasets, 0 MB server RAM)
        await db.collection('dictionary_entries').createIndex({ sl: 1, tl: 1, wordLower: 1 }).catch(() => {});
        await db.collection('dictionary_entries').createIndex({ wordLower: 1, sl: 1 }).catch(() => {});
        mongoClient = client;
        mongoDb = db;
        mongoLastError = null;
        console.log(`[MongoDB] Connected to database "${getDbName()}"`);
        return db;
      } catch (err) {
        mongoLastError = err.message || 'MongoDB connection failed';
        console.error('[MongoDB] Connection error (falling back to local store):', mongoLastError);
        mongoConnectPromise = null;
        return null;
      }
    })();
  }

  return mongoConnectPromise;
}

function getUserScopeKey(userId) {
  return userId ? `user:${String(userId)}` : 'guest';
}

/* ==========================================================================
   LOCAL JSON FALLBACK (Used only when MONGODB_URI is not configured)
   ========================================================================== */
function resolveLocalStorePath(userId = null) {
  if (userId) {
    const safeKey = crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 32);
    return path.join(USERS_DIR, `${safeKey}.json`);
  }
  return path.join(DATA_DIR, 'guest.json');
}

function ensureLocalStore(storePath) {
  const dir = path.dirname(storePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(storePath)) {
    fs.writeFileSync(storePath, JSON.stringify(EMPTY_STORE, null, 2), 'utf8');
  }
}

function readLocalStoreSync(userId = null) {
  const storePath = resolveLocalStorePath(userId);
  ensureLocalStore(storePath);
  try {
    const raw = fs.readFileSync(storePath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      folders: Array.isArray(parsed.folders) && parsed.folders.length ? parsed.folders : EMPTY_STORE.folders,
      glossary: Array.isArray(parsed.glossary) ? parsed.glossary : [],
      documents: Array.isArray(parsed.documents) ? parsed.documents : []
    };
  } catch {
    fs.writeFileSync(storePath, JSON.stringify(EMPTY_STORE, null, 2), 'utf8');
    return JSON.parse(JSON.stringify(EMPTY_STORE));
  }
}

function writeLocalStoreSync(data, userId = null) {
  const storePath = resolveLocalStorePath(userId);
  ensureLocalStore(storePath);
  fs.writeFileSync(storePath, JSON.stringify(data, null, 2), 'utf8');
}

/* ==========================================================================
   UNIFIED ASYNC STORAGE API (MongoDB Atlas primary -> Local JSON fallback)
   ========================================================================== */
async function getStorageStatus() {
  const db = await getMongoDb();
  return {
    engine: db ? 'mongodb' : 'local-json',
    database: db ? getDbName() : 'local',
    configured: isMongoConfigured(),
    error: db ? null : mongoLastError
  };
}

function localProfilePath(sub) {
  const safeKey = crypto.createHash('sha256').update(String(sub)).digest('hex').slice(0, 32);
  return path.join(DATA_DIR, 'profiles', safeKey + '.json');
}

async function upsertUserProfile(user) {
  if (!user || !user.sub) return;
  const db = await getMongoDb();
  const now = new Date().toISOString();
  if (!db) {
    // Local mode: keep a small profile file per user so the admin panel can list accounts
    try {
      const file = localProfilePath(user.sub);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let prev = {};
      try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
      fs.writeFileSync(file, JSON.stringify({
        sub: String(user.sub), email: user.email || '', name: user.name || '', picture: user.picture || '',
        createdAt: prev.createdAt || now, lastLoginAt: now
      }), 'utf8');
    } catch {}
    return;
  }
  await db.collection('users').updateOne(
    { _id: String(user.sub) },
    {
      $set: {
        email: user.email || '',
        name: user.name || '',
        picture: user.picture || '',
        lastLoginAt: now
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
}

async function readWorkspace(userId = null) {
  const db = await getMongoDb();
  if (!db) {
    const local = readLocalStoreSync(userId);
    return { folders: local.folders, glossary: local.glossary };
  }
  const scopeKey = getUserScopeKey(userId);
  const ws = await db.collection('workspaces').findOne({ _id: scopeKey });
  return {
    folders: Array.isArray(ws?.folders) && ws.folders.length ? ws.folders : EMPTY_STORE.folders,
    glossary: Array.isArray(ws?.glossary) ? ws.glossary : []
  };
}

async function readStore(userId = null, options = {}) {
  const summaryOnly = Boolean(options && options.summaryOnly);
  const db = await getMongoDb();
  if (!db) {
    const local = readLocalStoreSync(userId);
    if (!summaryOnly) return local;
    return {
      folders: local.folders,
      glossary: local.glossary,
      documents: local.documents.map(({ blocks, ...rest }) => ({
        ...rest,
        blockCount: Array.isArray(blocks) ? blocks.length : 0,
        blocksLoaded: false
      }))
    };
  }

  const scopeKey = getUserScopeKey(userId);
  const docsPromise = summaryOnly
    ? db
        .collection('documents')
        .aggregate([
          { $match: { userId: scopeKey } },
          { $sort: { updatedAt: -1 } },
          {
            $project: {
              _id: 1,
              id: 1,
              title: 1,
              folderId: 1,
              sourceType: 1,
              sourceMeta: 1,
              sourceLang: 1,
              targetLang: 1,
              domain: 1,
              tone: 1,
              updatedAt: 1,
              summary: 1,
              blockCount: { $size: { $ifNull: ['$blocks', []] } }
            }
          }
        ])
        .toArray()
    : db.collection('documents').find({ userId: scopeKey }).sort({ updatedAt: -1 }).toArray();

  const [ws, docs] = await Promise.all([
    db.collection('workspaces').findOne({ _id: scopeKey }),
    docsPromise
  ]);

  const cleanDocs = docs.map(({ _id, userId: _uid, ...rest }) => ({
    ...rest,
    id: rest.id || String(_id),
    ...(summaryOnly ? { blocksLoaded: false } : { blocksLoaded: true })
  }));

  return {
    folders: Array.isArray(ws?.folders) && ws.folders.length ? ws.folders : EMPTY_STORE.folders,
    glossary: Array.isArray(ws?.glossary) ? ws.glossary : [],
    documents: cleanDocs
  };
}

async function getDocument(docId, userId = null) {
  if (!docId) return null;
  const db = await getMongoDb();
  if (!db) {
    const local = readLocalStoreSync(userId);
    const found = local.documents.find((d) => d.id === docId);
    return found ? { ...found, blocksLoaded: true } : null;
  }
  const scopeKey = getUserScopeKey(userId);
  const doc = await db.collection('documents').findOne({ _id: `${scopeKey}::${docId}` });
  if (!doc) return null;
  const { _id, userId: _uid, ...rest } = doc;
  return { ...rest, id: rest.id || String(docId), blocksLoaded: true };
}

async function createFolder(folder, userId = null) {
  const db = await getMongoDb();
  if (!db) {
    const store = readLocalStoreSync(userId);
    store.folders.push(folder);
    writeLocalStoreSync(store, userId);
    return folder;
  }

  const scopeKey = getUserScopeKey(userId);
  const existing = await db.collection('workspaces').findOne({ _id: scopeKey });
  const folders = Array.isArray(existing?.folders) && existing.folders.length
    ? [...existing.folders, folder]
    : [...EMPTY_STORE.folders, folder];

  await db.collection('workspaces').updateOne(
    { _id: scopeKey },
    {
      $set: { folders, updatedAt: new Date().toISOString() },
      $setOnInsert: { glossary: [] }
    },
    { upsert: true }
  );
  return folder;
}

async function upsertGlossaryTerm(entry, userId = null) {
  const db = await getMongoDb();
  if (!db) {
    const store = readLocalStoreSync(userId);
    const idx = store.glossary.findIndex((g) => g.source.toLowerCase() === entry.source.toLowerCase());
    const saved = { ...entry, id: idx >= 0 ? store.glossary[idx].id : entry.id };
    if (idx >= 0) store.glossary[idx] = saved;
    else store.glossary.unshift(saved);
    writeLocalStoreSync(store, userId);
    return saved;
  }

  const scopeKey = getUserScopeKey(userId);
  const existing = await db.collection('workspaces').findOne({ _id: scopeKey });
  const glossary = Array.isArray(existing?.glossary) ? [...existing.glossary] : [];
  const idx = glossary.findIndex((g) => g.source.toLowerCase() === entry.source.toLowerCase());
  const saved = { ...entry, id: idx >= 0 ? glossary[idx].id : entry.id };
  if (idx >= 0) glossary[idx] = saved;
  else glossary.unshift(saved);

  await db.collection('workspaces').updateOne(
    { _id: scopeKey },
    {
      $set: { glossary, updatedAt: new Date().toISOString() },
      $setOnInsert: { folders: EMPTY_STORE.folders }
    },
    { upsert: true }
  );
  return saved;
}

async function deleteGlossaryTerm(termId, userId = null) {
  const db = await getMongoDb();
  if (!db) {
    const store = readLocalStoreSync(userId);
    store.glossary = store.glossary.filter((g) => g.id !== termId);
    writeLocalStoreSync(store, userId);
    return { deleted: termId };
  }

  const scopeKey = getUserScopeKey(userId);
  await db.collection('workspaces').updateOne(
    { _id: scopeKey },
    { $pull: { glossary: { id: termId } }, $set: { updatedAt: new Date().toISOString() } }
  );
  return { deleted: termId };
}

async function saveDocument(doc, userId = null) {
  const db = await getMongoDb();
  if (!db) {
    const store = readLocalStoreSync(userId);
    const idx = store.documents.findIndex((d) => d.id === doc.id);
    if (idx >= 0) store.documents[idx] = doc;
    else store.documents.unshift(doc);
    writeLocalStoreSync(store, userId);
    return doc;
  }

  const scopeKey = getUserScopeKey(userId);
  const mongoId = `${scopeKey}::${doc.id}`;
  await db.collection('documents').updateOne(
    { _id: mongoId },
    { $set: { ...doc, userId: scopeKey } },
    { upsert: true }
  );
  return doc;
}

function resolveLocalPdfPath(docId, userId = null) {
  const scope = getUserScopeKey(userId);
  const hash = crypto.createHash('sha256').update(`${scope}::${docId}`).digest('hex').slice(0, 36);
  return path.join(PDF_FILES_DIR, `${hash}.pdf`);
}

async function saveDocumentPdf(docId, pdfBuffer, userId = null) {
  if (!docId || !Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
    throw new Error('File PDF không hợp lệ hoặc rỗng.');
  }
  if (pdfBuffer.length > MAX_PDF_BYTES) {
    throw new Error('File PDF vượt quá giới hạn lưu trữ đám mây (tối đa 13 MB).');
  }

  const db = await getMongoDb();
  if (!db) {
    if (!fs.existsSync(PDF_FILES_DIR)) fs.mkdirSync(PDF_FILES_DIR, { recursive: true });
    fs.writeFileSync(resolveLocalPdfPath(docId, userId), pdfBuffer);
    return { saved: true, size: pdfBuffer.length, engine: 'local-fs' };
  }

  const { Binary } = require('mongodb');
  const scopeKey = getUserScopeKey(userId);
  const mongoId = `${scopeKey}::${docId}`;
  await db.collection('pdf_files').updateOne(
    { _id: mongoId },
    {
      $set: {
        userId: scopeKey,
        docId: String(docId),
        size: pdfBuffer.length,
        data: new Binary(pdfBuffer),
        updatedAt: new Date().toISOString()
      }
    },
    { upsert: true }
  );

  // Auto-prune oldest cloud PDFs beyond MAX_CLOUD_PDFS_PER_USER so MongoDB Atlas Free (512 MB) stays healthy.
  // Translated document text & blocks remain 100% preserved in the documents collection.
  const excess = await db
    .collection('pdf_files')
    .find({ userId: scopeKey }, { projection: { _id: 1 } })
    .sort({ updatedAt: -1 })
    .skip(MAX_CLOUD_PDFS_PER_USER)
    .toArray()
    .catch(() => []);
  if (excess.length > 0) {
    await db
      .collection('pdf_files')
      .deleteMany({ _id: { $in: excess.map((r) => r._id) } })
      .catch(() => {});
  }

  return { saved: true, size: pdfBuffer.length, engine: 'mongodb' };
}

async function getDocumentPdf(docId, userId = null) {
  if (!docId) return null;
  const db = await getMongoDb();
  if (!db) {
    const p = resolveLocalPdfPath(docId, userId);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p);
  }

  const scopeKey = getUserScopeKey(userId);
  const rec = await db.collection('pdf_files').findOne({ _id: `${scopeKey}::${docId}` });
  if (!rec || !rec.data) return null;
  if (Buffer.isBuffer(rec.data)) return rec.data;
  if (typeof rec.data.value === 'function') {
    const v = rec.data.value(true);
    if (v && v.length > 0) return Buffer.isBuffer(v) ? v : Buffer.from(v);
  }
  if (rec.data.buffer) {
    const b = rec.data.buffer;
    if (b instanceof Uint8Array) {
      const len = typeof rec.data.position === 'number' && rec.data.position > 0 && rec.data.position <= b.byteLength ? rec.data.position : b.byteLength;
      return Buffer.from(b.buffer, b.byteOffset, len);
    }
    return Buffer.from(b);
  }
  return null;
}

async function deleteDocumentPdf(docId, userId = null) {
  if (!docId) return;
  const db = await getMongoDb();
  if (!db) {
    const p = resolveLocalPdfPath(docId, userId);
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
    return;
  }
  const scopeKey = getUserScopeKey(userId);
  await db.collection('pdf_files').deleteOne({ _id: `${scopeKey}::${docId}` }).catch(() => {});
}

async function deleteDocument(docId, userId = null) {
  const db = await getMongoDb();
  if (!db) {
    const store = readLocalStoreSync(userId);
    store.documents = store.documents.filter((d) => d.id !== docId);
    writeLocalStoreSync(store, userId);
    await deleteDocumentPdf(docId, userId);
    return { deleted: docId };
  }

  const scopeKey = getUserScopeKey(userId);
  await Promise.all([
    db.collection('documents').deleteOne({ _id: `${scopeKey}::${docId}` }),
    db.collection('pdf_files').deleteOne({ _id: `${scopeKey}::${docId}` })
  ]);
  return { deleted: docId };
}

// Backward-compatible helper for unit tests
async function writeStore(data, userId = null) {
  const db = await getMongoDb();
  if (!db) {
    writeLocalStoreSync(data, userId);
    return;
  }
  const scopeKey = getUserScopeKey(userId);
  await db.collection('workspaces').updateOne(
    { _id: scopeKey },
    { $set: { folders: data.folders || EMPTY_STORE.folders, glossary: data.glossary || [], updatedAt: new Date().toISOString() } },
    { upsert: true }
  );
}

/* ==========================================================================
   DAILY TRANSLATION QUOTA (per signed-in account; day = Vietnam time UTC+7)
   A "run" = one user-initiated translation job. Persisted in MongoDB (or data/usage/*.json locally)
   so it survives restarts and cannot be reset by reloading the page.
   ========================================================================== */
function vnDay(email = '') {
  const day = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  // Admin reset: change the USAGE_RESET_TOKEN env var (any new value) and every account starts today with a fresh quota.
  const token = String(process.env.USAGE_RESET_TOKEN || '').replace(/[^\w.-]/g, '').slice(0, 40);
  let key = token ? `${day}~${token}` : day;
  // Per-account reset: accounts listed in USAGE_RESET_USERS (comma-separated emails) get their own fresh counter;
  // change the list text (e.g. add a space-free tag after '#') to reset them again.
  const list = String(process.env.USAGE_RESET_USERS || '');
  const emails = list.split('#')[0].split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (email && emails.includes(String(email).trim().toLowerCase())) {
    key += `~u${crypto.createHash('sha256').update(list).digest('hex').slice(0, 8)}`;
  }
  return key;
}

function usageFilePath(userId) {
  const safeKey = crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 32);
  return path.join(DATA_DIR, 'usage', `${safeKey}.json`);
}

async function readUsage(userId, email = '') {
  const day = vnDay(email);
  const db = await getMongoDb();
  if (db) {
    const doc = await db.collection('usage').findOne({ _id: `${getUserScopeKey(userId)}::${day}` });
    return { day, runs: Array.isArray(doc?.runs) ? doc.runs : [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(usageFilePath(userId), 'utf8'));
    return parsed.day === day && Array.isArray(parsed.runs) ? { day, runs: parsed.runs } : { day, runs: [] };
  } catch {
    return { day, runs: [] };
  }
}

async function getTranslationUsage(userId, limit, email = '') {
  const { runs } = await readUsage(userId, email);
  return { used: runs.length, limit, remaining: Math.max(0, limit - runs.length) };
}

function ocrUsageFilePath(userId) {
  const safeKey = crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 32);
  return path.join(DATA_DIR, 'usage', `ocr_${safeKey}.json`);
}

/** Consumes one daily OCR call (persisted in MongoDB or local usage file so restarts do not reset it). */
async function takeOcrQuota(userId, limit, email = '') {
  if (limit <= 0) return false;
  const day = vnDay(email);
  const db = await getMongoDb();
  if (db) {
    const scopeKey = getUserScopeKey(userId);
    const id = `${scopeKey}::${day}`;
    const now = new Date();
    await db.collection('ocr_usage').updateOne(
      { _id: id },
      { $setOnInsert: { userId: scopeKey, day, count: 0, at: now } },
      { upsert: true }
    );
    const res = await db.collection('ocr_usage').findOneAndUpdate(
      { _id: id, count: { $lt: limit } },
      { $inc: { count: 1 }, $set: { at: now } },
      { returnDocument: 'after' }
    );
    const doc = res && res.value !== undefined ? res.value : res;
    return Boolean(doc);
  }
  const file = ocrUsageFilePath(userId);
  let rec = { day, count: 0 };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.day === day) rec = parsed;
  } catch {
    // ignore
  }
  if (rec.count >= limit) return false;
  rec.count += 1;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rec), 'utf8');
  return true;
}

/** Consumes one daily run atomically. Returns { ok:false, used, limit } when the quota is exhausted. */
async function takeTranslationRun(userId, limit, email = '') {
  if (limit <= 0) return { ok: false, used: 0, limit: 0, remaining: 0 };
  const day = vnDay(email);
  const runId = crypto.randomBytes(12).toString('hex');
  const db = await getMongoDb();
  if (db) {
    const scopeKey = getUserScopeKey(userId);
    const id = `${scopeKey}::${day}`;
    const nowIso = new Date().toISOString();
    await db.collection('usage').updateOne(
      { _id: id },
      { $setOnInsert: { runs: [], userId: scopeKey, day, updatedAt: nowIso } },
      { upsert: true }
    );
    const res = await db.collection('usage').findOneAndUpdate(
      { _id: id, [`runs.${limit - 1}`]: { $exists: false } },
      { $push: { runs: runId }, $set: { updatedAt: nowIso } },
      { returnDocument: 'after' }
    );
    const updated = res && res.value !== undefined ? res.value : res;
    if (!updated) {
      const cur = await readUsage(userId, email);
      return { ok: false, used: cur.runs.length, limit, remaining: 0 };
    }
    const used = Array.isArray(updated.runs) ? updated.runs.length : 1;
    return { ok: true, runId, used, limit, remaining: Math.max(0, limit - used) };
  }

  const { runs } = await readUsage(userId, email);
  if (runs.length >= limit) return { ok: false, used: runs.length, limit, remaining: 0 };
  const next = [...runs, runId];
  const file = usageFilePath(userId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ day, runs: next }), 'utf8');
  return { ok: true, runId, used: next.length, limit, remaining: limit - next.length };
}

async function hasTranslationRun(userId, runId, email = '') {
  if (!runId || typeof runId !== 'string') return false;
  const { runs } = await readUsage(userId, email);
  return runs.includes(runId);
}


/* ==========================================================================
   ADMIN VIEW (read-only): list accounts, their documents, and original PDFs
   ========================================================================== */
function summarizeDoc(d, blockCount) {
  const blocks = Array.isArray(d.blocks) ? d.blocks : null;
  return {
    id: d.id,
    title: d.title || '',
    fileName: d.sourceMeta?.fileName || '',
    pages: d.sourceMeta?.pages || null,
    sourceType: d.sourceType || '',
    sourceLang: d.sourceLang || '',
    targetLang: d.targetLang || '',
    domain: d.domain || '',
    tone: d.tone || '',
    updatedAt: d.updatedAt || '',
    blockCount: blockCount != null ? blockCount : blocks ? blocks.length : 0
  };
}

async function adminListUsers() {
  const db = await getMongoDb();
  const today = vnDay();
  if (!db) {
    const dir = path.join(DATA_DIR, 'profiles');
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch {}
    const users = [];
    for (const f of files) {
      let p; try { p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
      if (!p.sub) continue;
      const docs = readLocalStoreSync(p.sub).documents;
      let usedToday = 0;
      try {
        const u = JSON.parse(fs.readFileSync(usageFilePath(p.sub), 'utf8'));
        if (u.day === today && Array.isArray(u.runs)) usedToday = u.runs.length;
      } catch {}
      const last = docs.map((d) => d.updatedAt || '').sort().pop() || '';
      users.push({ ...p, docCount: docs.length, lastDocAt: last, runsToday: usedToday, runsTotal: null });
    }
    return users.sort((a, b) => String(b.lastLoginAt).localeCompare(String(a.lastLoginAt)));
  }
  const [profiles, docAgg, usageAgg] = await Promise.all([
    db.collection('users').find({}).toArray(),
    db.collection('documents').aggregate([
      { $group: { _id: '$userId', docCount: { $sum: 1 }, lastDocAt: { $max: '$updatedAt' } } }
    ]).toArray(),
    db.collection('usage').aggregate([
      { $group: { _id: '$userId', runsTotal: { $sum: { $size: { $ifNull: ['$runs', []] } } } } }
    ]).toArray()
  ]);
  const dmap = new Map(docAgg.map((x) => [x._id, x]));
  const umap = new Map(usageAgg.map((x) => [x._id, x]));
  const todayDocs = await db.collection('usage').find({ day: { $regex: '^' + today.slice(0, 10) } }).toArray().catch(() => []);
  const tmap = new Map();
  for (const x of todayDocs) tmap.set(x.userId, Math.max(tmap.get(x.userId) || 0, Array.isArray(x.runs) ? x.runs.length : 0));
  return profiles.map((p) => {
    const key = getUserScopeKey(p._id);
    return {
      sub: String(p._id), email: p.email || '', name: p.name || '', picture: p.picture || '',
      createdAt: p.createdAt || '', lastLoginAt: p.lastLoginAt || '',
      docCount: dmap.get(key)?.docCount || 0,
      lastDocAt: dmap.get(key)?.lastDocAt || '',
      runsToday: tmap.get(key) || 0,
      runsTotal: umap.get(key)?.runsTotal || 0
    };
  }).sort((a, b) => String(b.lastLoginAt).localeCompare(String(a.lastLoginAt)));
}

async function adminListUserDocuments(sub) {
  const db = await getMongoDb();
  if (!db) return readLocalStoreSync(sub).documents.map((d) => summarizeDoc(d)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const rows = await db.collection('documents').aggregate([
    { $match: { userId: getUserScopeKey(sub) } },
    { $sort: { updatedAt: -1 } },
    { $project: { id: 1, title: 1, sourceType: 1, sourceMeta: 1, sourceLang: 1, targetLang: 1, domain: 1, tone: 1, updatedAt: 1, blockCount: { $size: { $ifNull: ['$blocks', []] } } } }
  ]).toArray();
  return rows.map((d) => summarizeDoc({ ...d, id: d.id || String(d._id).split('::').pop() }, d.blockCount));
}

async function adminGetUserDocument(sub, docId) {
  const db = await getMongoDb();
  if (!db) return readLocalStoreSync(sub).documents.find((d) => d.id === docId) || null;
  const d = await db.collection('documents').findOne({ _id: getUserScopeKey(sub) + '::' + docId });
  if (!d) return null;
  const { _id, userId: _u, ...rest } = d;
  return { ...rest, id: rest.id || docId };
}

/* ---- lookup cache (dictionary / Wikipedia answers shared by every user); undefined/no-op without MongoDB ---- */
const LOOKUP_KEY_MAX = 300;
async function lookupCacheGet(key) {
  const db = await getMongoDb();
  if (!db) return undefined;
  const d = await db.collection('lookup_cache').findOne({ _id: String(key).slice(0, LOOKUP_KEY_MAX) });
  return d ? { t: d.t, v: d.v === undefined ? null : d.v } : undefined;
}
async function lookupCacheGetMany(keys) {
  const out = new Map();
  const db = await getMongoDb();
  if (!db || !keys.length) return out;
  const ids = keys.map((k) => String(k).slice(0, LOOKUP_KEY_MAX));
  const docs = await db.collection('lookup_cache').find({ _id: { $in: ids } }).toArray();
  for (const d of docs) out.set(d._id, { t: d.t, v: d.v === undefined ? null : d.v });
  return out;
}
async function lookupCacheSet(key, e) {
  const db = await getMongoDb();
  if (!db) return;
  await db.collection('lookup_cache').updateOne(
    { _id: String(key).slice(0, LOOKUP_KEY_MAX) },
    { $set: { t: e.t, v: e.v === undefined ? null : e.v, at: new Date(e.t) } },
    { upsert: true }
  );
}

/* ==========================================================================
   MASSIVE MULTILINGUAL DICTIONARY COLLECTION (MongoDB Atlas: dictionary_entries)
   - Supports 170k–1M+ entries (Kaikki/Wiktionary, skypediacode EN-VI, FreeDict)
   - Indexed O(log N) lookup in <10ms with 0 MB RAM footprint on Render Free!
   ========================================================================== */
async function lookupMongoDictionary(word, sourceLang = 'en', targetLang = 'vi') {
  const db = await getMongoDb();
  if (!db) return null;
  const wordLower = String(word || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!wordLower || wordLower.length > 96) return null;
  const sl = String(sourceLang || 'en').toLowerCase().split('-')[0];
  const tl = String(targetLang || 'vi').toLowerCase().split('-')[0];

  const col = db.collection('dictionary_entries');
  // 1) Exact language-pair match first, 2) source-language monolingual entry fallback
  let doc = await col.findOne({ _id: `${sl}|${tl}|${wordLower}` });
  if (!doc) doc = await col.findOne({ sl, tl, wordLower });
  if (!doc) doc = await col.findOne({ sl, wordLower });
  if (!doc) return null;

  return {
    word: doc.word || word,
    lang: doc.sl || sl,
    ipa: doc.ipa || '',
    audio: doc.audio || '',
    entries: Array.isArray(doc.entries) ? doc.entries : [],
    synonyms: Array.isArray(doc.synonyms) ? doc.synonyms : [],
    translations: Array.isArray(doc.translations) ? doc.translations : [],
    examples: Array.isArray(doc.examples) ? doc.examples : [],
    source: doc.source || 'atlas-dict',
    url: doc.url || `https://en.wiktionary.org/wiki/${encodeURIComponent(wordLower)}`
  };
}

async function bulkUpsertMongoDictionary(records = []) {
  const db = await getMongoDb();
  if (!db || !records.length) return { upserted: 0, modified: 0 };
  const col = db.collection('dictionary_entries');
  const ops = [];
  for (const r of records) {
    const word = String(r.word || '').trim();
    const wordLower = word.toLowerCase().replace(/\s+/g, ' ');
    const sl = String(r.sl || 'en').toLowerCase().split('-')[0];
    const tl = String(r.tl || 'vi').toLowerCase().split('-')[0];
    if (!wordLower) continue;
    const id = `${sl}|${tl}|${wordLower}`.slice(0, 260);
    ops.push({
      updateOne: {
        filter: { _id: id },
        update: {
          $set: {
            word,
            wordLower,
            sl,
            tl,
            ipa: r.ipa || '',
            audio: r.audio || '',
            entries: Array.isArray(r.entries) ? r.entries.slice(0, 5) : [],
            synonyms: Array.isArray(r.synonyms) ? r.synonyms.slice(0, 8) : [],
            translations: Array.isArray(r.translations) ? r.translations.slice(0, 10) : [],
            examples: Array.isArray(r.examples) ? r.examples.slice(0, 4) : [],
            source: r.source || 'atlas-dict',
            url: r.url || '',
            updatedAt: new Date()
          }
        },
        upsert: true
      }
    });
  }
  if (!ops.length) return { upserted: 0, modified: 0 };
  const res = await col.bulkWrite(ops, { ordered: false });
  return { upserted: res.upsertedCount || 0, modified: res.modifiedCount || 0 };
}

async function getMongoDictionaryStats() {
  const db = await getMongoDb();
  if (!db) return { connected: false, count: 0 };
  const count = await db.collection('dictionary_entries').estimatedDocumentCount().catch(() => 0);
  return { connected: true, count };
}

async function closeStorage() {
  if (mongoClient) {
    try {
      await mongoClient.close();
    } catch {
      // ignore
    }
    mongoClient = null;
    mongoDb = null;
    mongoConnectPromise = null;
  }
}

module.exports = {
  closeStorage,
  lookupCacheGet,
  lookupCacheGetMany,
  lookupCacheSet,
  lookupMongoDictionary,
  bulkUpsertMongoDictionary,
  getMongoDictionaryStats,
  adminListUsers,
  adminListUserDocuments,
  adminGetUserDocument,
  getTranslationUsage,
  takeTranslationRun,
  hasTranslationRun,
  takeOcrQuota,
  readWorkspace,
  readStore,
  getDocument,
  writeStore,
  createFolder,
  upsertGlossaryTerm,
  deleteGlossaryTerm,
  saveDocument,
  deleteDocument,
  saveDocumentPdf,
  getDocumentPdf,
  deleteDocumentPdf,
  upsertUserProfile,
  getStorageStatus,
  EMPTY_STORE
};
