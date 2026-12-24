/**
 * Translation Memory (TM) & Glossary CSV/JSON Exchange Engine
 * - Persists verified paragraph translations in IndexedDB (`ppp_tm_v1`) keyed by
 *   sourceLang + targetLang + domain + tone + glossarySignature + reflection + normalized source.
 * - Returns exact matches in < 5ms so re-translating after adding 1-2 Glossary terms or translating
 *   repeated headings/boilerplate across papers avoids redundant AI calls and keeps terminology 100% consistent.
 */

import { isRunawayTranslation } from './translation-checks.mjs';

const TM_DB_NAME = 'ppp_tm_v1';
const TM_STORE = 'segments';
const TM_MAX_ENTRIES = 8000;

function fnv1aHash(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function normalizeTmSource(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

export function buildGlossarySignature(glossary = []) {
  if (!Array.isArray(glossary) || !glossary.length) return '0';
  const sorted = glossary
    .map((g) => `${String(g.source || '').trim().toLowerCase()}=${g.mode || 'keep'}:${String(g.target || '').trim().toLowerCase()}`)
    .sort()
    .join('|');
  return `${glossary.length}_${fnv1aHash(sorted)}`;
}

export function makeTmKey(sourceText, options = {}) {
  const norm = normalizeTmSource(sourceText);
  const srcLang = String(options.sourceLang || 'auto').toLowerCase();
  const tgtLang = String(options.targetLang || 'vi').toLowerCase();
  const domain = String(options.domain || 'general').toLowerCase();
  const tone = String(options.tone || 'formal').toLowerCase();
  const refl = options.reflection ? 'r1' : 'r0';
  const gSig = buildGlossarySignature(options.glossary || []);
  // "v2": older entries may be free-engine output stored as if a model had written it, or made by a model since retired
  return `v2|${srcLang}>${tgtLang}|${domain}|${tone}|${refl}|${gSig}|${norm.length}|${fnv1aHash(norm)}`;
}

function openTmDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(TM_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(TM_STORE)) {
          const store = db.createObjectStore(TM_STORE, { keyPath: 'k' });
          store.createIndex('at', 'at', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// Fast in-memory L1 mirror for instant lookups (works in Node tests too)
const memTm = new Map();

function isCacheableTmBlock(b) {
  if (!b || typeof b.source !== 'string') return false;
  if (['figure', 'math', 'table', 'masthead', 'authors', 'pagenote'].includes(b.type)) return false;
  const s = normalizeTmSource(b.source);
  return s.length >= 12 && s.length <= 4000;
}

/**
 * Look up blocks in Translation Memory.
 * Returns { hits: Map(blockId -> translatedString), hitCount }
 */
export async function lookupTmBlocks(blocks, options = {}) {
  const hits = new Map();
  if (!Array.isArray(blocks) || !blocks.length) return { hits, hitCount: 0 };

  const candidates = [];
  for (const b of blocks) {
    if (!isCacheableTmBlock(b)) continue;
    const key = makeTmKey(b.source, options);
    const norm = normalizeTmSource(b.source);
    const l1 = memTm.get(key);
    if (l1 && l1.src === norm && l1.trg && !isRunawayTranslation(norm, l1.trg)) {
      hits.set(b.id, l1.trg);
    } else {
      candidates.push({ id: b.id, key, norm });
    }
  }

  if (candidates.length) {
    const db = await openTmDb();
    if (db) {
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(TM_STORE, 'readonly');
          const store = tx.objectStore(TM_STORE);
          for (const c of candidates) {
            const req = store.get(c.key);
            req.onsuccess = () => {
              const rec = req.result;
              if (rec && rec.src === c.norm && typeof rec.trg === 'string' && rec.trg.trim() && !isRunawayTranslation(c.norm, rec.trg)) {
                hits.set(c.id, rec.trg);
                memTm.set(c.key, { src: rec.src, trg: rec.trg });
              }
            };
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }
  }

  return { hits, hitCount: hits.size };
}

/**
 * Persist translated blocks into Translation Memory (L1 + IndexedDB).
 */
export async function storeTmBlocks(blocks, options = {}) {
  if (!Array.isArray(blocks) || !blocks.length) return 0;
  const now = Date.now();
  const rows = [];

  for (const b of blocks) {
    if (!isCacheableTmBlock(b)) continue;
    // free-engine output (browser or server fallback) is not kept: a later model translation must replace it
    if (b.translatedBy) continue;
    if (typeof b.translated !== 'string' || !b.translated.trim()) continue;
    const normSrc = normalizeTmSource(b.source);
    const normTrg = b.translated.trim();
    if (normTrg === normSrc && options.sourceLang !== options.targetLang) continue;
    if (isRunawayTranslation(normSrc, normTrg)) continue;
    const key = makeTmKey(b.source, options);
    memTm.set(key, { src: normSrc, trg: normTrg });
    rows.push({ k: key, src: normSrc, trg: normTrg, at: now });
  }

  if (!rows.length) return 0;

  // Trim L1 memory cap
  if (memTm.size > 4000) {
    const excess = memTm.size - 3200;
    let i = 0;
    for (const k of memTm.keys()) {
      memTm.delete(k);
      if (++i >= excess) break;
    }
  }

  const db = await openTmDb();
  if (db) {
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(TM_STORE, 'readwrite');
        const store = tx.objectStore(TM_STORE);
        for (const r of rows) store.put(r);
        // Opportunistic cap pruning
        const countReq = store.count();
        countReq.onsuccess = () => {
          const total = countReq.result || 0;
          if (total > TM_MAX_ENTRIES) {
            let toDelete = total - TM_MAX_ENTRIES;
            const curReq = store.index('at').openCursor();
            curReq.onsuccess = (ev) => {
              const cur = ev.target.result;
              if (cur && toDelete > 0) {
                cur.delete();
                toDelete--;
                cur.continue();
              }
            };
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  return rows.length;
}

/* ==========================================================================
   GLOSSARY CSV / JSON EXPORT & IMPORT
   ========================================================================== */
function csvCell(val) {
  const s = String(val ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportGlossaryCsv(glossary = []) {
  const header = 'source,mode,target,domain';
  const lines = (glossary || []).map((g) =>
    [csvCell(g.source), csvCell(g.mode || 'keep'), csvCell(g.target || ''), csvCell(g.domain || 'general')].join(',')
  );
  return '\uFEFF' + [header, ...lines].join('\r\n');
}

function parseCsvRow(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseGlossaryImport(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  // JSON array support
  if (text.startsWith('[') || text.startsWith('{')) {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.glossary) ? parsed.glossary : [];
    return list
      .filter((x) => x && typeof x.source === 'string' && x.source.trim())
      .map((x) => ({
        source: x.source.trim(),
        mode: x.mode === 'fixed' && x.target ? 'fixed' : 'keep',
        target: x.mode === 'fixed' ? String(x.target || '').trim() : '',
        domain: String(x.domain || 'general').trim() || 'general'
      }));
  }

  // CSV support (source,mode,target,domain)
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = parseCsvRow(lines[i]);
    if (i === 0 && /^source$/i.test(cols[0] || '')) continue;
    const source = (cols[0] || '').trim();
    if (!source) continue;
    const rawMode = (cols[1] || '').toLowerCase();
    const target = (cols[2] || '').trim();
    const mode = rawMode === 'fixed' || (rawMode !== 'keep' && target) ? 'fixed' : 'keep';
    const domain = (cols[3] || 'general').trim() || 'general';
    out.push({ source, mode, target: mode === 'fixed' ? target : '', domain });
  }
  return out;
}
