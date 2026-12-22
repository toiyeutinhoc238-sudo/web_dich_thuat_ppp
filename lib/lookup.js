'use strict';
/**
 * Server side of the dictionary / Wikipedia lookups: loads the shared ES modules from public/js once, and plugs MongoDB in
 * as their persistent cache (collection `lookup_cache`, entries expire by themselves after 60 days). Without MongoDB the
 * lookups still work with the in-memory cache only.
 */
const path = require('path');
const { pathToFileURL } = require('url');
const store = require('./store');

let modsPromise = null;

function loadLookup() {
  if (!modsPromise) {
    modsPromise = (async () => {
      const dir = path.join(__dirname, '..', 'public', 'js');
      const imp = (f) => import(pathToFileURL(path.join(dir, f)).href);
      const [cache, wiki, dict, papers] = await Promise.all([imp('lookup-cache.mjs'), imp('wikimedia.mjs'), imp('dictionary.mjs'), imp('paper-search.mjs')]);
      cache.setBackend({
        get: (key) => store.lookupCacheGet(key),
        getMany: (keys) => store.lookupCacheGetMany(keys),
        set: (key, e) => store.lookupCacheSet(key, e)
      });
      if (typeof dict.setMongoLookup === 'function') {
        dict.setMongoLookup((w, sl, tl) => store.lookupMongoDictionary(w, sl, tl));
      }
      return { wiki, dict, papers };
    })().catch((err) => {
      modsPromise = null;
      throw err;
    });
  }
  return modsPromise;
}

module.exports = { loadLookup };
