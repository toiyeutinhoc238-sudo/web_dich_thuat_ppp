const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

// Clean initial workspace state — zero mock/seed documents or fake glossary terms
const EMPTY_STORE = {
  folders: [
    { id: 'all', name: 'Tất cả tài liệu', icon: 'layers', system: true }
  ],
  glossary: [],
  documents: []
};

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify(EMPTY_STORE, null, 2), 'utf8');
  }
}

function readStore() {
  ensureStore();
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      folders: Array.isArray(parsed.folders) && parsed.folders.length ? parsed.folders : EMPTY_STORE.folders,
      glossary: Array.isArray(parsed.glossary) ? parsed.glossary : [],
      documents: Array.isArray(parsed.documents) ? parsed.documents : []
    };
  } catch {
    fs.writeFileSync(STORE_PATH, JSON.stringify(EMPTY_STORE, null, 2), 'utf8');
    return JSON.parse(JSON.stringify(EMPTY_STORE));
  }
}

function writeStore(data) {
  ensureStore();
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), 'utf8');
}

module.exports = {
  readStore,
  writeStore,
  EMPTY_STORE
};
