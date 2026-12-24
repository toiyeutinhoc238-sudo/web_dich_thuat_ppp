import { localEngine } from './local-engine.js';
import { exportMarkdown, exportBilingualMarkdown, safeFileStem } from './text-export.mjs';
import { exportTranslatedLatex } from './rosettex-pipeline.js';
import { localTranscribe } from './local-ocr.js';
import { hasConfiguredApiKey, ocrFigureWithGemini, ocrPageWithGemini, transcribeMathWithGemini, extractNamesWithGemini } from './gemini-client.js';

const SESSION_TOKEN_KEY = 'ppp_session_token_v1';
const PDF_IDB_NAME = 'ppp_pdf_files_v1';
const PDF_IDB_STORE = 'pdfs';

function openPdfDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    const req = indexedDB.open(PDF_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PDF_IDB_STORE)) {
        db.createObjectStore(PDF_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function savePdfLocal(docId, arrayBuffer) {
  try {
    const db = await openPdfDb();
    if (!db || !docId || !arrayBuffer) return;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PDF_IDB_STORE, 'readwrite');
      tx.objectStore(PDF_IDB_STORE).put(arrayBuffer.slice(0), String(docId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore IndexedDB quota/private-mode errors
  }
}

async function getPdfLocal(docId) {
  try {
    const db = await openPdfDb();
    if (!db || !docId) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PDF_IDB_STORE, 'readonly');
      const req = tx.objectStore(PDF_IDB_STORE).get(String(docId));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function deletePdfLocal(docId) {
  try {
    const db = await openPdfDb();
    if (!db || !docId) return;
    try { db.transaction(PDF_IDB_STORE, 'readwrite').objectStore(PDF_IDB_STORE).delete('docx_' + String(docId)); } catch {}
    await new Promise((resolve) => {
      const tx = db.transaction(PDF_IDB_STORE, 'readwrite');
      tx.objectStore(PDF_IDB_STORE).delete(String(docId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

const isStaticHosting =
  typeof window !== 'undefined' &&
  (window.location.hostname.endsWith('github.io') || window.location.protocol === 'file:');

let useLocalFallback = isStaticHosting;

export function getSavedSessionToken() {
  try {
    return (localStorage.getItem(SESSION_TOKEN_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveSessionToken(token) {
  try {
    const clean = String(token || '').trim();
    if (clean) localStorage.setItem(SESSION_TOKEN_KEY, clean);
    else localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function clearSavedSessionToken() {
  try {
    localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
}

async function requestJson(url, options = {}) {
  const token = getSavedSessionToken();
  const authHeader = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...authHeader, ...(options.headers || {}) },
    ...options
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || '';
    err.sessionExpired = Boolean(data.sessionExpired);
    err.isHttpError = true;
    if (res.status === 401 && typeof window !== 'undefined') {
      if (err.sessionExpired || err.code === 'SESSION_EXPIRED') {
        clearSavedSessionToken();
      }
      window.dispatchEvent(
        new CustomEvent('ppp:auth-required', {
          detail: {
            expired: Boolean(data.sessionExpired || data.code === 'SESSION_EXPIRED'),
            message: err.message
          }
        })
      );
    }
    throw err;
  }
  const data = await res.json();
  if (url === '/api/state' && !data.user && data.sessionExpired) {
    clearSavedSessionToken();
  }
  return data;
}

async function withFallback(serverCall, localCall) {
  if (useLocalFallback) {
    return localCall();
  }
  try {
    return await serverCall();
  } catch (err) {
    // NEVER bypass backend HTTP errors (especially 401 Auth Required / Session Expired) via local fallback!
    if (err?.isHttpError || err?.status) {
      throw err;
    }
    // On real backend origins (Render / localhost), retry once instead of dropping to empty local mode
    if (!isStaticHosting) {
      await new Promise((r) => setTimeout(r, 900));
      return await serverCall();
    }
    useLocalFallback = true;
    return localCall();
  }
}

// ---- Daily translation quota (default 5 runs / account / day). Server enforces it; static hosting uses a local counter ----
const DAILY_LIMIT_FALLBACK = 5;
let currentRunId = null;

function localRunKey(sub) {
  return `ppp_daily_runs_v1:${sub || 'anon'}`;
}

async function beginLocalRun() {
  const st = await localEngine.getState();
  const key = localRunKey(st.user?.sub);
  const day = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
  let rec = { day, count: 0 };
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || 'null');
    if (parsed && parsed.day === day) rec = parsed;
  } catch {
    // ignore
  }
  if (rec.count >= DAILY_LIMIT_FALLBACK) {
    const err = new Error(`Bạn đã dùng hết ${DAILY_LIMIT_FALLBACK}/${DAILY_LIMIT_FALLBACK} lượt dịch hôm nay. Hạn mức được làm mới lúc 00:00 (giờ Việt Nam).`);
    err.status = 429;
    err.code = 'DAILY_LIMIT';
    err.isHttpError = true;
    throw err;
  }
  rec.count += 1;
  localStorage.setItem(key, JSON.stringify(rec));
  return { runId: null, used: rec.count, limit: DAILY_LIMIT_FALLBACK, remaining: DAILY_LIMIT_FALLBACK - rec.count };
}

export const api = {
  /** Consumes one daily translation run for the signed-in account. Throws {status:429, code:'DAILY_LIMIT'} when exhausted. */
  beginTranslationRun: async () => {
    const r = await withFallback(
      () => requestJson('/api/translation-run', { method: 'POST', body: '{}' }),
      () => beginLocalRun()
    );
    currentRunId = r.runId || null;
    return r;
  },

  getState: () => withFallback(() => requestJson('/api/state'), () => localEngine.getState()),

  getDocument: (id) =>
    withFallback(
      () => requestJson(`/api/documents/${encodeURIComponent(id)}`).then((r) => r.document),
      async () => {
        const st = await localEngine.getState();
        return (st.documents || []).find((d) => d.id === id) || null;
      }
    ),

  loginWithGoogle: async (credential) => {
    const res = await withFallback(
      () => requestJson('/api/auth/google', { method: 'POST', body: JSON.stringify({ credential }) }),
      () => localEngine.loginWithGoogle(credential)
    );
    if (res?.sessionToken) saveSessionToken(res.sessionToken);
    return res;
  },

  logout: async () => {
    clearSavedSessionToken();
    return withFallback(
      () => requestJson('/api/auth/logout', { method: 'POST' }),
      () => localEngine.logout()
    );
  },

  createFolder: (name) =>
    withFallback(
      () => requestJson('/api/folders', { method: 'POST', body: JSON.stringify({ name }) }),
      () => localEngine.createFolder(name)
    ),

  saveDocument: (doc) =>
    withFallback(
      () => requestJson('/api/documents', { method: 'POST', body: JSON.stringify(doc) }),
      () => localEngine.saveDocument(doc)
    ),

  deleteDocument: async (id) => {
    await deletePdfLocal(id);
    return withFallback(
      () => requestJson(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      () => localEngine.deleteDocument(id)
    );
  },

  /** Original .docx bytes (kept only in this browser's IndexedDB) for in-place export. */
  saveOriginalDocx: (docId, arrayBuffer) => savePdfLocal('docx_' + docId, arrayBuffer),
  getOriginalDocx: (docId) => getPdfLocal('docx_' + docId),

  /** Slightly damaged PDF -> clean copy rewritten by MuPDF on the server (ArrayBuffer), or null when not possible (static mode, offline, refused). */
  repairPdf: async (arrayBuffer) => {
    if (useLocalFallback) return null;
    try {
      const token = getSavedSessionToken();
      const res = await fetch('/api/repair-pdf', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/pdf', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: arrayBuffer
      });
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  },

  uploadDocumentPdf: async (docId, arrayBuffer, { cloud = true } = {}) => {
    if (!docId || !arrayBuffer) return { saved: false };
    await savePdfLocal(docId, arrayBuffer);
    // no cloud copy for a document the server did not store
    if (useLocalFallback || !cloud) return { saved: true, engine: 'indexeddb' };
    try {
      const token = getSavedSessionToken();
      const authHeader = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/pdf`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/pdf', ...authHeader },
        body: arrayBuffer
      });
      if (!res.ok) return { saved: true, engine: 'indexeddb' };
      return res.json();
    } catch {
      return { saved: true, engine: 'indexeddb' };
    }
  },

  fetchDocumentPdf: async (docId) => {
    if (!docId) return null;
    const localBuf = await getPdfLocal(docId);
    if (localBuf && localBuf.byteLength > 0) return localBuf;
    if (useLocalFallback) return null;
    try {
      const token = getSavedSessionToken();
      const authHeader = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/pdf`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: authHeader
      });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      if (buf && buf.byteLength > 0) {
        await savePdfLocal(docId, buf);
        return buf;
      }
      return null;
    } catch {
      return null;
    }
  },

  addGlossaryTerm: (entry) =>
    withFallback(
      () => requestJson('/api/glossary', { method: 'POST', body: JSON.stringify(entry) }),
      () => localEngine.addGlossaryTerm(entry)
    ),

  deleteGlossaryTerm: (id) =>
    withFallback(
      () => requestJson(`/api/glossary/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      () => localEngine.deleteGlossaryTerm(id)
    ),

  parseText: (text) =>
    withFallback(
      () => requestJson('/api/parse-text', { method: 'POST', body: JSON.stringify({ text }) }),
      () => localEngine.parseText(text)
    ),

  uploadFile: (payload) =>
    withFallback(
      () => requestJson('/api/upload', { method: 'POST', body: JSON.stringify(payload) }),
      () => localEngine.uploadFile(payload)
    ),

  parsePaperUrl: (url) =>
    withFallback(
      () => requestJson('/api/parse-url', { method: 'POST', body: JSON.stringify({ url }) }),
      () => localEngine.parsePaperUrl(url)
    ),

  /** OCR a raster figure: user's own Gemini key if set, otherwise the server's key. Throws {noOcr:true} if unavailable. */
  ocrFigure: async (imageDataUrl) => {
    if (hasConfiguredApiKey()) return ocrFigureWithGemini(imageDataUrl);
    try {
      const r = await requestJson('/api/ocr-figure', { method: 'POST', body: JSON.stringify({ imageDataUrl, runId: currentRunId }) });
      return r.items || [];
    } catch (err) {
      if (err?.status === 401) throw err;
      if (err?.status === 503 || err?.status === 404 || err?.status === 429 || err?.status === 0 || !err?.status) err.noOcr = true;
      throw err;
    }
  },

  /** OCR one scanned page: user's own Gemini key if set, otherwise the server's key. Returns [{ type, text }]; throws on failure. */
  ocrPage: async (imageDataUrl) => {
    if (hasConfiguredApiKey()) return ocrPageWithGemini(imageDataUrl);
    const r = await requestJson('/api/ocr-page', { method: 'POST', body: JSON.stringify({ imageDataUrl, runId: currentRunId }) });
    if (r.failed) {
      const e = new Error('Gemini chưa đọc được trang này.');
      e.transient = true;
      throw e;
    }
    return r.blocks || [];
  },

  /** Gemini Vision: equation crops -> LaTeX, damaged paragraphs -> text. items: [{ id, kind, imageUrl, hint }] -> [{ n, latex?, text? }] */
  transcribeMath: async (items) => {
    // No key / quota used up / offline: damaged paragraphs are still read locally (tesseract.js); equations need Gemini
    const viaLocal = async (err) => {
      const r = await localTranscribe(items).catch(() => []);
      if (r.length) return r;
      throw err;
    };
    if (hasConfiguredApiKey()) {
      try {
        return await transcribeMathWithGemini(items);
      } catch (err) {
        return viaLocal(err);
      }
    }
    try {
      const r = await requestJson('/api/ocr-math', {
        method: 'POST',
        body: JSON.stringify({ items: items.map((it) => ({ kind: it.kind, imageDataUrl: it.imageUrl, hint: it.hint })), runId: currentRunId })
      });
      return r.items || [];
    } catch (err) {
      if (err?.status === 401) throw err;
      if (err?.status === 503 || err?.status === 404 || err?.status === 429 || err?.status === 0 || !err?.status) err.noOcr = true;
      return viaLocal(err);
    }
  },

  translateBlocks: (payload) =>
    hasConfiguredApiKey()
      ? localEngine.translateBlocks(payload)
      : withFallback(
          () => requestJson('/api/translate', { method: 'POST', body: JSON.stringify({ ...payload, runId: currentRunId }) }),
          () => localEngine.translateBlocks(payload)
        ),

  /** Fixed target spelling of the proper names in a document (glossary entries); [] when it cannot be had. Never throws. */
  async extractNames({ blocks, sourceLang, targetLang }) {
    try {
      if (hasConfiguredApiKey()) return await extractNamesWithGemini(blocks, { sourceLang, targetLang });
      if (useLocalFallback) return [];
      const slim = blocks.filter((b) => typeof b.source === 'string').map((b) => ({ type: b.type, source: b.source }));
      const r = await requestJson('/api/extract-names', { method: 'POST', body: JSON.stringify({ blocks: slim, sourceLang, targetLang, runId: currentRunId }) });
      return Array.isArray(r?.names) ? r.names : [];
    } catch {
      return [];
    }
  },

  summarizeDocument: (doc) =>
    hasConfiguredApiKey()
      ? localEngine.summarizeDocument(doc)
      : withFallback(
          () => requestJson('/api/summarize', { method: 'POST', body: JSON.stringify({ document: doc }) }),
          () => localEngine.summarizeDocument(doc)
        ),

  // mock defense; static hosting has no model, the app then asks its own classic questions
  defense: (step, payload) =>
    withFallback(
      () => requestJson(`/api/defense/${step}`, { method: 'POST', body: JSON.stringify(payload) }),
      async () => ({ unavailable: true })
    ),

  chatPaper: ({ question, passages, docMeta }) =>
    withFallback(
      () => requestJson('/api/chat-paper', { method: 'POST', body: JSON.stringify({ question, passages, docMeta }) }),
      async () => {
        const top = (passages || []).slice(0, 3);
        const answer = top.length
          ? `Các đoạn liên quan nhất trong bài báo:\n\n${top.map((p) => `• [Trang ${p.page || 1}] ${String(p.text || '').slice(0, 320)}`).join('\n\n')}`
          : 'Không tìm thấy đoạn văn phù hợp trong bài báo.';
        return { answer, engine: 'local-extractive', citedPages: [...new Set(top.map((p) => Number(p.page) || 1))] };
      }
    ),

  checkGrammar: ({ blocks, targetLang }) =>
    withFallback(
      () => requestJson('/api/grammar-check', { method: 'POST', body: JSON.stringify({ blocks, targetLang }) }),
      async () => ({ engine: 'offline', checkedBlocks: 0, issues: [], fixes: [] })
    ),

  /**
   * Dictionary / Wikipedia entry through the server (its MongoDB cache is shared by all users and spares each browser the rate limits).
   * Returns the entry, or undefined when the server cannot answer (static hosting, signed out, offline, nothing found there):
   * the caller then asks the public APIs directly, and finally falls back to its own offline (IndexedDB) cache.
   */
  async remoteLookup(kind, params) {
    if (useLocalFallback) return undefined;
    try {
      const token = getSavedSessionToken();
      const qs = new URLSearchParams(params).toString();
      const res = await fetch(`/api/lookup/${kind}?${qs}`, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) return undefined;
      const j = await res.json();
      return j && j.data ? j.data : undefined;
    } catch {
      return undefined;
    }
  },

  /** Paper search through the server (shared cache, optional OpenAlex key). undefined = the page should ask OpenAlex itself. */
  async remotePapers(opts) {
    if (useLocalFallback) return undefined;
    try {
      const token = getSavedSessionToken();
      const qs = new URLSearchParams({
        q: opts.q || '', sort: opts.sort || 'relevance', oa: opts.oaOnly ? '1' : '0', page: String(opts.page || 1), from: String(opts.yearFrom || 0)
      }).toString();
      const res = await fetch(`/api/papers/search?${qs}`, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) return undefined;
      const j = await res.json();
      return j && Array.isArray(j.results) ? j : undefined;
    } catch {
      return undefined;
    }
  },

  /** An open-access PDF as a Blob, downloaded by the server (publishers send no CORS headers). Not available on static hosting. */
  async fetchPaperPdf(url) {
    if (useLocalFallback) {
      const err = new Error('Bản web tĩnh không tải hộ PDF được. Hãy mở liên kết, tải file về rồi kéo thả vào đây.');
      err.noProxy = true;
      throw err;
    }
    const token = getSavedSessionToken();
    const res = await fetch(`/api/papers/pdf?url=${encodeURIComponent(url)}`, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      const err = new Error(j.error || `Không tải được PDF (${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return res.blob();
  },

  /** Flattened LaTeX source of an arXiv paper ({ tex, bbl }). Not available on static hosting. */
  async fetchArxivSource(id) {
    if (useLocalFallback) {
      const err = new Error('Bản web tĩnh không tải được mã nguồn LaTeX từ arXiv.');
      err.noProxy = true;
      throw err;
    }
    const token = getSavedSessionToken();
    const res = await fetch(`/api/arxiv-source?id=${encodeURIComponent(id)}`, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(j.error || `Không tải được mã nguồn LaTeX (${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return j;
  },

  explainTerm: (phrase, domain) =>
    hasConfiguredApiKey()
      ? localEngine.explainTerm(phrase, domain)
      : withFallback(
          () => requestJson('/api/explain-term', { method: 'POST', body: JSON.stringify({ phrase, domain }) }),
          () => localEngine.explainTerm(phrase, domain)
        ),

  exportInPlacePdf: async (doc, { bilingual = false, fontStyle = null, translatedFigures = null } = {}) => {
    if (useLocalFallback) {
      throw new Error('Xuất PDF vector in-place cần kết nối máy chủ PPP Translate.');
    }
    const token = getSavedSessionToken();
    const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const send = (pdfBase64 = undefined) =>
      fetch('/api/export-pdf-inplace', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(150_000) : undefined, // never wait forever
        body: JSON.stringify({
          docId: doc.id,
          document: doc,
          bilingual,
          fontStyle,
          ...(translatedFigures && Object.keys(translatedFigures).length ? { translatedFigures } : {}),
          ...(pdfBase64 ? { pdfBase64 } : {})
        })
      });

    let res = await send();
    // If cloud PDF was pruned (404) or corrupted/unreadable (422), retry once with original bytes from browser IndexedDB
    if ((res.status === 404 || res.status === 422) && doc?.id) {
      const localBuf = await getPdfLocal(doc.id);
      if (localBuf && localBuf.byteLength > 100) {
        const bytes = new Uint8Array(localBuf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        res = await send(btoa(bin));
      }
    }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      const err = new Error(j.error || `Không xuất được PDF in-place (${res.status})`);
      err.status = res.status;
      throw err;
    }
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const mUtf8 = disp.match(/filename\*=UTF-8''([^;]+)/i);
    const mAscii = disp.match(/filename="([^"]+)"/i);
    const filename = mUtf8 ? decodeURIComponent(mUtf8[1]) : mAscii ? mAscii[1] : `${doc.title || 'PPP_Translate'}.pdf`;
    return {
      blob,
      filename,
      engine: res.headers.get('x-ppp-inplace-engine') || 'mupdf+pdf-lib',
      blocksPlaced: Number(res.headers.get('x-ppp-blocks-placed') || 0)
    };
  },

  // Text formats are made here from the document the page already holds (the same code the server runs): instant, no upload
  exportDocument: async (doc, format) => {
    const name = safeFileStem(doc?.title);
    if (format === 'latex') {
      return { filename: `${name}_${doc?.targetLang || 'vi'}.tex`, mime: 'application/x-tex;charset=utf-8', content: exportTranslatedLatex(doc) };
    }
    if (format === 'markdown') {
      return { filename: `${name}.md`, mime: 'text/markdown;charset=utf-8', content: exportMarkdown(doc) };
    }
    if (format === 'bilingual-md') {
      return { filename: `${name}_bilingual.md`, mime: 'text/markdown;charset=utf-8', content: exportBilingualMarkdown(doc) };
    }
    throw new Error(`Không hỗ trợ định dạng xuất: ${format}`);
  }
};
