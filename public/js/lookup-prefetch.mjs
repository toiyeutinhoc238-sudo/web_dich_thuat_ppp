/**
 * Offline preparation: after a document is translated / opened, quietly look up its notable terms and words so that the
 * term popover keeps working without a network. Everything lands in the shared lookup cache (IndexedDB here, MongoDB on
 * the server). Low priority: two requests at a time with a pause, stops when the user leaves the document or goes offline.
 */
import { suggestGlossary, lookupTerm } from './wikimedia.mjs';
import { lookupWord, topWords } from './dictionary.mjs';

const TEXT_TYPES = new Set(['paragraph', 'heading', 'title', 'bullet', 'caption', 'note-line', 'abstract']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @returns {Promise<number>} how many entries are now available offline */
export async function prefetchLookups(doc, { remote = null, isCancelled = () => false, maxTerms = 30, maxWords = 50 } = {}) {
  const text = (doc?.blocks || [])
    .filter((b) => TEXT_TYPES.has(b.type) && typeof b.source === 'string')
    .map((b) => b.source)
    .join('\n')
    .slice(0, 80000);
  if (text.length < 200) return 0;
  const sl = doc.sourceLang && doc.sourceLang !== 'auto' ? doc.sourceLang : 'en';
  const tl = doc.targetLang || 'vi';
  const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!online()) return 0;

  const jobs = [];
  const hints = await suggestGlossary(text, sl, tl, maxTerms).catch(() => []);
  for (const h of hints) jobs.push(() => lookupTerm(h.source, sl, tl, { remote }));
  for (const w of topWords(text, maxWords)) jobs.push(() => lookupWord(w, sl, tl, { remote }));

  let ok = 0;
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length && !isCancelled() && online()) {
      const job = jobs[cursor++];
      try {
        if (await job()) ok++;
      } catch {
        /* one failed lookup must not stop the rest */
      }
      await sleep(120);
    }
  };
  await Promise.all([worker(), worker()]);
  return ok;
}
