'use strict';
/**
 * Downloads the LaTeX SOURCE of an arXiv paper (https://arxiv.org/e-print/<id>), unpacks it (gzip, optionally tar)
 * and returns ONE flattened .tex text (\input / \include resolved) plus the .bbl bibliography when present.
 * Only arxiv.org hosts are contacted (the id is validated), so this is not an open proxy.
 */
const https = require('https');
const zlib = require('zlib');

const MAX_DOWNLOAD = 40 * 1024 * 1024;
const MAX_UNPACKED = 120 * 1024 * 1024;
const MAX_FILE = 4 * 1024 * 1024;
const MAX_TOTAL_TEXT = 12 * 1024 * 1024;
const TIMEOUT_MS = 30000;
const ID_RE = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/;

function isArxivHost(h) {
  return h === 'arxiv.org' || h === 'export.arxiv.org' || h === 'www.arxiv.org' || h.endsWith('.arxiv.org');
}

function get(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: TIMEOUT_MS, headers: { 'User-Agent': 'PPP-Translate/1.0 (academic paper translation tool)', Accept: '*/*' } }, resolve);
    req.on('timeout', () => req.destroy(new Error('arXiv phản hồi quá chậm.')));
    req.on('error', reject);
  });
}

async function download(id) {
  let u = new URL(`https://arxiv.org/e-print/${id}`);
  for (let hop = 0; hop < 4; hop++) {
    if (u.protocol !== 'https:' || !isArxivHost(u.hostname)) throw new Error('Chuyển hướng không hợp lệ.');
    const res = await get(u);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      u = new URL(res.headers.location, u);
      continue;
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new Error(`arXiv trả về mã ${res.statusCode} cho mã nguồn bài này.`);
    }
    const chunks = [];
    let size = 0;
    for await (const c of res) {
      size += c.length;
      if (size > MAX_DOWNLOAD) {
        res.destroy();
        throw new Error('Mã nguồn bài báo quá lớn.');
      }
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }
  throw new Error('Quá nhiều lần chuyển hướng.');
}

/** Minimal tar reader: returns [{ name, data }] for regular files (supports GNU long names and pax paths). */
function untar(buf) {
  const files = [];
  let off = 0;
  let longName = null;
  let paxPath = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    let name = h.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const prefix = h.toString('utf8', 345, 500).replace(/\0.*$/s, '');
    if (prefix && h.toString('latin1', 257, 262) === 'ustar') name = `${prefix}/${name}`;
    const size = parseInt(h.toString('ascii', 124, 136).replace(/\0.*$/s, '').trim() || '0', 8) || 0;
    const type = String.fromCharCode(h[156] || 48);
    off += 512;
    const data = buf.subarray(off, off + size);
    off += Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (type === 'x') {
      const m = data.toString('utf8').match(/\d+ path=([^\n]+)\n/);
      if (m) paxPath = m[1];
      continue;
    }
    if (type === '0' || type === '\0') {
      files.push({ name: longName || paxPath || name, data });
    }
    longName = null;
    paxPath = null;
  }
  return files;
}

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');

function decodeText(buf) {
  const s = buf.toString('utf8');
  return s.includes('\uFFFD') ? buf.toString('latin1') : s;
}

function stripComments(tex) {
  return tex.replace(/(^|[^\\])%[^\n]*/g, '$1');
}

function flatten(mainName, texFiles) {
  const byName = new Map(texFiles.map((f) => [norm(f.name), f.text]));
  const resolve = (ref, fromDir) => {
    const r = norm(ref.trim());
    const cands = [r, `${r}.tex`, fromDir ? `${fromDir}/${r}` : null, fromDir ? `${fromDir}/${r}.tex` : null].filter(Boolean).map(norm);
    for (const c of cands) if (byName.has(c)) return c;
    // match by basename as a last resort
    const base = r.split('/').pop();
    for (const k of byName.keys()) if (k === base || k === `${base}.tex` || k.endsWith(`/${base}`) || k.endsWith(`/${base}.tex`)) return k;
    return null;
  };
  const seen = new Set();
  const expand = (name, depth) => {
    const dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '';
    let text = stripComments(byName.get(name) || '');
    if (depth >= 6) return text;
    return text.replace(/\\(?:input|include|subfile)\s*\{([^}]+)\}|\\input\s+([^\s{}\\]+)/g, (all, a, b) => {
      const target = resolve(a || b, dir);
      if (!target || seen.has(target + ':' + depth)) return '';
      seen.add(target + ':' + depth);
      return '\n' + expand(target, depth + 1) + '\n';
    });
  };
  return expand(mainName, 0);
}

/** @returns {Promise<{ tex: string, bbl: string, files: number }>} */
async function fetchArxivSource(rawId) {
  const id = String(rawId || '').trim().replace(/^arxiv:/i, '');
  if (!ID_RE.test(id)) throw new Error('Mã arXiv không hợp lệ.');
  const gz = await download(id);
  if (gz.subarray(0, 5).toString('latin1') === '%PDF-') {
    throw new Error('Bài này chỉ có PDF trên arXiv (tác giả không công bố mã nguồn LaTeX).');
  }
  let raw;
  try {
    raw = zlib.gunzipSync(gz, { maxOutputLength: MAX_UNPACKED });
  } catch {
    raw = gz; // some e-prints are plain (non-gzip) tex or tar
  }
  const isTar = raw.length > 512 && raw.toString('latin1', 257, 262) === 'ustar';
  const entries = isTar ? untar(raw) : [{ name: 'main.tex', data: raw }];
  const texFiles = [];
  let bbl = '';
  let total = 0;
  for (const e of entries) {
    const n = norm(e.name);
    if (e.data.length > MAX_FILE || n.includes('..')) continue;
    if (/\.tex$/i.test(n)) {
      total += e.data.length;
      if (total > MAX_TOTAL_TEXT) break;
      texFiles.push({ name: n, text: decodeText(e.data) });
    } else if (/\.bbl$/i.test(n) && !bbl) bbl = decodeText(e.data);
  }
  if (!texFiles.length) throw new Error('Không tìm thấy file .tex trong mã nguồn của bài này.');
  const mains = texFiles.filter((f) => /\\documentclass/.test(f.text) && /\\begin\{document\}/.test(f.text));
  const pool = mains.length ? mains : texFiles.filter((f) => /\\begin\{document\}/.test(f.text));
  if (!pool.length) throw new Error('Không xác định được file .tex chính của bài này.');
  const main = pool.sort((a, b) => b.text.length - a.text.length)[0];
  // keep the preamble of the main file but expand every \input into it
  const tex = flatten(norm(main.name), texFiles);
  if (!/\\begin\{document\}/.test(tex)) throw new Error('Mã nguồn LaTeX không đầy đủ.');
  return { tex, bbl, files: texFiles.length };
}

module.exports = { fetchArxivSource, untar, flatten, ID_RE };
