const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SECRET_FILE = path.join(DATA_DIR, '.session_secret');
const COOKIE_NAME = 'ppp_session';
const SESSION_TTL_SECONDS = 24 * 60 * 60; // Exact 24 hours
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const DEFAULT_GOOGLE_CLIENT_ID =
  '976502172307-q6lsed0gssm2udppc8cda0ai8u5e4alg.apps.googleusercontent.com';

function getGoogleClientId() {
  return (process.env.GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID).trim();
}

function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) {
    return process.env.SESSION_SECRET.trim();
  }
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(SECRET_FILE)) {
      return fs.readFileSync(SECRET_FILE, 'utf8').trim();
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, generated, 'utf8');
    return generated;
  } catch {
    return crypto.createHash('sha256').update(getGoogleClientId()).digest('hex');
  }
}

function signSession(payload) {
  const secret = getSessionSecret();
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySessionDetailed(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return { status: 'missing', session: null };
  }
  const [data, sig] = token.split('.');
  if (!data || !sig) return { status: 'invalid', session: null };
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { status: 'invalid', session: null };
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed || !parsed.sub) return { status: 'invalid', session: null };
    if (!parsed.exp || Date.now() >= parsed.exp) {
      return { status: 'expired', session: parsed };
    }
    return { status: 'valid', session: parsed };
  } catch {
    return { status: 'invalid', session: null };
  }
}

function verifySession(token) {
  const res = verifySessionDetailed(token);
  return res.status === 'valid' ? res.session : null;
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  }
  return map;
}

function getSessionInfo(req) {
  const cookies = parseCookies(req);
  const result = verifySessionDetailed(cookies[COOKIE_NAME]);
  if (result.status === 'valid' && result.session?.sub) {
    return {
      user: {
        sub: result.session.sub,
        email: result.session.email,
        name: result.session.name,
        picture: result.session.picture
      },
      expiresAt: result.session.exp,
      expired: false
    };
  }
  return {
    user: null,
    expiresAt: null,
    expired: result.status === 'expired'
  };
}

function getAuthenticatedUser(req) {
  return getSessionInfo(req).user;
}

function buildSessionCookie(user, isHttps = true, ttlMs = SESSION_TTL_MS) {
  const safeTtlMs = Math.max(1000, Number(ttlMs) || SESSION_TTL_MS);
  const expiresAt = Date.now() + safeTtlMs;
  const maxAgeSec = Math.max(1, Math.floor(safeTtlMs / 1000));
  const token = signSession({
    sub: user.sub,
    email: user.email,
    name: user.name,
    picture: user.picture,
    iat: Date.now(),
    exp: expiresAt
  });
  const flags = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (isHttps) flags.push('Secure');
  return { cookie: flags.join('; '), expiresAt };
}

function buildClearSessionCookie(isHttps = true) {
  const flags = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isHttps) flags.push('Secure');
  return flags.join('; ');
}

/**
 * Verifies a Google Identity Services JWT credential directly with Google's official tokeninfo API.
 */
async function verifyGoogleIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Thiếu mã xác thực Google (ID Token).');
  }
  const clientId = getGoogleClientId();
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
  );
  const info = await res.json().catch(() => ({}));
  if (!res.ok || !info.sub) {
    throw new Error(info.error_description || 'Mã xác thực Google không hợp lệ hoặc đã hết hạn.');
  }
  if (clientId && info.aud !== clientId) {
    throw new Error('Google Client ID không khớp với cấu hình hệ thống.');
  }
  return {
    sub: String(info.sub),
    email: String(info.email || ''),
    name: String(info.name || info.email || 'Người dùng Google'),
    picture: String(info.picture || '')
  };
}

module.exports = {
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  getGoogleClientId,
  getSessionInfo,
  getAuthenticatedUser,
  buildSessionCookie,
  buildClearSessionCookie,
  verifyGoogleIdToken
};
