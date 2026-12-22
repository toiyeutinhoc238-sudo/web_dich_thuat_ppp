const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Load local .env file if present (never committed to git)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
    }
  }
}

const {
  getTranslationUsage,
  takeTranslationRun,
  hasTranslationRun,
  readStore,
  createFolder,
  upsertGlossaryTerm,
  deleteGlossaryTerm,
  saveDocument,
  deleteDocument,
  saveDocumentPdf,
  getDocumentPdf,
  upsertUserProfile,
  getStorageStatus,
  adminListUsers,
  adminListUserDocuments,
  adminGetUserDocument
} = require('./lib/store');
const {
  SESSION_TTL_MS,
  getGoogleClientId,
  getSessionInfo,
  buildSessionCookie,
  buildClearSessionCookie,
  verifyGoogleIdToken
} = require('./lib/auth');
const { parseAcademicText, parseUploadedFile, parsePaperUrl } = require('./lib/parser');
const { downloadPdf } = require('./lib/pdf-proxy');
const { fetchArxivSource } = require('./lib/arxiv-source');
let sourceDownloads = 0;
let pdfDownloads = 0;
const { translateBlocks, extractNames, generateAcademicSummary, explainAcademicTerm, ocrFigureImage, ocrPageImage, transcribeMathImages, isServerQuotaBlocked } = require('./lib/translator');

// The one and only administrator account (override with ADMIN_EMAIL; matched against the Google-verified e-mail)
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || 'phanphiphu04@gmail.com').trim().toLowerCase();
function isAdminUser(u) {
  return Boolean(u && u.email && String(u.email).trim().toLowerCase() === ADMIN_EMAIL);
}
function withAdminFlag(u) {
  return u ? { ...u, isAdmin: isAdminUser(u) } : u;
}

const DAILY_TRANSLATION_LIMIT = Number(process.env.DAILY_TRANSLATION_LIMIT) || 5;
const OCR_DAILY_LIMIT_PER_USER = Number(process.env.OCR_DAILY_LIMIT_PER_USER) || 60;
const ocrUsage = new Map(); // userId -> { day, count }
function takeOcrQuota(userId) {
  const day = new Date().toISOString().slice(0, 10);
  const cur = ocrUsage.get(userId);
  const rec = cur && cur.day === day ? cur : { day, count: 0 };
  if (rec.count >= OCR_DAILY_LIMIT_PER_USER) return false;
  rec.count += 1;
  ocrUsage.set(userId, rec);
  return true;
}
const { exportMarkdown, exportBilingualMarkdown, exportDocxPackage } = require('./lib/exporter');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function isHttpsRequest(req) {
  return (
    req.headers['x-forwarded-proto'] === 'https' ||
    Boolean(req.socket && req.socket.encrypted)
  );
}

function readRequestBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function readRawBody(req, maxBytes = 13 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('File PDF vượt quá giới hạn 13 MB'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    // Always revalidate app code so a normal reload picks up new deployments (no stale cached modules)
    const isVendor = fullPath.split(path.sep).join('/').includes('/public/vendor/');
    const noCache = isVendor ? { 'Cache-Control': 'public, max-age=31536000, immutable' }
      : ['.html', '.js', '.mjs', '.css'].includes(ext) ? { 'Cache-Control': 'no-cache' } : {};
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', ...noCache });
    res.end(content);
  });
}

async function handleApi(req, res, pathname) {
  const method = req.method;
  const sessionInfo = getSessionInfo(req);
  const user = sessionInfo.user;
  const userOut = withAdminFlag(user);
  const userId = user ? user.sub : null;
  const clearExpiredHeader = sessionInfo.expired
    ? { 'Set-Cookie': buildClearSessionCookie(isHttpsRequest(req)) }
    : {};

  // GET /api/auth/me -> current Google user + 24h session expiry + public Google Client ID
  if (method === 'GET' && pathname === '/api/auth/me') {
    return sendJson(
      res,
      200,
      {
        user: userOut,
        sessionExpiresAt: sessionInfo.expiresAt,
        sessionExpired: sessionInfo.expired,
        sessionTtlMs: SESSION_TTL_MS,
        googleClientId: getGoogleClientId()
      },
      clearExpiredHeader
    );
  }

  // POST /api/auth/google -> verify Google ID token & set signed 24h persistent cookie + return signed sessionToken
  if (method === 'POST' && pathname === '/api/auth/google') {
    const body = await readRequestBody(req);
    const verifiedUser = await verifyGoogleIdToken(body.credential);
    await upsertUserProfile(verifiedUser).catch(() => {});
    const { cookie, expiresAt, token } = buildSessionCookie(verifiedUser, isHttpsRequest(req));
    return sendJson(
      res,
      200,
      {
        user: withAdminFlag(verifiedUser),
        sessionExpiresAt: expiresAt,
        sessionTtlMs: SESSION_TTL_MS,
        sessionToken: token
      },
      { 'Set-Cookie': cookie }
    );
  }

  // POST /api/auth/logout -> clear session cookie
  if (method === 'POST' && pathname === '/api/auth/logout') {
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': buildClearSessionCookie(isHttpsRequest(req)) }
    );
  }

  // Lightweight public health-check / keep-alive endpoints (supports HEAD for UptimeRobot Free plan)
  if ((method === 'HEAD' || method === 'GET') && pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(method === 'HEAD' ? undefined : JSON.stringify({ ok: true, uptime: Math.round(process.uptime()) }));
  }
  if (method === 'HEAD' && pathname === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end();
  }

  // GET /api/state -> returns per-user folders, documents, glossary (empty when unauthenticated) + 24h session status
  if (method === 'GET' && pathname === '/api/state') {
    const [store, storage] = await Promise.all([
      userId
        ? readStore(userId)
        : Promise.resolve({
            folders: [{ id: 'all', name: 'Tất cả tài liệu', icon: 'layers', system: true }],
            documents: [],
            glossary: []
          }),
      getStorageStatus()
    ]);
    return sendJson(
      res,
      200,
      {
        ...store,
        user: userOut,
        sessionExpiresAt: sessionInfo.expiresAt,
        sessionExpired: sessionInfo.expired,
        sessionTtlMs: SESSION_TTL_MS,
        storage,
        googleClientId: getGoogleClientId(),
        liveLlmConfigured: Boolean(process.env.GEMINI_API_KEY)
      },
      clearExpiredHeader
    );
  }

  // Mandatory authentication guard for ALL upload, parse, translation, document, glossary & export APIs
  if (!user) {
    return sendJson(
      res,
      401,
      {
        error: sessionInfo.expired
          ? 'Phiên đăng nhập 24 giờ đã hết hạn. Vui lòng đăng nhập lại để tiếp tục dịch thuật.'
          : 'Vui lòng đăng nhập tài khoản Google trước khi đưa bài lên và sử dụng chức năng dịch thuật.',
        code: sessionInfo.expired ? 'SESSION_EXPIRED' : 'AUTH_REQUIRED',
        sessionExpired: sessionInfo.expired
      },
      clearExpiredHeader
    );
  }

  // ---- Admin (read-only) — only the single ADMIN_EMAIL account; everyone else gets 403 ----
  if (pathname.startsWith('/api/admin/')) {
    if (!isAdminUser(user)) return sendJson(res, 403, { error: 'Chỉ quản trị viên mới được truy cập.', code: 'ADMIN_ONLY' });
    const seg = pathname.slice('/api/admin/'.length).split('/').map((x) => decodeURIComponent(x));
    if (method === 'GET' && seg[0] === 'users' && seg.length === 1) {
      const [users, storage] = await Promise.all([adminListUsers(), getStorageStatus()]);
      return sendJson(res, 200, { users, storage, adminEmail: ADMIN_EMAIL, dailyLimit: DAILY_TRANSLATION_LIMIT });
    }
    if (method === 'GET' && seg[0] === 'users' && seg[2] === 'documents' && seg.length === 3) {
      return sendJson(res, 200, { documents: await adminListUserDocuments(seg[1]) });
    }
    if (method === 'GET' && seg[0] === 'users' && seg[2] === 'documents' && seg.length === 4) {
      const doc = await adminGetUserDocument(seg[1], seg[3]);
      if (!doc) return sendJson(res, 404, { error: 'Không tìm thấy tài liệu.' });
      return sendJson(res, 200, { document: doc });
    }
    if (method === 'GET' && seg[0] === 'users' && seg[2] === 'documents' && seg[4] === 'pdf' && seg.length === 5) {
      const pdfBuf = await getDocumentPdf(seg[3], seg[1]);
      if (!pdfBuf) return sendJson(res, 404, { error: 'Chưa có file PDF gốc lưu cho tài liệu này.' });
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdfBuf.length, 'Cache-Control': 'private, no-store' });
      res.end(pdfBuf);
      return;
    }
    return sendJson(res, 404, { error: 'Không tìm thấy.' });
  }

  // POST /api/folders -> create folder
  if (method === 'POST' && pathname === '/api/folders') {
    const body = await readRequestBody(req);
    const name = (body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Tên thư mục không được trống' });
    const folder = {
      id: `fld-${crypto.randomBytes(4).toString('hex')}`,
      name,
      icon: body.icon || 'folder',
      system: false
    };
    await createFolder(folder, userId);
    return sendJson(res, 201, folder);
  }

  // POST /api/glossary -> add or update glossary term
  if (method === 'POST' && pathname === '/api/glossary') {
    const body = await readRequestBody(req);
    const source = (body.source || '').trim();
    if (!source) return sendJson(res, 400, { error: 'Thuật ngữ gốc không được trống' });
    const mode = body.mode === 'keep' ? 'keep' : 'fixed';
    const target = mode === 'keep' ? source : (body.target || source).trim();
    const entry = {
      id: `g-${crypto.randomBytes(4).toString('hex')}`,
      source,
      mode,
      target,
      domain: body.domain || 'general',
      note: (body.note || '').trim()
    };
    const saved = await upsertGlossaryTerm(entry, userId);
    return sendJson(res, 201, saved);
  }

  // DELETE /api/glossary/:id
  if (method === 'DELETE' && pathname.startsWith('/api/glossary/')) {
    const id = pathname.replace('/api/glossary/', '');
    const result = await deleteGlossaryTerm(id, userId);
    return sendJson(res, 200, result);
  }

  // POST /api/parse-text -> parse pasted text into structured academic blocks
  if (method === 'POST' && pathname === '/api/parse-text') {
    const body = await readRequestBody(req);
    const blocks = parseAcademicText(body.text || '');
    return sendJson(res, 200, { blocks });
  }

  // POST /api/upload -> parse uploaded PDF / DOCX / TXT / MD
  if (method === 'POST' && pathname === '/api/upload') {
    const body = await readRequestBody(req);
    const parsed = parseUploadedFile(body);
    return sendJson(res, 200, parsed);
  }

  // POST /api/parse-url -> parse arXiv or DOI link
  if (method === 'POST' && pathname === '/api/parse-url') {
    const body = await readRequestBody(req);
    if (!body.url || !body.url.trim()) {
      return sendJson(res, 400, { error: 'Vui lòng nhập liên kết arXiv hoặc mã DOI hợp lệ.' });
    }
    const parsed = await parsePaperUrl(body.url);
    return sendJson(res, 200, parsed);
  }

  // GET /api/usage -> today's translation quota for the signed-in account
  if (method === 'GET' && pathname === '/api/usage') {
    return sendJson(res, 200, await getTranslationUsage(userId, DAILY_TRANSLATION_LIMIT, user?.email));
  }

  // POST /api/translation-run -> consume ONE daily translation run (limit per account), returns a runId that unlocks /api/translate
  if (method === 'POST' && pathname === '/api/translation-run') {
    const r = await takeTranslationRun(userId, DAILY_TRANSLATION_LIMIT, user?.email);
    if (!r.ok) {
      return sendJson(res, 429, {
        error: `Bạn đã dùng hết ${r.limit}/${r.limit} lượt dịch hôm nay. Hạn mức được làm mới lúc 00:00 (giờ Việt Nam).`,
        code: 'DAILY_LIMIT',
        used: r.used,
        limit: r.limit,
        remaining: 0
      });
    }
    return sendJson(res, 200, { runId: r.runId, used: r.used, limit: r.limit, remaining: r.remaining });
  }

  // POST /api/translate -> translate blocks using settings + glossary
  if (method === 'POST' && pathname === '/api/translate') {
    const body = await readRequestBody(req);
    if (!(await hasTranslationRun(userId, body.runId, user?.email))) {
      return sendJson(res, 429, { error: 'Cần bắt đầu một lượt dịch hợp lệ (hoặc đã hết lượt dịch hôm nay).', code: 'RUN_REQUIRED' });
    }
    const store = await readStore(userId);
    const glossary = Array.isArray(body.glossary) ? body.glossary : store.glossary;
    const result = await translateBlocks(body.blocks || [], {
      sourceLang: body.sourceLang || 'auto',
      targetLang: body.targetLang || 'vi',
      domain: body.domain || 'general',
      tone: body.tone || 'formal',
      glossary,
      forceRetranslateFromSource: Boolean(body.forceRetranslateFromSource)
    });
    return sendJson(res, 200, result);
  }

  // POST /api/extract-names -> fixed target-language spelling for every proper name in the document (needs a valid run, like /api/translate)
  if (method === 'POST' && pathname === '/api/extract-names') {
    const body = await readRequestBody(req);
    if (!(await hasTranslationRun(userId, body.runId, user?.email))) {
      return sendJson(res, 429, { error: 'Cần bắt đầu một lượt dịch hợp lệ (hoặc đã hết lượt dịch hôm nay).', code: 'RUN_REQUIRED' });
    }
    try {
      const blocks = (Array.isArray(body.blocks) ? body.blocks : []).map((b) => ({ type: b?.type, source: typeof b?.source === 'string' ? b.source : '' }));
      const names = await extractNames(blocks, { sourceLang: body.sourceLang || 'auto', targetLang: body.targetLang || 'vi' });
      return sendJson(res, 200, { names });
    } catch {
      return sendJson(res, 200, { names: [] }); // best effort: a failed name pass never blocks the translation
    }
  }

  // POST /api/ocr-figure -> Gemini Vision OCR of a raster figure with the server-side key (login required, like /api/translate)
  if (method === 'POST' && pathname === '/api/ocr-figure') {
    const body = await readRequestBody(req);
    if (!(await hasTranslationRun(userId, body.runId, user?.email))) {
      return sendJson(res, 429, { error: 'Cần bắt đầu một lượt dịch hợp lệ (hoặc đã hết lượt dịch hôm nay).', code: 'RUN_REQUIRED' });
    }
    const img = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
    if (img.length > 9 * 1024 * 1024) return sendJson(res, 413, { error: 'Ảnh quá lớn để OCR.' });
    if (isServerQuotaBlocked()) {
      return sendJson(res, 429, { error: 'Máy chủ đang chạm giới hạn Gemini. Thử lại sau ít phút.', code: 'GEMINI_RATE_LIMIT' });
    }
    if (!takeOcrQuota(String(userId))) {
      return sendJson(res, 429, { error: `Đã dùng hết ${OCR_DAILY_LIMIT_PER_USER} lượt OCR ảnh hôm nay.`, code: 'OCR_DAILY_LIMIT' });
    }
    const result = await ocrFigureImage(img);
    if (!result.available) {
      return sendJson(res, 503, { error: 'Máy chủ chưa cấu hình GEMINI_API_KEY.', code: 'NO_SERVER_KEY' });
    }
    return sendJson(res, 200, { items: result.items });
  }

  // POST /api/ocr-page -> Gemini Vision OCR of one scanned PDF page (server-side key, login + valid run required)
  if (method === 'POST' && pathname === '/api/ocr-page') {
    const body = await readRequestBody(req);
    if (!(await hasTranslationRun(userId, body.runId, user?.email))) {
      return sendJson(res, 429, { error: 'Cần bắt đầu một lượt dịch hợp lệ (hoặc đã hết lượt dịch hôm nay).', code: 'RUN_REQUIRED' });
    }
    const img = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : '';
    if (img.length > 9 * 1024 * 1024) return sendJson(res, 413, { error: 'Ảnh trang quá lớn để OCR.' });
    if (isServerQuotaBlocked()) {
      return sendJson(res, 429, { error: 'Máy chủ đang chạm giới hạn Gemini. Thử lại sau ít phút.', code: 'GEMINI_RATE_LIMIT' });
    }
    if (!takeOcrQuota(String(userId))) {
      return sendJson(res, 429, { error: `Đã dùng hết ${OCR_DAILY_LIMIT_PER_USER} lượt OCR hôm nay.`, code: 'OCR_DAILY_LIMIT' });
    }
    const result = await ocrPageImage(img);
    if (!result.available) return sendJson(res, 503, { error: 'Máy chủ chưa cấu hình GEMINI_API_KEY.', code: 'NO_SERVER_KEY' });
    return sendJson(res, 200, { blocks: result.blocks, failed: Boolean(result.failed) });
  }

  // POST /api/ocr-math -> Gemini Vision: equation crops -> LaTeX, damaged paragraphs -> text with $inline math$ (server-side key, login required)
  if (method === 'POST' && pathname === '/api/ocr-math') {
    const body = await readRequestBody(req);
    if (!(await hasTranslationRun(userId, body.runId, user?.email))) {
      return sendJson(res, 429, { error: 'Cần bắt đầu một lượt dịch hợp lệ (hoặc đã hết lượt dịch hôm nay).', code: 'RUN_REQUIRED' });
    }
    const items = Array.isArray(body.items) ? body.items.slice(0, 6) : [];
    if (!items.length || items.some((it) => typeof it?.imageDataUrl !== 'string' || it.imageDataUrl.length > 4 * 1024 * 1024)) {
      return sendJson(res, 400, { error: 'Dữ liệu công thức không hợp lệ.' });
    }
    if (isServerQuotaBlocked()) {
      return sendJson(res, 429, { error: 'Máy chủ đang chạm giới hạn Gemini. Thử lại sau ít phút.', code: 'GEMINI_RATE_LIMIT' });
    }
    if (!takeOcrQuota(String(userId))) {
      return sendJson(res, 429, { error: `Đã dùng hết ${OCR_DAILY_LIMIT_PER_USER} lượt OCR hôm nay.`, code: 'OCR_DAILY_LIMIT' });
    }
    const result = await transcribeMathImages(items.map((it) => ({ kind: it.kind === 'display' ? 'display' : 'text', imageDataUrl: it.imageDataUrl, hint: String(it.hint || '').slice(0, 900) })));
    if (!result.available) return sendJson(res, 503, { error: 'Máy chủ chưa cấu hình GEMINI_API_KEY.', code: 'NO_SERVER_KEY' });
    return sendJson(res, 200, { items: result.items });
  }

  // POST /api/documents -> create or update document in history
  if (method === 'POST' && pathname === '/api/documents') {
    const body = await readRequestBody(req);
    const id = body.id || `doc-${crypto.randomBytes(4).toString('hex')}`;
    const doc = {
      id,
      title: (body.title || 'Tài liệu học thuật chưa đặt tên').trim(),
      folderId: body.folderId || 'all',
      sourceType: body.sourceType || 'text',
      sourceMeta: body.sourceMeta || { fileName: 'Paste Text', pages: 1, layout: 'single-column', citationId: 'Direct Input' },
      sourceLang: body.sourceLang || 'auto',
      targetLang: body.targetLang || 'vi',
      domain: body.domain || 'general',
      tone: body.tone || 'formal',
      updatedAt: new Date().toISOString(),
      summary: body.summary || null,
      blocks: Array.isArray(body.blocks) ? body.blocks : []
    };

    const saved = await saveDocument(doc, userId);
    return sendJson(res, 200, saved);
  }

  // GET / POST /api/documents/:id/pdf -> persist & serve original PDF binary so Left Pane ALWAYS shows original PDF!
  const pdfRouteMatch = pathname.match(/^\/api\/documents\/([^/]+)\/pdf$/);
  if (pdfRouteMatch) {
    const docId = decodeURIComponent(pdfRouteMatch[1]);
    if (method === 'POST') {
      const pdfBuf = await readRawBody(req, 13 * 1024 * 1024);
      const saved = await saveDocumentPdf(docId, pdfBuf, userId);
      return sendJson(res, 200, { ok: true, docId, ...saved });
    }
    if (method === 'GET') {
      const pdfBuf = await getDocumentPdf(docId, userId);
      if (!pdfBuf) {
        return sendJson(res, 404, { error: 'Chưa có file PDF gốc lưu cho tài liệu này.' });
      }
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': pdfBuf.length,
        'Cache-Control': 'private, max-age=86400'
      });
      res.end(pdfBuf);
      return;
    }
  }

  // DELETE /api/documents/:id
  if (method === 'DELETE' && pathname.startsWith('/api/documents/')) {
    const id = pathname.replace('/api/documents/', '');
    const result = await deleteDocument(id, userId);
    return sendJson(res, 200, result);
  }

  // POST /api/summarize -> AI Summary extraction
  if (method === 'POST' && pathname === '/api/summarize') {
    const body = await readRequestBody(req);
    const summary = await generateAcademicSummary(body.document || {});
    return sendJson(res, 200, { summary });
  }

  // GET /api/lookup/word?w=&sl=&tl= and /api/lookup/term?q=&sl=&tl= -> dictionary / Wikipedia entry, cached in MongoDB for everyone
  if (method === 'GET' && (pathname === '/api/lookup/word' || pathname === '/api/lookup/term')) {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const sl = (sp.get('sl') || 'en').slice(0, 8);
    const tl = (sp.get('tl') || 'vi').slice(0, 8);
    try {
      const { wiki, dict } = await require('./lib/lookup').loadLookup();
      const data = pathname === '/api/lookup/word' ? await dict.lookupWord(sp.get('w') || '', sl, tl) : await wiki.lookupTerm(sp.get('q') || '', sl, tl);
      return sendJson(res, 200, { data: data || null });
    } catch (err) {
      return sendJson(res, 502, { error: 'Lookup unavailable', detail: String(err?.message || err) });
    }
  }

  // GET /api/papers/search?q=&sort=&oa=&page= -> OpenAlex paper search (shared MongoDB cache; OPENALEX_API_KEY optional)
  if (method === 'GET' && pathname === '/api/papers/search') {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    try {
      const { papers } = await require('./lib/lookup').loadLookup();
      const data = await papers.searchPapers(
        {
          q: sp.get('q') || '',
          sort: sp.get('sort') || 'relevance',
          oaOnly: sp.get('oa') === '1',
          page: Number(sp.get('page')) || 1,
          perPage: 10,
          yearFrom: Number(sp.get('from')) || 0
        },
        { apiKey: process.env.OPENALEX_API_KEY || '' }
      );
      if (!data) return sendJson(res, 502, { error: 'Không tra được kho bài báo lúc này. Thử lại sau ít phút.' });
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, 502, { error: 'Không tra được kho bài báo lúc này.', detail: String(err?.message || err) });
    }
  }

  // GET /api/papers/pdf?url= -> download an open-access PDF for the browser (https + public addresses only, <= 60 MB, must be a PDF)
  if (method === 'GET' && pathname === '/api/papers/pdf') {
    const target = new URL(req.url, 'http://localhost').searchParams.get('url') || '';
    if (pdfDownloads >= 3) return sendJson(res, 429, { error: 'Máy chủ đang tải nhiều PDF, thử lại sau ít giây.' });
    pdfDownloads++;
    try {
      const buf = await downloadPdf(target);
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
      return res.end(buf);
    } catch (err) {
      return sendJson(res, 502, { error: String(err?.message || 'Không tải được PDF.') });
    } finally {
      pdfDownloads--;
    }
  }

  // GET /api/arxiv-source?id= -> flattened LaTeX source (+ .bbl) of an arXiv paper (arxiv.org only)
  if (method === 'GET' && pathname === '/api/arxiv-source') {
    const id = new URL(req.url, 'http://localhost').searchParams.get('id') || '';
    if (sourceDownloads >= 2) return sendJson(res, 429, { error: 'Máy chủ đang tải nhiều mã nguồn, thử lại sau ít giây.' });
    sourceDownloads++;
    try {
      const r = await fetchArxivSource(id);
      return sendJson(res, 200, { tex: r.tex, bbl: r.bbl, files: r.files });
    } catch (err) {
      return sendJson(res, 502, { error: String(err?.message || 'Không tải được mã nguồn LaTeX.') });
    } finally {
      sourceDownloads--;
    }
  }

  // POST /api/explain-term -> Explain highlighted term
  if (method === 'POST' && pathname === '/api/explain-term') {
    const body = await readRequestBody(req);
    const info = await explainAcademicTerm(body.phrase || '', body.domain || 'cs-ai');
    return sendJson(res, 200, info);
  }

  // POST /api/export -> Export MD / Bilingual MD / DOCX (Word HTML)
  if (method === 'POST' && pathname === '/api/export') {
    const body = await readRequestBody(req);
    const doc = body.document || {};
    const format = body.format || 'markdown';
    const safeName = (doc.title || 'academic-translation')
      .replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF_-]+/g, '_')
      .slice(0, 60);

    if (format === 'markdown') {
      const content = exportMarkdown(doc);
      return sendJson(res, 200, { filename: `${safeName}.md`, mime: 'text/markdown;charset=utf-8', content });
    }
    if (format === 'bilingual-md') {
      const content = exportBilingualMarkdown(doc);
      return sendJson(res, 200, { filename: `${safeName}_bilingual.md`, mime: 'text/markdown;charset=utf-8', content });
    }
    if (format === 'docx' || format === 'bilingual-docx') {
      const pkg = await exportDocxPackage(doc, format === 'bilingual-docx');
      return sendJson(res, 200, {
        filename: pkg.filename,
        mime: pkg.mime,
        encoding: 'base64',
        content: Buffer.from(pkg.bytes).toString('base64')
      });
    }
    return sendJson(res, 400, { error: 'Định dạng xuất không hỗ trợ' });
  }

  return sendJson(res, 404, { error: 'API endpoint not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj.pathname);
    } else {
      serveStatic(req, res, urlObj.pathname);
    }
  } catch (err) {
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`PPP Translate Academic Studio running at http://0.0.0.0:${PORT}`);
  });
}

module.exports = server;
