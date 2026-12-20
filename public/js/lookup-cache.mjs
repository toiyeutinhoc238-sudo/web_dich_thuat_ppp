/**
 * Two-level cache for dictionary / Wikipedia lookups, shared by the browser and the Node server.
 *  level 1: memory (this process / this tab)
 *  level 2: a persistent backend — IndexedDB in the browser (so words already looked up still work OFFLINE),
 *           MongoDB on the server (shared by every user, survives restarts; see lib/lookup.js)
 * Entries are { t: savedAt, v: value }. A value of null is a real answer ("no such article") and is cached too;
 * failures are never cached. `stale: true` reads accept entries older than the TTL (used when the network is down).
 */
const TTL = 30 * 24 * 3600 * 1000;
const MEM_MAX = 5000;
const mem = new Map();
let backend = null;

export function setBackend(b) {
  backend = b;
}

const fresh = (e) => e && Date.now() - e.t <= TTL;

function remember(key, e) {
  if (mem.size >= MEM_MAX) mem.delete(mem.keys().next().value);
  mem.set(key, e);
}

/** @returns {Promise<{v:any, stale?:boolean}|undefined>} undefined = nothing usable */
export async function cget(key, { stale = false } = {}) {
  const m = mem.get(key);
  if (fresh(m)) return { v: m.v };
  let e = m;
  if (backend) {
    try {
      const b = await backend.get(key);
      if (b) e = b;
    } catch {
      /* backend trouble is not fatal */
    }
  }
  if (!e) return undefined;
  if (fresh(e)) {
    remember(key, e);
    return { v: e.v };
  }
  return stale ? { v: e.v, stale: true } : undefined;
}

/** Many keys at once (one round trip on MongoDB). Returns Map(key -> {v, stale?}) for the usable ones. */
export async function cgetMany(keys, { stale = false } = {}) {
  const out = new Map();
  const missing = [];
  for (const k of keys) {
    const m = mem.get(k);
    if (fresh(m)) out.set(k, { v: m.v });
    else missing.push(k);
  }
  if (missing.length && backend) {
    try {
      const got = backend.getMany ? await backend.getMany(missing) : new Map(await Promise.all(missing.map(async (k) => [k, await backend.get(k)])));
      for (const [k, e] of got) {
        if (!e) continue;
        if (fresh(e)) {
          remember(k, e);
          out.set(k, { v: e.v });
        } else if (stale) out.set(k, { v: e.v, stale: true });
      }
    } catch {
      /* ignore */
    }
  }
  return out;
}

export async function cset(key, v) {
  const e = { t: Date.now(), v };
  remember(key, e);
  if (backend) {
    try {
      await backend.set(key, e);
    } catch {
      /* ignore */
    }
  }
  return v;
}

/* ---------------------------------------------------------------- browser backend: IndexedDB */
function idbBackend() {
  const NAME = 'ppp_lookup_cache_v1';
  let dbp = null;
  const open = () =>
    (dbp ||= new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  return {
    async get(key) {
      const db = await open();
      return new Promise((resolve) => {
        const r = db.transaction('kv', 'readonly').objectStore('kv').get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(undefined);
      });
    },
    async set(key, e) {
      const db = await open();
      return new Promise((resolve) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(e, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  };
}

if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
  try {
    setBackend(idbBackend());
  } catch {
    /* private mode: memory only */
  }
}
