import { localEngine } from './local-engine.js';
import { hasConfiguredApiKey } from './gemini-client.js';

const SESSION_TOKEN_KEY = 'ppp_session_token_v1';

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

export const api = {
  getState: () => withFallback(() => requestJson('/api/state'), () => localEngine.getState()),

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

  deleteDocument: (id) =>
    withFallback(
      () => requestJson(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      () => localEngine.deleteDocument(id)
    ),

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

  translateBlocks: (payload) =>
    hasConfiguredApiKey()
      ? localEngine.translateBlocks(payload)
      : withFallback(
          () => requestJson('/api/translate', { method: 'POST', body: JSON.stringify(payload) }),
          () => localEngine.translateBlocks(payload)
        ),

  summarizeDocument: (doc) =>
    hasConfiguredApiKey()
      ? localEngine.summarizeDocument(doc)
      : withFallback(
          () => requestJson('/api/summarize', { method: 'POST', body: JSON.stringify({ document: doc }) }),
          () => localEngine.summarizeDocument(doc)
        ),

  explainTerm: (phrase, domain) =>
    hasConfiguredApiKey()
      ? localEngine.explainTerm(phrase, domain)
      : withFallback(
          () => requestJson('/api/explain-term', { method: 'POST', body: JSON.stringify({ phrase, domain }) }),
          () => localEngine.explainTerm(phrase, domain)
        ),

  exportDocument: (doc, format) =>
    format === 'latex'
      ? localEngine.exportDocument(doc, format)
      : withFallback(
          () => requestJson('/api/export', { method: 'POST', body: JSON.stringify({ document: doc, format }) }),
          () => localEngine.exportDocument(doc, format)
        )
};
