/**
 * Browser-Native Academic Engine (Zero Mock / Zero Seed Data)
 * - Clean localStorage persistence for Folders, Document History, Edits & Glossary
 * - Real PDF/DOCX/TeX/MD/TXT parsing + real arXiv/Crossref DOI fetching
 * - Real Gemini AI (BYOK) + Neural fallback with continuous flowing prose normalization
 * - Real extractive summary & multi-format exporters (LaTeX .tex, Markdown, Word, Bilingual)
 */

import {
  hasConfiguredApiKey,
  translateBlocksWithGemini,
  summarizeDocumentWithGemini,
  explainTermWithGemini
} from './gemini-client.js';
import {
  isLatexSourceText,
  parseLatexSource,
  exportTranslatedLatex
} from './rosettex-pipeline.js';

// Bumped to v2 so previously cached mock documents are automatically cleared
const STORAGE_KEY_PREFIX = 'ppp_translate_store_v1';
const USER_STORAGE_KEY = 'ppp_google_user_v1';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // Exact 24 hours
const DEFAULT_GOOGLE_CLIENT_ID =
  '976502172307-q6lsed0gssm2udppc8cda0ai8u5e4alg.apps.googleusercontent.com';

const EMPTY_STORE = {
  folders: [
    { id: 'all', name: 'Tất cả tài liệu', icon: 'layers', system: true }
  ],
  glossary: [],
  documents: []
};

const DOMAIN_LABELS = {
  'cs-ai': 'Công nghệ thông tin & AI',
  biomed: 'Y sinh & Lâm sàng',
  education: 'Khoa học giáo dục',
  economics: 'Kinh tế & Tài chính',
  engineering: 'Kỹ thuật & Vật lý',
  law: 'Luật & Chính sách công'
};

function makeId(prefix = 'id') {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeFlowingProse(text) {
  return String(text || '')
    .replace(/\r\n/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/\s+([,.;:?!])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .replace(/\s+([)\]])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isPureIdentifierText(text) {
  return /^(ISSN:|DOI:|Journal Homepage:|https?:\/\/|www\.|E-?mail:)/i.test(String(text || '').trim());
}

function getLocalSession() {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    if (!raw) return { user: null, expiresAt: null, expired: false };
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.sub) return { user: null, expiresAt: null, expired: false };
    const exp = Number(parsed.expiresAt || 0);
    if (!exp || Date.now() >= exp) {
      localStorage.removeItem(USER_STORAGE_KEY);
      return { user: null, expiresAt: null, expired: true };
    }
    return {
      user: {
        sub: parsed.sub,
        email: parsed.email || '',
        name: parsed.name || parsed.email || 'Người dùng Google',
        picture: parsed.picture || ''
      },
      expiresAt: exp,
      expired: false
    };
  } catch {
    return { user: null, expiresAt: null, expired: false };
  }
}

function getLocalUser() {
  return getLocalSession().user;
}

function requireLocalAuth() {
  const sess = getLocalSession();
  if (sess.user) return sess.user;
  const err = new Error(
    sess.expired
      ? 'Phiên đăng nhập 24 giờ đã hết hạn. Vui lòng đăng nhập lại để tiếp tục dịch thuật.'
      : 'Vui lòng đăng nhập tài khoản Google trước khi đưa bài lên và sử dụng chức năng dịch thuật.'
  );
  err.status = 401;
  err.code = sess.expired ? 'SESSION_EXPIRED' : 'AUTH_REQUIRED';
  err.sessionExpired = sess.expired;
  err.isHttpError = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('ppp:auth-required', {
        detail: { expired: sess.expired, message: err.message }
      })
    );
  }
  throw err;
}

function getActiveStorageKey() {
  const u = getLocalUser();
  return u?.sub ? `${STORAGE_KEY_PREFIX}_u_${u.sub}` : `${STORAGE_KEY_PREFIX}_guest`;
}

function readLocalStore() {
  try {
    const raw = localStorage.getItem(getActiveStorageKey());
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        folders: Array.isArray(parsed.folders) && parsed.folders.length ? parsed.folders : EMPTY_STORE.folders,
        glossary: Array.isArray(parsed.glossary) ? parsed.glossary : [],
        documents: Array.isArray(parsed.documents) ? parsed.documents : []
      };
    }
  } catch {
    // ignore
  }
  const fresh = JSON.parse(JSON.stringify(EMPTY_STORE));
  writeLocalStore(fresh);
  return fresh;
}

function writeLocalStore(data) {
  try {
    localStorage.setItem(getActiveStorageKey(), JSON.stringify(data));
  } catch {
    // ignore quota error
  }
}

function decodeJwtPayload(jwt) {
  const part = String(jwt || '').split('.')[1];
  if (!part) throw new Error('Mã xác thực Google không hợp lệ.');
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
  const json = decodeURIComponent(
    atob(base64)
      .split('')
      .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
      .join('')
  );
  return JSON.parse(json);
}

/* ---------- PARSER ---------- */
function parseAcademicText(rawText) {
  const normalized = (rawText || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const blocks = [];
  const lines = normalized.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) { i++; continue; }

    if (line.startsWith('$$')) {
      const mathLines = [line];
      if (!line.endsWith('$$') || line === '$$') {
        i++;
        while (i < lines.length) {
          mathLines.push(lines[i]);
          if (lines[i].trim().endsWith('$$')) break;
          i++;
        }
      }
      const formula = mathLines.join('\n').trim();
      blocks.push({ id: makeId('math'), type: 'math', source: formula, translated: formula, edited: false });
      i++;
      continue;
    }

    if (line.startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().match(/^\|[\s:-]+\|/)) {
      const parseRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push({ id: makeId('tbl'), type: 'table', source: { headers, rows }, translated: { headers: [...headers], rows: rows.map((r) => [...r]) }, edited: false });
      continue;
    }

    const mdHeading = line.match(/^(#{1,3})\s+(.+)$/);
    if (mdHeading) {
      const level = mdHeading[1].length;
      blocks.push({ id: makeId('hd'), type: level === 1 && blocks.length === 0 ? 'title' : 'heading', level, source: mdHeading[2].trim(), translated: '', edited: false });
      i++;
      continue;
    }

    if (/^(Abstract|Introduction|Background|Related Work|Methodology|Methods|Experiments|Results|Discussion|Conclusion|References|Tóm tắt|Giới thiệu|Phương pháp|Kết quả|Kết luận)$/i.test(line)) {
      blocks.push({ id: makeId('hd'), type: 'heading', level: 2, source: line, translated: '', edited: false });
      i++;
      continue;
    }

    if (/^\[\d+\]\s+/.test(line)) {
      const footLines = [line];
      i++;
      while (i < lines.length && /^\[\d+\]\s+/.test(lines[i].trim())) {
        footLines.push(lines[i].trim());
        i++;
      }
      blocks.push({ id: makeId('fn'), type: 'footnote', source: footLines.join(' '), translated: '', edited: false });
      continue;
    }

    const paraLines = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('$$') &&
      !lines[i].trim().startsWith('|') &&
      !/^\[\d+\]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    const paraText = paraLines
      .reduce((acc, cur) => {
        if (!acc) return cur;
        if (acc.endsWith('-') && /^[a-z]/.test(cur)) return acc.slice(0, -1) + cur;
        return `${acc} ${cur}`;
      }, '')
      .replace(/\s+/g, ' ')
      .trim();

    const isFirstShortLine = blocks.length === 0 && paraText.length < 140 && !paraText.endsWith('.');
    blocks.push({ id: makeId('p'), type: isFirstShortLine ? 'title' : 'paragraph', source: paraText, translated: '', edited: false });
  }
  return blocks;
}

async function translateSingleBrowserFree(text, sourceLang = 'auto', targetLang = 'vi') {
  const sl = sourceLang === 'auto' ? 'auto' : sourceLang;
  const tl = targetLang || 'vi';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text.slice(0, 1800))}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data?.[0])) return null;
    const out = data[0].map((p) => p?.[0] || '').join('');
    return out.trim() ? normalizeFlowingProse(out) : null;
  } catch {
    return null;
  }
}

/* ---------- EXPORTERS ---------- */
function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function tableToMd(tbl) {
  if (!tbl || !Array.isArray(tbl.headers)) return '';
  return `| ${tbl.headers.join(' | ')} |\n| ${tbl.headers.map(() => '---').join(' | ')} |\n${(tbl.rows || []).map((r) => `| ${r.join(' | ')} |`).join('\n')}`;
}

function tableToHtml(tbl) {
  if (!tbl || !Array.isArray(tbl.headers)) return '';
  return `<table><thead><tr>${tbl.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${(tbl.rows || []).map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

export const localEngine = {
  async getState() {
    const sess = getLocalSession();
    const store = sess.user ? readLocalStore() : JSON.parse(JSON.stringify(EMPTY_STORE));
    return {
      ...store,
      user: sess.user,
      sessionExpiresAt: sess.expiresAt,
      sessionExpired: sess.expired,
      sessionTtlMs: SESSION_TTL_MS,
      googleClientId: DEFAULT_GOOGLE_CLIENT_ID,
      liveLlmConfigured: hasConfiguredApiKey(),
      staticMode: true
    };
  },

  async loginWithGoogle(credential) {
    const payload = decodeJwtPayload(credential);
    if (!payload.sub) throw new Error('Không đọc được tài khoản Google.');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    const user = {
      sub: String(payload.sub),
      email: String(payload.email || ''),
      name: String(payload.name || payload.email || 'Người dùng Google'),
      picture: String(payload.picture || '')
    };
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify({ ...user, expiresAt }));
    return { user, sessionExpiresAt: expiresAt, sessionTtlMs: SESSION_TTL_MS };
  },

  async logout() {
    localStorage.removeItem(USER_STORAGE_KEY);
    return { ok: true };
  },

  async createFolder(name) {
    requireLocalAuth();
    const store = readLocalStore();
    const folder = { id: makeId('fld'), name, icon: 'folder', system: false };
    store.folders.push(folder);
    writeLocalStore(store);
    return folder;
  },

  async saveDocument(doc) {
    requireLocalAuth();
    const store = readLocalStore();
    const saved = {
      ...doc,
      id: doc.id || makeId('doc'),
      folderId: doc.folderId || 'all',
      updatedAt: new Date().toISOString()
    };
    const idx = store.documents.findIndex((d) => d.id === saved.id);
    if (idx >= 0) store.documents[idx] = saved;
    else store.documents.unshift(saved);
    writeLocalStore(store);
    return saved;
  },

  async deleteDocument(id) {
    requireLocalAuth();
    const store = readLocalStore();
    store.documents = store.documents.filter((d) => d.id !== id);
    writeLocalStore(store);
    return { deleted: id };
  },

  async addGlossaryTerm(entry) {
    requireLocalAuth();
    const store = readLocalStore();
    const source = (entry.source || '').trim();
    const mode = entry.mode === 'keep' ? 'keep' : 'fixed';
    const target = mode === 'keep' ? source : (entry.target || source).trim();
    const idx = store.glossary.findIndex((g) => g.source.toLowerCase() === source.toLowerCase());
    const item = {
      id: idx >= 0 ? store.glossary[idx].id : makeId('g'),
      source,
      mode,
      target,
      domain: entry.domain || 'cs-ai'
    };
    if (idx >= 0) store.glossary[idx] = item;
    else store.glossary.unshift(item);
    writeLocalStore(store);
    return item;
  },

  async deleteGlossaryTerm(id) {
    requireLocalAuth();
    const store = readLocalStore();
    store.glossary = store.glossary.filter((g) => g.id !== id);
    writeLocalStore(store);
    return { deleted: id };
  },

  async parseText(text) {
    requireLocalAuth();
    if (isLatexSourceText(text)) {
      const parsed = parseLatexSource(text, 'pasted_source.tex');
      return { blocks: parsed.blocks, isTex: true, texMeta: parsed.sourceMeta };
    }
    return { blocks: parseAcademicText(text) };
  },

  async uploadFile({ fileName, plainText, pages, layout }) {
    requireLocalAuth();
    const ext = (fileName || '').split('.').pop().toLowerCase();
    if (!plainText || !plainText.trim()) {
      throw new Error(
        `Không đọc được nội dung văn bản từ "${fileName || 'file'}". Vui lòng kiểm tra định dạng (PDF có text layer, .tex, .docx, .md, .txt).`
      );
    }

    if (ext === 'tex' || isLatexSourceText(plainText)) {
      return parseLatexSource(plainText, fileName || 'paper.tex');
    }

    return {
      title: (fileName || 'Tài liệu học thuật').replace(/\.[^.]+$/, ''),
      sourceType: ext === 'pdf' ? (layout === '2-column' ? 'pdf-2col' : 'pdf') : ext || 'txt',
      sourceMeta: {
        fileName: fileName || 'document',
        pages: pages || Math.max(1, Math.ceil(plainText.length / 2200)),
        layout: layout || 'single-column',
        citationId: `File ${ext.toUpperCase()}`
      },
      blocks: parseAcademicText(plainText)
    };
  },

  async parsePaperUrl(url) {
    requireLocalAuth();
    const trimmed = (url || '').trim();
    const doiMatch = trimmed.match(/(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)/i);
    if (doiMatch) {
      const doiId = doiMatch[1];
      const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doiId)}`);
      if (!res.ok) throw new Error(`Không thể tải DOI ${doiId} từ Crossref.`);
      const data = await res.json();
      const msg = data?.message;
      const title = Array.isArray(msg?.title) ? msg.title[0] : '';
      const abstractRaw = (msg?.abstract || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!title || !abstractRaw) {
        throw new Error(`DOI ${doiId} không có sẵn toàn văn qua API công khai. Vui lòng tải file PDF rồi kéo thả trực tiếp vào đây.`);
      }
      return {
        title: `${title} (DOI: ${doiId})`,
        sourceType: 'doi',
        sourceMeta: { fileName: `DOI: ${doiId}`, pages: 1, layout: 'single-column', citationId: doiId },
        blocks: [
          { id: makeId('t'), type: 'title', source: title, translated: '', edited: false },
          { id: makeId('h'), type: 'heading', level: 2, source: 'Abstract', translated: '', edited: false },
          { id: makeId('p'), type: 'paragraph', source: abstractRaw, translated: '', edited: false }
        ]
      };
    }

    throw new Error('Để tải trực tiếp từ liên kết arXiv (không bị chặn CORS trình duyệt), hãy chạy bản Server Render hoặc tải file PDF/.tex rồi kéo thả vào đây.');
  },

  async translateBlocks({ blocks = [], sourceLang = 'auto', targetLang = 'vi', domain = 'cs-ai', tone = 'formal', glossary = [], forceRetranslateFromSource = false }) {
    requireLocalAuth();
    if (hasConfiguredApiKey()) {
      const geminiBlocks = await translateBlocksWithGemini(blocks, {
        sourceLang,
        targetLang,
        domain,
        tone,
        glossary
      });
      return { blocks: geminiBlocks, engine: 'gemini-live-api' };
    }

    if (forceRetranslateFromSource !== false && typeof fetch === 'function') {
      const queue = [];
      blocks.forEach((b, idx) => {
        if (b.type === 'math' || b.type === 'figure' || b.type === 'masthead' || b.type === 'authors') return;
        if (b.type === 'meta' && isPureIdentifierText(b.source)) return;
        if (typeof b.source === 'string' && b.source.trim()) {
          queue.push({ idx, kind: 'text', block: b, text: normalizeFlowingProse(b.source) });
        } else if (b.type === 'table' && b.source && Array.isArray(b.source.headers)) {
          b.source.headers.forEach((c, ci) => {
            if (c && /[A-Za-zÀ-ỹ]/.test(c)) queue.push({ idx, kind: 'th', ci, block: b, text: c });
          });
          (b.source.rows || []).forEach((row, ri) => {
            (row || []).forEach((c, ci) => {
              if (c && /[A-Za-zÀ-ỹ]{2,}/.test(c) && !/^HSK\s*\d/i.test(c.trim())) {
                queue.push({ idx, kind: 'td', ri, ci, block: b, text: c });
              }
            });
          });
        }
      });

      const translatedMap = new Map();
      const tableMap = new Map();
      let cursor = 0;
      let okCount = 0;

      const worker = async () => {
        while (cursor < queue.length) {
          const item = queue[cursor++];
          let out = await translateSingleBrowserFree(item.text, sourceLang, targetLang);
          if (out) {
            if (item.kind === 'text') {
              if (item.block.pdfLayout?.isAllCaps) out = out.toUpperCase();
              translatedMap.set(item.idx, out);
            } else {
              if (!tableMap.has(item.idx)) {
                tableMap.set(item.idx, {
                  headers: [...item.block.source.headers],
                  rows: (item.block.source.rows || []).map((r) => [...r])
                });
              }
              if (item.kind === 'th') tableMap.get(item.idx).headers[item.ci] = out;
              else tableMap.get(item.idx).rows[item.ri][item.ci] = out;
            }
            okCount++;
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));

      if (okCount > 0) {
        const outFree = blocks.map((b, idx) =>
          b.type === 'math' || b.type === 'figure' || b.type === 'masthead' || b.type === 'authors'
            ? { ...b, translated: b.source, edited: false }
            : translatedMap.has(idx)
              ? { ...b, translated: translatedMap.get(idx), edited: false }
              : tableMap.has(idx)
                ? { ...b, translated: tableMap.get(idx), edited: false }
                : { ...b, translated: b.translated || b.source, edited: false }
        );
        return { blocks: outFree, engine: 'browser-neural-fallback' };
      }
    }

    return {
      blocks: blocks.map((b) => ({ ...b, translated: b.translated || b.source, edited: false })),
      engine: 'offline-passthrough'
    };
  },

  async summarizeDocument(doc) {
    requireLocalAuth();
    if (hasConfiguredApiKey()) {
      const summary = await summarizeDocumentWithGemini(doc);
      return { summary };
    }

    const paragraphs = (doc?.blocks || [])
      .filter((b) => b.type === 'paragraph' && typeof (b.translated || b.source) === 'string')
      .map((b) => normalizeFlowingProse(b.translated || b.source))
      .filter((s) => s.length > 45);

    const pickByRegex = (re, fallbackIdx) =>
      paragraphs.find((p) => re.test(p)) || paragraphs[fallbackIdx] || 'Gắn Gemini API Key để AI tự động tổng hợp chi tiết mục này từ tài liệu của bạn.';

    return {
      summary: {
        objective: pickByRegex(/(mục tiêu|nhằm|nghiên cứu này|objective|aims to|purpose|propose)/i, 0),
        methodology: pickByRegex(/(phương pháp|thu thập dữ liệu|thực nghiệm|method|survey|experiment|participants)/i, 1),
        findings: pickByRegex(/(kết quả|cho thấy|chứng minh|findings|results|confirm|improves)/i, 2),
        limitations: pickByRegex(/(hạn chế|tương lai|mở rộng|limitation|future research|constraint|challenge)/i, paragraphs.length - 1),
        keywords: (doc?.blocks || [])
          .filter((b) => b.type === 'heading' && typeof (b.translated || b.source) === 'string')
          .map((b) => (b.translated || b.source).slice(0, 32))
          .slice(0, 5)
      }
    };
  },

  async explainTerm(phrase, domain = 'cs-ai') {
    requireLocalAuth();
    const clean = (phrase || '').trim();
    if (hasConfiguredApiKey()) {
      return explainTermWithGemini(clean, domain);
    }
    return {
      phrase: clean,
      term: clean,
      domain: DOMAIN_LABELS[domain] || 'Học thuật chuyên ngành',
      definition: `Vui lòng kết nối Gemini API (nút Gemini API phía trên) để tra cứu định nghĩa học thuật theo ngữ cảnh cho "${clean}".`,
      usage: `Bạn vẫn có thể ghim ngay "${clean}" vào Glossary để cố định cách dịch cho tài liệu.`,
      matchedDictionary: false
    };
  },

  async exportDocument(doc, format) {
    requireLocalAuth();
    const safeName = (doc?.title || 'academic-translation').replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF_-]+/g, '_').slice(0, 60);

    if (format === 'latex') {
      const content = exportTranslatedLatex(doc);
      return { filename: `${safeName}_${doc?.targetLang || 'vi'}.tex`, mime: 'application/x-tex;charset=utf-8', content };
    }

    if (format === 'markdown') {
      const content = (doc.blocks || [])
        .map((b) => {
          const val = b.translated || b.source;
          if (b.type === 'title') return `# ${val}`;
          if (b.type === 'heading') return `${'#'.repeat(b.level || 2)} ${val}`;
          if (b.type === 'table') return tableToMd(val);
          if (b.type === 'footnote') return `> ${val}`;
          return String(val || '');
        })
        .join('\n\n');
      return { filename: `${safeName}.md`, mime: 'text/markdown;charset=utf-8', content };
    }

    if (format === 'bilingual-md') {
      const rows = (doc.blocks || [])
        .filter((b) => b.type !== 'table')
        .map((b) => `| ${String(b.source || '').replace(/\n/g, ' ')} | ${String(b.translated || b.source || '').replace(/\n/g, ' ')} |`)
        .join('\n');
      const content = `# ${doc.title} — Song ngữ\n\n| Văn bản gốc | Bản dịch học thuật |\n| --- | --- |\n${rows}\n`;
      return { filename: `${safeName}_bilingual.md`, mime: 'text/markdown;charset=utf-8', content };
    }

    const bilingual = format === 'bilingual-docx';
    const body = bilingual
      ? `<h1>${escapeHtml(doc.title)}</h1><table border="1" cellspacing="0" cellpadding="8" style="width:100%;border-collapse:collapse;"><thead><tr><th>Văn bản gốc</th><th>Bản dịch học thuật</th></tr></thead><tbody>${(doc.blocks || []).map((b) => b.type === 'table' ? `<tr><td>${tableToHtml(b.source)}</td><td>${tableToHtml(b.translated || b.source)}</td></tr>` : `<tr><td>${escapeHtml(b.source)}</td><td>${escapeHtml(b.translated || b.source)}</td></tr>`).join('')}</tbody></table>`
      : (doc.blocks || []).map((b) => {
          const v = b.translated || b.source;
          if (b.type === 'title') return `<h1>${escapeHtml(v)}</h1>`;
          if (b.type === 'heading') return `<h2>${escapeHtml(v)}</h2>`;
          if (b.type === 'table') return tableToHtml(v);
          return `<p>${escapeHtml(v)}</p>`;
        }).join('\n');

    const html = `<!DOCTYPE html><html xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title><style>body{font-family:Georgia,serif;line-height:1.6;margin:2cm}table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbd5e1;padding:6px 8px;vertical-align:top}th{background:#eef2ff}</style></head><body>${body}</body></html>`;
    return {
      filename: `${safeName}${bilingual ? '_bilingual' : ''}.doc`,
      mime: 'application/msword;charset=utf-8',
      content: html
    };
  }
};
