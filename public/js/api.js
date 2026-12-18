import { localEngine } from './local-engine.js';
import { hasConfiguredApiKey } from './gemini-client.js';

let useLocalFallback =
  typeof window !== 'undefined' &&
  (window.location.hostname.endsWith('github.io') || window.location.protocol === 'file:');

async function requestJson(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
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
  return res.json();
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
    useLocalFallback = true;
    return localCall();
  }
}

export const api = {
  getState: () => withFallback(() => requestJson('/api/state'), () => localEngine.getState()),

  loginWithGoogle: (credential) =>
    withFallback(
      () => requestJson('/api/auth/google', { method: 'POST', body: JSON.stringify({ credential }) }),
      () => localEngine.loginWithGoogle(credential)
    ),

  logout: () =>
    withFallback(
      () => requestJson('/api/auth/logout', { method: 'POST' }),
      () => localEngine.logout()
    ),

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
