const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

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
  closeStorage,
  getTranslationUsage,
  takeTranslationRun,
  hasTranslationRun,
  takeOcrQuota,
  chargeDailyUsage,
  readWorkspace,
  readStore,
  getDocument,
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
const { translateBlocks, extractNames, generateAcademicSummary, explainAcademicTerm, answerPaperQuestion, ocrFigureImage, ocrPageImage, transcribeMathImages, isServerQuotaBlocked } = require('./lib/translator');
const { checkAcademicGrammar } = require('./lib/grammar-vale');
const { LIMITS } = require('./lib/limits');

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
const { exportMarkdown, exportBilingualMarkdown, exportDocxPackage, safeFileStem } = require('./lib/exporter');
const { generateInPlaceTranslatedPdf } = require('./lib/pdf-inplace');
const { steps: defenseSteps } = require('./lib/defense');
const { createLimiter } = require('./lib/heavy-slot');
// MuPDF + pdf-lib jobs are memory hungry: one at a time (4 waiting) keeps a 512 MB instance alive when several people export together
const heavyJobs = createLimiter(1, 4);

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf'
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.webmanifest', '.svg', '.ttf']);
// The PDF export fonts live in lib/fonts (the server export reads them from disk); the browser export downloads them from here
const EXPORT_FONT_ROUTE = /^\/assets\/fonts\/([A-Za-z]+(?:-[A-Za-z]+)+\.ttf)$/;
const MIN_COMPRESS_BYTES = 1024;
const MAX_STATIC_CACHE_BYTES = 24 * 1024 * 1024;
const staticCompressCache = new Map(); // key -> { buf, bytes }
let staticCompressCacheBytes = 0;

function cacheStaticBuffer(key, buf) {
  if (!buf || buf.length > 6 * 1024 * 1024) return;
  if (staticCompressCache.has(key)) {
    staticCompressCacheBytes -= staticCompressCache.get(key).bytes;
    staticCompressCache.delete(key);
  }
  while (staticCompressCacheBytes + buf.length > MAX_STATIC_CACHE_BYTES && staticCompressCache.size > 0) {
    const oldestKey = staticCompressCache.keys().next().value;
    staticCompressCacheBytes -= staticCompressCache.get(oldestKey).bytes;
    staticCompressCache.delete(oldestKey);
  }
  staticCompressCache.set(key, { buf, bytes: buf.length });
  staticCompressCacheBytes += buf.length;
}

function securityHeaders(req) {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://accounts.google.com https://*.gstatic.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com https://*.gstatic.com",
    "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' data: blob: https:",
    "worker-src 'self' blob: data: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
    "frame-src 'self' https://accounts.google.com",
    "object-src 'none'",
    "base-uri 'self'"
  ].join('; ');
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': csp
  };
  if (req && isHttpsRequest(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function negotiateEncoding(req) {
  const ae = String(req?.headers?.['accept-encoding'] || '').toLowerCase();
  if (ae.includes('br')) return 'br';
  if (ae.includes('gzip')) return 'gzip';
  return 'identity';
}

function compressBuffer(buf, encoding, quality = 4) {
  return new Promise((resolve, reject) => {
    if (encoding === 'br') {
      zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality } }, (err, out) =>
        err ? reject(err) : resolve(out)
      );
    } else if (encoding === 'gzip') {
      zlib.gzip(buf, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out)));
    } else {
      resolve(buf);
    }
  });
}

// Lightweight sliding-window rate limiter for sensitive / AI-backed endpoints
const rateBuckets = new Map(); // `${bucket}:${key}` -> number[] timestamps
function getClientIp(req) {
  const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req?.socket?.remoteAddress || 'unknown';
}
function checkRateLimit(bucket, key, maxHits, windowMs) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const k = `${bucket}:${key}`;
  let arr = rateBuckets.get(k);
  if (!arr) {
    arr = [];
    rateBuckets.set(k, arr);
  }
  while (arr.length && arr[0] <= cutoff) arr.shift();
  if (arr.length >= maxHits) {
    const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
    return { ok: false, retryAfterSec };
  }
  arr.push(now);
  return { ok: true, retryAfterSec: 0 };
}
setInterval(() => {
  const cutoff = Date.now() - 20 * 60 * 1000;
  for (const [k, arr] of rateBuckets) {
    while (arr.length && arr[0] <= cutoff) arr.shift();
    if (!arr.length) rateBuckets.delete(k);
  }
}, 10 * 60 * 1000).unref();

/** A string field from the request, cut to a sane length (everything here can end up in an AI prompt or the database). */
const clip = (value, max) => String(value ?? '').slice(0, max);

/** The account's dictionary as sent with a translation request: bounded in number and in length. */
function boundedGlossary(list) {
  return list.slice(0, 1000).map((g) => ({
    ...g,
    source: clip(g?.source, 200),
    target: clip(g?.target, 200),
    note: clip(g?.note, 300)
  }));
}

/** Daily allowances of the other AI features. Each takes one unit; sends the 429 itself and returns false when used up. */
const ALLOWANCES = {
  assist: { max: LIMITS.assistPerDay, what: 'lượt hỏi đáp và tóm tắt AI', note: '' },
  defense: { max: LIMITS.defensePerDay, what: 'lượt phản biện và vấn đáp AI', note: '' },
  explain: { max: LIMITS.explainPerDay, what: 'lượt giải thích thuật ngữ bằng AI', note: ' Từ điển và Wikipedia vẫn dùng được.' }
};
async function takeAllowance(res, field, userId, email) {
  const { max, what, note } = ALLOWANCES[field];
  const r = await chargeDailyUsage(userId, [{ field, add: 1, max }], email);
  if (r.ok) return true;
  sendJson(res, 429, {
    error: `Bạn đã dùng hết ${max} ${what} của hôm nay.${note} Hạn mức được làm mới lúc 00:00 (giờ Việt Nam).`,
    code: 'ASSIST_LIMIT'
  });
  return false;
}

function sendJson(res, status, data, extraHeaders = {}) {
  const req = res._req;
  const rawBuf = Buffer.from(JSON.stringify(data), 'utf8');
  const baseHeaders = {
    ...securityHeaders(req),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    ...extraHeaders
  };
  const encoding = rawBuf.length >= MIN_COMPRESS_BYTES ? negotiateEncoding(req) : 'identity';
  if (encoding === 'identity') {
    res.writeHead(status, { ...baseHeaders, 'Content-Length': rawBuf.length });
    res.end(rawBuf);
    return;
  }
  compressBuffer(rawBuf, encoding, 4)
    .then((compressed) => {
      if (res.headersSent) return;
      res.writeHead(status, {
        ...baseHeaders,
        'Content-Encoding': encoding,
        'Content-Length': compressed.length
      });
      res.end(compressed);
    })
    .catch(() => {
      if (res.headersSent) return;
      res.writeHead(status, { ...baseHeaders, 'Content-Length': rawBuf.length });
      res.end(rawBuf);
    });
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
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('Dữ liệu gửi lên quá lớn (vượt ' + Math.round(maxBytes / 1048576) + ' MB). Hãy thử lại với tài liệu nhỏ hơn.'), { statusCode: 413 }));
        return;
      }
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
  const font = safePath.match(EXPORT_FONT_ROUTE);
  const fullPath = font ? path.join(__dirname, 'lib', 'fonts', font[1]) : path.normalize(path.join(PUBLIC_DIR, safePath));
  const secHeaders = securityHeaders(req);
  if (!font && !fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, secHeaders);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (statErr, stat) => {
    if (statErr || !stat.isFile()) {
      res.writeHead(404, { ...secHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const normPath = fullPath.split(path.sep).join('/');
    const isVendor = normPath.includes('/public/vendor/');
    const isLongStatic = Boolean(font) || normPath.includes('/public/wordlists/') || normPath.includes('/public/assets/');
    const cacheControl = isVendor
      ? 'public, max-age=31536000, immutable'
      : isLongStatic
        ? 'public, max-age=604800, stale-while-revalidate=86400'
        : ['.html', '.js', '.mjs', '.css', '.json', '.webmanifest'].includes(ext)
          ? 'no-cache'
          : 'public, max-age=3600';

    const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const lastModified = stat.mtime.toUTCString();
    const isCompressible = COMPRESSIBLE_EXTS.has(ext) && stat.size >= MIN_COMPRESS_BYTES;
    const encoding = isCompressible ? negotiateEncoding(req) : 'identity';

    const commonHeaders = {
      ...secHeaders,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': cacheControl,
      ETag: etag,
      'Last-Modified': lastModified,
      ...(normPath.endsWith('/public/sw.js') ? { 'Service-Worker-Allowed': '/' } : {}),
      ...(isCompressible ? { Vary: 'Accept-Encoding' } : {})
    };

    const inm = String(req.headers['if-none-match'] || '').trim();
    if (inm && (inm === etag || inm === `W/${etag}`)) {
      res.writeHead(304, commonHeaders);
      res.end();
      return;
    }

    const isHead = req.method === 'HEAD';
    if (encoding === 'identity') {
      if (isHead) {
        res.writeHead(200, { ...commonHeaders, 'Content-Length': stat.size });
        res.end();
        return;
      }
      fs.readFile(fullPath, (err, content) => {
        if (err) {
          res.writeHead(404, { ...secHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        res.writeHead(200, { ...commonHeaders, 'Content-Length': content.length });
        res.end(content);
      });
      return;
    }

    const cacheKey = `${fullPath}|${etag}|${encoding}`;
    const cached = staticCompressCache.get(cacheKey);
    if (cached) {
      res.writeHead(200, {
        ...commonHeaders,
        'Content-Encoding': encoding,
        'Content-Length': cached.buf.length
      });
      res.end(isHead ? undefined : cached.buf);
      return;
    }

    fs.readFile(fullPath, (err, content) => {
      if (err) {
        res.writeHead(404, { ...secHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      compressBuffer(content, encoding, 5)
        .then((compressed) => {
          cacheStaticBuffer(cacheKey, compressed);
          res.writeHead(200, {
            ...commonHeaders,
            'Content-Encoding': encoding,
            'Content-Length': compressed.length
          });
          res.end(isHead ? undefined : compressed);
        })
        .catch(() => {
          res.writeHead(200, { ...commonHeaders, 'Content-Length': content.length });
          res.end(isHead ? undefined : content);
        });
    });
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
    const rl = checkRateLimit('auth-google', getClientIp(req), 20, 5 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(
        res,
        429,
        { error: 'Quá nhiều yêu cầu đăng nhập. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' },
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }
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
    res.writeHead(200, { ...securityHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(method === 'HEAD' ? undefined : JSON.stringify({ ok: true, uptime: Math.round(process.uptime()) }));
  }
  if (method === 'HEAD' && pathname === '/api/state') {
    res.writeHead(200, { ...securityHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end();
  }

  // GET /api/state -> returns per-user folders, glossary, and lightweight document summaries (blocks lazy-loaded via GET /api/documents/:id)
  if (method === 'GET' && pathname === '/api/state') {
    const [store, storage] = await Promise.all([
      userId
        ? readStore(userId, { summaryOnly: true })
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
    const name = clip((body.name || '').trim(), 80);
    if (!name) return sendJson(res, 400, { error: 'Tên thư mục không được trống' });
    if ((await readWorkspace(userId)).folders.length >= 100) {
      return sendJson(res, 413, { error: 'Bạn đã có quá nhiều thư mục (tối đa 100).', code: 'TOO_MANY_FOLDERS' });
    }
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
    const source = clip((body.source || '').trim(), 200);
    if (!source) return sendJson(res, 400, { error: 'Thuật ngữ gốc không được trống' });
    const mode = body.mode === 'keep' ? 'keep' : 'fixed';
    const target = mode === 'keep' ? source : clip((body.target || source).trim(), 200);
    const terms = (await readWorkspace(userId)).glossary;
    if (terms.length >= 1000 && !terms.some((g) => String(g.source).toLowerCase() === source.toLowerCase())) {
      return sendJson(res, 413, { error: 'Từ điển thuật ngữ của bạn đã đầy (tối đa 1000 mục).', code: 'GLOSSARY_FULL' });
    }
    const entry = {
      id: `g-${crypto.randomBytes(4).toString('hex')}`,
      source,
      mode,
      target,
      domain: clip(body.domain || 'general', 40),
      note: clip((body.note || '').trim(), 300)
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
    const rl = checkRateLimit('parse-url', String(userId), 40, 5 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Bạn gửi quá nhiều liên kết liên tiếp. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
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
    // A run unlocks the app's requests, not an unlimited stream of them: each account also has a daily volume
    const burst = checkRateLimit('translate', String(userId), LIMITS.translateRequestsPerMinute, 60 * 1000);
    if (!burst.ok) {
      return sendJson(res, 429, { error: 'Bạn gửi yêu cầu dịch quá nhanh. Vui lòng thử lại sau ít giây.', code: 'RATE_LIMITED' }, { 'Retry-After': String(burst.retryAfterSec) });
    }
    const blocks = Array.isArray(body.blocks) ? body.blocks : [];
    const chars = blocks.reduce((n, b) => n + (typeof b?.source === 'string' ? b.source.length : 0), 0);
    if (blocks.length > LIMITS.blocksPerRequest || chars > LIMITS.charsPerRequest) {
      return sendJson(res, 413, { error: 'Một lần gửi dịch quá lớn. Hãy chia văn bản thành các đoạn ngắn hơn.', code: 'REQUEST_TOO_LARGE' });
    }
    const volume = await chargeDailyUsage(
      userId,
      [
        { field: 'translateRequests', add: 1, max: LIMITS.translateRequestsPerDay },
        { field: 'translateChars', add: chars, max: LIMITS.translateCharsPerDay }
      ],
      user?.email
    );
    if (!volume.ok) {
      return sendJson(res, 429, {
        error: 'Bạn đã dịch hết khối lượng cho phép của hôm nay. Hạn mức được làm mới lúc 00:00 (giờ Việt Nam).',
        code: 'VOLUME_LIMIT'
      });
    }
    // Avoid reading all user documents from MongoDB on every chunk; only fetch workspace glossary if omitted
    const glossary = boundedGlossary(Array.isArray(body.glossary) ? body.glossary : (await readWorkspace(userId)).glossary);
    const result = await translateBlocks(blocks, {
      sourceLang: clip(body.sourceLang || 'auto', 20),
      targetLang: clip(body.targetLang || 'vi', 20),
      domain: clip(body.domain || 'general', 40),
      tone: clip(body.tone || 'formal', 40),
      glossary,
      reflection: Boolean(body.reflection),
      skipCache: Boolean(body.fresh), // "translate again" on an already translated document
      docContext: body.docContext && typeof body.docContext === 'object'
        ? { title: String(body.docContext.title || '').slice(0, 200), abstract: String(body.docContext.abstract || '').slice(0, 700) }
        : undefined
    });
    return sendJson(res, 200, result);
  }

  // POST /api/extract-names -> fixed target-language spelling for every proper name in the document (needs a valid run, like /api/translate)
  if (method === 'POST' && pathname === '/api/extract-names') {
    const body = await readRequestBody(req);
    if (!(await hasTranslationRun(userId, body.runId, user?.email))) {
      return sendJson(res, 429, { error: 'Cần bắt đầu một lượt dịch hợp lệ (hoặc đã hết lượt dịch hôm nay).', code: 'RUN_REQUIRED' });
    }
    const volume = await chargeDailyUsage(userId, [{ field: 'translateRequests', add: 1, max: LIMITS.translateRequestsPerDay }], user?.email);
    if (!volume.ok) return sendJson(res, 200, { names: [] });
    try {
      const blocks = (Array.isArray(body.blocks) ? body.blocks : []).map((b) => ({ type: b?.type, source: typeof b?.source === 'string' ? b.source : '' }));
      const names = await extractNames(blocks, { sourceLang: clip(body.sourceLang || 'auto', 20), targetLang: clip(body.targetLang || 'vi', 20) });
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
    if (!(await takeOcrQuota(String(userId), OCR_DAILY_LIMIT_PER_USER, user?.email))) {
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
    if (!(await takeOcrQuota(String(userId), OCR_DAILY_LIMIT_PER_USER, user?.email))) {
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
    if (!(await takeOcrQuota(String(userId), OCR_DAILY_LIMIT_PER_USER, user?.email))) {
      return sendJson(res, 429, { error: `Đã dùng hết ${OCR_DAILY_LIMIT_PER_USER} lượt OCR hôm nay.`, code: 'OCR_DAILY_LIMIT' });
    }
    const result = await transcribeMathImages(items.map((it) => ({ kind: it.kind === 'display' ? 'display' : 'text', imageDataUrl: it.imageDataUrl, hint: String(it.hint || '').slice(0, 900) })));
    if (!result.available) return sendJson(res, 503, { error: 'Máy chủ chưa cấu hình GEMINI_API_KEY.', code: 'NO_SERVER_KEY' });
    return sendJson(res, 200, { items: result.items });
  }

  // POST /api/documents -> create or update document in history
  if (method === 'POST' && pathname === '/api/documents') {
    const body = await readRequestBody(req);
    const id = body.id ? clip(body.id, 100) : `doc-${crypto.randomBytes(4).toString('hex')}`;
    const doc = {
      id,
      title: clip((body.title || 'Tài liệu học thuật chưa đặt tên').trim(), 500),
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
      let pdfBuf = await readRawBody(req, 13 * 1024 * 1024);
      // Trim any leading BOM/preamble bytes before %PDF- (common in OJS journal downloads)
      const magicIdx = Buffer.from(pdfBuf.subarray(0, Math.min(2048, pdfBuf.length))).toString('latin1').indexOf('%PDF-');
      if (magicIdx > 0) pdfBuf = pdfBuf.subarray(magicIdx);
      const saved = await saveDocumentPdf(docId, pdfBuf, userId);
      return sendJson(res, 200, { ok: true, docId, ...saved });
    }
    if (method === 'GET') {
      const pdfBuf = await getDocumentPdf(docId, userId);
      if (!pdfBuf) {
        return sendJson(res, 404, { error: 'Chưa có file PDF gốc lưu cho tài liệu này.' });
      }
      res.writeHead(200, {
        ...securityHeaders(req),
        'Content-Type': 'application/pdf',
        'Content-Length': pdfBuf.length,
        'Cache-Control': 'private, max-age=86400'
      });
      res.end(pdfBuf);
      return;
    }
  }

  // GET /api/documents/:id -> lazy-load full document (including blocks[]) on demand
  const singleDocMatch = pathname.match(/^\/api\/documents\/([^/]+)$/);
  if (method === 'GET' && singleDocMatch) {
    const docId = decodeURIComponent(singleDocMatch[1]);
    const doc = await getDocument(docId, userId);
    if (!doc) return sendJson(res, 404, { error: 'Không tìm thấy tài liệu.' });
    return sendJson(res, 200, { document: doc });
  }

  // DELETE /api/documents/:id
  if (method === 'DELETE' && pathname.startsWith('/api/documents/')) {
    const id = decodeURIComponent(pathname.replace('/api/documents/', ''));
    const result = await deleteDocument(id, userId);
    return sendJson(res, 200, result);
  }

  // POST /api/summarize -> AI Summary extraction
  if (method === 'POST' && pathname === '/api/summarize') {
    const rl = checkRateLimit('summarize', String(userId), 30, 15 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Bạn đã tạo quá nhiều bản tóm tắt trong thời gian ngắn. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
    const body = await readRequestBody(req);
    if (!(await takeAllowance(res, 'assist', userId, user?.email))) return;
    const summary = await generateAcademicSummary({ ...body.document, title: clip(body.document?.title, 300) });
    return sendJson(res, 200, { summary });
  }

  // GET /api/dictionary/stats -> count of entries indexed in MongoDB Atlas dictionary_entries
  if (method === 'GET' && pathname === '/api/dictionary/stats') {
    const { getMongoDictionaryStats } = require('./lib/store');
    const stats = await getMongoDictionaryStats();
    return sendJson(res, 200, stats);
  }

  // GET /api/lookup/word?w=&sl=&tl= and /api/lookup/term?q=&sl=&tl= -> dictionary / Wikipedia / Wikidata entry, cached in MongoDB for everyone
  if (method === 'GET' && (pathname === '/api/lookup/word' || pathname === '/api/lookup/term')) {
    const rl = checkRateLimit('lookup', String(userId), 150, 5 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Tra cứu quá nhanh, thử lại sau ít giây.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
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
    const rl = checkRateLimit('papers-search', String(userId), 50, 5 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Tìm kiếm bài báo quá nhanh. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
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

  // POST /api/grammar-check -> Step 3 Grammar & Academic Prose Normalization (LanguageTool API + Vale-style Academic Rules)
  if (method === 'POST' && pathname === '/api/grammar-check') {
    const rl = checkRateLimit('grammar', String(userId), 30, 15 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Bạn đã kiểm tra ngữ pháp quá nhanh. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
    const body = await readRequestBody(req);
    const result = await checkAcademicGrammar(body.blocks || [], body.targetLang || 'vi');
    return sendJson(res, 200, result);
  }

  // POST /api/chat-paper -> Grounded RAG Q&A over retrieved paper passages with [Trang X] citations
  if (method === 'POST' && pathname === '/api/chat-paper') {
    const rl = checkRateLimit('chat-paper', String(userId), 40, 15 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Bạn đặt quá nhiều câu hỏi liên tiếp. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
    const body = await readRequestBody(req);
    if (!(await takeAllowance(res, 'assist', userId, user?.email))) return;
    const out = await answerPaperQuestion(clip(body.question, 2000), body.passages || [], { title: clip(body.docMeta?.title, 300) });
    return sendJson(res, 200, out);
  }

  // POST /api/defense/questions | grade | verdict -> mock defense: an AI committee reviews the paper, asks and marks
  if (method === 'POST' && pathname.startsWith('/api/defense/')) {
    const step = defenseSteps.get(pathname.slice('/api/defense/'.length));
    if (step) {
      const rl = checkRateLimit('defense', String(userId), 60, 15 * 60 * 1000);
      if (!rl.ok) {
        return sendJson(res, 429, { error: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
      }
      const body = await readRequestBody(req, 1024 * 1024);
      if (!(await takeAllowance(res, 'defense', userId, user?.email))) return;
      return sendJson(res, 200, await step(body));
    }
  }

  // POST /api/explain-term -> Explain highlighted term
  if (method === 'POST' && pathname === '/api/explain-term') {
    const rl = checkRateLimit('explain-term', String(userId), 40, 15 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Bạn đã giải thích quá nhiều thuật ngữ trong thời gian ngắn. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
    const body = await readRequestBody(req);
    if (!(await takeAllowance(res, 'explain', userId, user?.email))) return;
    const info = await explainAcademicTerm(clip(body.phrase, 500), clip(body.domain || 'cs-ai', 40));
    return sendJson(res, 200, info);
  }

  // POST /api/repair-pdf -> raw PDF in, MuPDF-rewritten copy out (fixes slightly damaged files that pdf.js cannot read)
  if (method === 'POST' && pathname === '/api/repair-pdf') {
    const rl = checkRateLimit('repair-pdf', String(userId), 30, 15 * 60 * 1000);
    if (!rl.ok) return sendJson(res, 429, { error: 'Bạn sửa PDF quá nhanh. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' });
    const raw = await readRawBody(req, 13 * 1024 * 1024);
    const { repairPdf } = require('./lib/pdf-repair');
    const fixed = await heavyJobs.run(() => repairPdf(raw));
    if (!fixed) return sendJson(res, 422, { error: 'Không sửa được file PDF này.', code: 'REPAIR_FAILED' });
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': fixed.length, 'Cache-Control': 'no-store' });
    return res.end(fixed);
  }

  // POST /api/export-pdf-inplace -> True vector in-place PDF export (MuPDF WASM text-only redaction + pdf-lib/fontkit Unicode overlay)
  if (method === 'POST' && pathname === '/api/export-pdf-inplace') {
    const rl = checkRateLimit('export-pdf-inplace', String(userId), 30, 15 * 60 * 1000);
    if (!rl.ok) {
      return sendJson(res, 429, { error: 'Bạn xuất PDF quá nhanh. Vui lòng thử lại sau ít phút.', code: 'RATE_LIMITED' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
    const body = await readRequestBody(req, 36 * 1024 * 1024);
    const doc = body.document || {};
    const docId = String(body.docId || doc.id || '').trim();
    // If client explicitly sends pdfBase64 (e.g. IndexedDB retry after 404/422), prefer it over a potentially missing/corrupt cloud copy
    let pdfBuf =
      typeof body.pdfBase64 === 'string' && body.pdfBase64.length > 100
        ? Buffer.from(body.pdfBase64, 'base64')
        : null;
    if (!pdfBuf || pdfBuf.length < 100) {
      pdfBuf = docId ? await getDocumentPdf(docId, userId) : null;
    }
    if (!pdfBuf || pdfBuf.length < 100) {
      return sendJson(res, 404, { error: 'Chưa có file PDF gốc cho tài liệu này. Hãy gắn lại file PDF gốc rồi thử xuất lại.' });
    }
    const out = await heavyJobs.run(() =>
      generateInPlaceTranslatedPdf(pdfBuf, doc, {
        bilingual: Boolean(body.bilingual),
        fontStyle: body.fontStyle || null,
        translatedFigures: body.translatedFigures || null
      })
    );
    const asciiFallback = out.filename.replace(/[^\x20-\x7E]+/g, '_');
    res.writeHead(200, {
      ...securityHeaders(req),
      'Content-Type': 'application/pdf',
      'Content-Length': out.bytes.length,
      'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
      'X-PPP-InPlace-Engine': out.usedMuPdf ? 'mupdf+pdf-lib' : 'pdf-lib-mask',
      'X-PPP-Blocks-Placed': String(out.blocksPlaced),
      'Cache-Control': 'no-store'
    });
    res.end(Buffer.from(out.bytes));
    return;
  }

  // POST /api/export -> Export MD / Bilingual MD / DOCX (Word HTML)
  if (method === 'POST' && pathname === '/api/export') {
    const body = await readRequestBody(req);
    const doc = body.document || {};
    const format = body.format || 'markdown';
    const safeName = await safeFileStem(doc.title);

    if (format === 'markdown') {
      const content = await exportMarkdown(doc);
      return sendJson(res, 200, { filename: `${safeName}.md`, mime: 'text/markdown;charset=utf-8', content });
    }
    if (format === 'bilingual-md') {
      const content = await exportBilingualMarkdown(doc);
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
  res._req = req;
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj.pathname);
    } else {
      serveStatic(req, res, urlObj.pathname);
    }
  } catch (err) {
    if (err?.code === 'SERVER_BUSY') return sendJson(res, 503, { error: err.message, code: 'SERVER_BUSY' }, { 'Retry-After': '15' });
    const expected = err?.statusCode >= 400 && err.statusCode < 500;
    sendJson(res, expected ? err.statusCode : 500, { error: err.message || 'Internal Server Error', ...(expected && err.code ? { code: err.code } : {}) });
  }
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`PPP Translate Academic Studio running at http://0.0.0.0:${PORT}`);
  });

  // Clean Graceful Shutdown on Render redeploy / SIGTERM / SIGINT
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}, shutting down cleanly...`);
    const forceTimer = setTimeout(() => process.exit(0), 6000);
    forceTimer.unref();
    server.close(async () => {
      await closeStorage();
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // A rejected promise nobody awaits (a background save, a lookup that timed out) must not take every user's session down with it: log it and carry on.
  // A real uncaught exception leaves the process in an unknown state, so that one is logged and the server exits cleanly for Render to restart it.
  process.on('unhandledRejection', (reason) => console.error('[Server] unhandled rejection:', reason && reason.stack ? reason.stack : reason));
  process.on('uncaughtException', (err) => {
    console.error('[Server] uncaught exception:', err && err.stack ? err.stack : err);
    shutdown('uncaughtException');
  });
}

module.exports = server;
