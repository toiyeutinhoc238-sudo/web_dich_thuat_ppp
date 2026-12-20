'use strict';
/**
 * Downloads an open-access PDF for the browser (most publishers send no CORS headers, so the page cannot fetch it itself).
 * The server fetches arbitrary URLs for the user, so it is locked down:
 *   - https only, no credentials in the URL, standard port only
 *   - every address the host name resolves to (also on each redirect) must be public: loopback, private, link-local,
 *     carrier-grade NAT, multicast and cloud-metadata ranges are refused. The check runs inside the socket's own DNS
 *     lookup, so the address that was checked is the address that is connected to (no DNS-rebinding gap)
 *   - at most 4 redirects, 30 s, 60 MB, and the body must start with %PDF
 */
const https = require('https');
const dns = require('dns');
const net = require('net');

const MAX_BYTES = 60 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 30000;

function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a >= 224) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicIp(mapped[1]);
    const hexMapped = v.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16), lo = parseInt(hexMapped[2], 16);
      return isPublicIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    // ::, ::1, IPv4-compatible (::a.b.c.d), NAT64 (64:ff9b::) and 6to4 (2002::) can all hide a private IPv4 address
    if (v.startsWith('::') || v.startsWith('64:ff9b:') || v.startsWith('2002:')) return false;
    if (/^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v)) return false;
    return true;
  }
  return false;
}

function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: net.isIPv6(addrs) ? 6 : 4 }];
    if (!list.length || !list.every((a) => isPublicIp(a.address))) return cb(new Error('Địa chỉ không được phép.'));
    if (options && options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

function validateUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('Liên kết PDF không hợp lệ.');
  }
  if (u.protocol !== 'https:') throw new Error('Chỉ hỗ trợ liên kết https.');
  if (u.username || u.password) throw new Error('Liên kết PDF không hợp lệ.');
  if (u.port && u.port !== '443') throw new Error('Cổng không được phép.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicIp(host)) throw new Error('Địa chỉ không được phép.');
  return u;
}

function fetchOnce(u) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      u,
      {
        lookup: safeLookup,
        timeout: TIMEOUT_MS,
        headers: { 'User-Agent': 'PPP-Translate/1.0 (academic paper translation tool)', Accept: 'application/pdf,*/*;q=0.5' }
      },
      resolve
    );
    req.on('timeout', () => req.destroy(new Error('Máy chủ PDF phản hồi quá chậm.')));
    req.on('error', reject);
  });
}

/** @returns {Promise<Buffer>} the PDF bytes */
async function downloadPdf(rawUrl) {
  let u = validateUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchOnce(u);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      if (hop === MAX_REDIRECTS) throw new Error('Quá nhiều lần chuyển hướng.');
      u = validateUrl(new URL(res.headers.location, u).href);
      continue;
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new Error(`Máy chủ PDF trả về mã ${res.statusCode}.`);
    }
    const declared = Number(res.headers['content-length'] || 0);
    if (declared > MAX_BYTES) {
      res.destroy();
      throw new Error('File PDF quá lớn (tối đa 60 MB).');
    }
    const chunks = [];
    let size = 0;
    for await (const c of res) {
      size += c.length;
      if (size > MAX_BYTES) {
        res.destroy();
        throw new Error('File PDF quá lớn (tối đa 60 MB).');
      }
      chunks.push(c);
    }
    const buf = Buffer.concat(chunks);
    if (buf.length < 1000 || buf.subarray(0, 1024).indexOf('%PDF') < 0) {
      throw new Error('Liên kết này không trả về file PDF (có thể bài cần đăng nhập hoặc chỉ có trang web).');
    }
    return buf;
  }
  throw new Error('Không tải được PDF.');
}

module.exports = { downloadPdf, isPublicIp, validateUrl };
