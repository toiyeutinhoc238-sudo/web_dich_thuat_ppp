const crypto = require('crypto');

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
  // Deterministic secret derived from persistent server env configuration so active 24h sessions
  // survive Render redeploys and Free-tier spin-down/cold-start restarts without logging users out!
  const seed = [
    'ppp-translate-session-secret-v2',
    (process.env.MONGODB_URI || '').trim(),
    (process.env.GEMINI_API_KEY || '').trim(),
    getGoogleClientId()
  ].join('::');
  return crypto.createHash('sha256').update(seed).digest('hex');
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
  const parts = token.split('.');
  if (parts.length !== 2) return { status: 'invalid', session: null }; // exactly data.signature: a token with extra segments is not the token that was issued
  const [data, sig] = parts;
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
    if (k) {
      try {
        map[k] = decodeURIComponent(v);
      } catch {
        map[k] = v; // a malformed %-sequence from a client is just an invalid value, never an exception
      }
    }
  }
  return map;
}

function extractBearerToken(req) {
  const auth = String(req.headers?.authorization || '').trim();
  if (/^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  return '';
}

function getSessionInfo(req) {
  const cookies = parseCookies(req);
  const cookieToken = cookies[COOKIE_NAME] || '';
  const bearerToken = extractBearerToken(req);

  const cookieRes = cookieToken ? verifySessionDetailed(cookieToken) : { status: 'missing', session: null };
  if (cookieRes.status === 'valid' && cookieRes.session?.sub) {
    return {
      user: {
        sub: cookieRes.session.sub,
        email: cookieRes.session.email,
        name: cookieRes.session.name,
        picture: cookieRes.session.picture
      },
      expiresAt: cookieRes.session.exp,
      expired: false,
      token: cookieToken
    };
  }

  const bearerRes = bearerToken ? verifySessionDetailed(bearerToken) : { status: 'missing', session: null };
  if (bearerRes.status === 'valid' && bearerRes.session?.sub) {
    return {
      user: {
        sub: bearerRes.session.sub,
        email: bearerRes.session.email,
        name: bearerRes.session.name,
        picture: bearerRes.session.picture
      },
      expiresAt: bearerRes.session.exp,
      expired: false,
      token: bearerToken
    };
  }

  return {
    user: null,
    expiresAt: null,
    expired: cookieRes.status === 'expired' || bearerRes.status === 'expired',
    token: null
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
    `Max-Age=${maxAgeSec}`,
    `Expires=${new Date(expiresAt).toUTCString()}`
  ];
  if (isHttps) flags.push('Secure');
  return { cookie: flags.join('; '), expiresAt, token };
}

function buildClearSessionCookie(isHttps = true) {
  const flags = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
  ];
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
  // An unverified e-mail must never be trusted (admin check relies on it)
  const emailVerified = !(info.email_verified === false || info.email_verified === 'false');
  return {
    sub: String(info.sub),
    email: emailVerified ? String(info.email || '') : '',
    name: String(info.name || info.email || 'Người dùng Google'),
    picture: String(info.picture || '')
  };
}

module.exports = {
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  getGoogleClientId,
  getSessionSecret,
  getSessionInfo,
  getAuthenticatedUser,
  buildSessionCookie,
  buildClearSessionCookie,
  verifyGoogleIdToken
};
