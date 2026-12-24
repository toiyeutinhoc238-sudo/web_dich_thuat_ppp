'use strict';
/**
 * Per-account limits that keep a public deployment alive: how much one account may send to the shared AI key in a day,
 * and how much of the small free MongoDB (512 MB) it may fill. Every number can be changed with an environment variable.
 */
const MB = 1024 * 1024;

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const env = process.env;

const LIMITS = Object.freeze({
  // AI use
  charsPerRequest: positive(env.MAX_CHARS_PER_TRANSLATE_REQUEST, 200000), // the app sends about 12,000 per request
  blocksPerRequest: positive(env.MAX_BLOCKS_PER_TRANSLATE_REQUEST, 600), // the app sends 40 or fewer
  translateCharsPerDay: positive(env.DAILY_TRANSLATE_CHARS, 2000000), // about 500 pages
  translateRequestsPerDay: positive(env.DAILY_TRANSLATE_REQUESTS, 1000),
  translateRequestsPerMinute: positive(env.TRANSLATE_REQUESTS_PER_MINUTE, 240),
  assistPerDay: positive(env.DAILY_ASSIST_LIMIT, 60), // summary and chat together
  explainPerDay: positive(env.DAILY_EXPLAIN_LIMIT, 150), // every text selection asks for one, so it has its own count
  defensePerDay: positive(env.DAILY_DEFENSE_LIMIT, 80), // mock defense: a 9-question session takes about a dozen calls

  // storage
  documentBytes: positive(env.MAX_DOCUMENT_MB, 6) * MB, // a 150-page paper is about 3 MB
  userDocumentBytes: positive(env.MAX_USER_DOCUMENTS_MB, 40) * MB,
  userPdfBytes: positive(env.MAX_USER_PDF_MB, 30) * MB,
  userPdfCount: Math.max(2, positive(env.MAX_CLOUD_PDFS_PER_USER, 8)),
  translationCacheEntries: positive(env.TRANSLATION_CACHE_MAX_ENTRIES, 40000), // shared cache, ~40 MB when full
  pdfBudgetBytes: positive(env.PDF_STORAGE_BUDGET_MB, 200) * MB, // all accounts together
  databaseSoftBytes: positive(env.DB_SOFT_LIMIT_MB, 420) * MB, // above this the lookup cache goes first, then old PDFs
  databaseHardBytes: positive(env.DB_HARD_LIMIT_MB, 480) * MB // above this nothing new is stored
});

/** Error the HTTP layer turns into a 4xx answer with a machine-readable code. */
function limitError(message, code, statusCode = 413) {
  return Object.assign(new Error(message), { code, statusCode });
}

/**
 * Which stored original PDFs to delete so the saving account stays within its share and all PDFs within the budget.
 * rows: [{ _id, userId, size, updatedAt }]. The file just saved (keepId) is never chosen. Only the original PDF goes:
 * the translated document itself is stored separately and stays.
 */
function planPdfPrune(rows, { userId, keepId, userMaxCount, userMaxBytes, globalMaxBytes }) {
  const newestFirst = [...rows].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const drop = new Set();
  const sizeOf = (r) => Number(r.size) || 0;

  let count = 0;
  let bytes = 0;
  const mine = newestFirst.filter((r) => r.userId === userId).sort((a, b) => (b._id === keepId) - (a._id === keepId));
  for (const r of mine) {
    if (r._id !== keepId && (count + 1 > userMaxCount || bytes + sizeOf(r) > userMaxBytes)) {
      drop.add(r._id);
      continue;
    }
    count += 1;
    bytes += sizeOf(r);
  }

  let total = newestFirst.reduce((n, r) => (drop.has(r._id) ? n : n + sizeOf(r)), 0);
  for (let i = newestFirst.length - 1; i >= 0 && total > globalMaxBytes; i--) {
    const r = newestFirst[i];
    if (drop.has(r._id) || r._id === keepId) continue;
    drop.add(r._id);
    total -= sizeOf(r);
  }
  return [...drop];
}

module.exports = { LIMITS, MB, limitError, planPdfPrune };
