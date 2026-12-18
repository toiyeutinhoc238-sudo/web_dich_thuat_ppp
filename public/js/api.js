async function requestJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getState: () => requestJson('/api/state'),

  createFolder: (name) =>
    requestJson('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name })
    }),

  saveDocument: (doc) =>
    requestJson('/api/documents', {
      method: 'POST',
      body: JSON.stringify(doc)
    }),

  deleteDocument: (id) =>
    requestJson(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),

  addGlossaryTerm: (entry) =>
    requestJson('/api/glossary', {
      method: 'POST',
      body: JSON.stringify(entry)
    }),

  deleteGlossaryTerm: (id) =>
    requestJson(`/api/glossary/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),

  parseText: (text) =>
    requestJson('/api/parse-text', {
      method: 'POST',
      body: JSON.stringify({ text })
    }),

  uploadFile: (payload) =>
    requestJson('/api/upload', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  parsePaperUrl: (url) =>
    requestJson('/api/parse-url', {
      method: 'POST',
      body: JSON.stringify({ url })
    }),

  translateBlocks: (payload) =>
    requestJson('/api/translate', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  summarizeDocument: (doc) =>
    requestJson('/api/summarize', {
      method: 'POST',
      body: JSON.stringify({ document: doc })
    }),

  explainTerm: (phrase, domain) =>
    requestJson('/api/explain-term', {
      method: 'POST',
      body: JSON.stringify({ phrase, domain })
    }),

  exportDocument: (doc, format) =>
    requestJson('/api/export', {
      method: 'POST',
      body: JSON.stringify({ document: doc, format })
    })
};
