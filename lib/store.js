const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_DIR = path.join(DATA_DIR, 'users');

// Clean initial workspace state — zero mock/seed documents or fake glossary terms
const EMPTY_STORE = {
  folders: [
    { id: 'all', name: 'Tất cả tài liệu', icon: 'layers', system: true }
  ],
  glossary: [],
  documents: []
};

function resolveStorePath(userId = null) {
  if (userId) {
    const safeKey = crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 32);
    return path.join(USERS_DIR, `${safeKey}.json`);
  }
  return path.join(DATA_DIR, 'guest.json');
}

function ensureStore(storePath) {
  const dir = path.dirname(storePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(storePath)) {
    fs.writeFileSync(storePath, JSON.stringify(EMPTY_STORE, null, 2), 'utf8');
  }
}

function readStore(userId = null) {
  const storePath = resolveStorePath(userId);
  ensureStore(storePath);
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

function writeStore(data, userId = null) {
  const storePath = resolveStorePath(userId);
  ensureStore(storePath);
  fs.writeFileSync(storePath, JSON.stringify(data, null, 2), 'utf8');
}

module.exports = {
  readStore,
  writeStore,
  EMPTY_STORE
};
