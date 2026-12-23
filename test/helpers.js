'use strict';
// Shared helpers for the test suite (node:test, no extra framework).
const zlib = require('zlib');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b) => {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** Reads a ZIP from memory and checks sizes and CRCs. @returns {{files: Map<string, Buffer>, errors: string[]}} */
function readZip(bytes) {
  const b = Buffer.from(bytes);
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a ZIP file (no end-of-central-directory record)');
  const n = b.readUInt16LE(e + 10);
  let p = b.readUInt32LE(e + 16);
  const files = new Map();
  const errors = [];
  for (let i = 0; i < n; i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = b.readUInt16LE(p + 10);
    const crc = b.readUInt32LE(p + 16);
    const csz = b.readUInt32LE(p + 20);
    const usz = b.readUInt32LE(p + 24);
    const nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32);
    const lho = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + el + cl;
    const ds = lho + 30 + b.readUInt16LE(lho + 26) + b.readUInt16LE(lho + 28);
    const raw = b.subarray(ds, ds + csz);
    let data;
    try { data = method === 0 ? raw : zlib.inflateRawSync(raw); } catch (err) { errors.push(`${name}: ${err.message}`); continue; }
    if (data.length !== usz) errors.push(`${name}: size mismatch`);
    if (crc32(data) !== crc) errors.push(`${name}: CRC mismatch`);
    files.set(name, data);
  }
  return { files, errors };
}

/** Minimal XML well-formedness check (balanced tags, one root). Returns an error string or null. */
function xmlProblem(xml) {
  const s = String(xml).replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const stack = [];
  let m, last = 0, roots = 0;
  while ((m = re.exec(s))) {
    if (/<[^>]*$/.test(s.slice(last, m.index)) && s.slice(last, m.index).includes('<')) return `stray "<" near ${m.index}`;
    last = re.lastIndex;
    const [, close, name, , selfClose] = m;
    if (close) {
      if (stack.pop() !== name) return `mismatched </${name}> near ${m.index}`;
    } else if (!selfClose) {
      if (!stack.length) roots++;
      stack.push(name);
    } else if (!stack.length) roots++;
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  if (roots !== 1) return `${roots} root elements`;
  return null;
}

/** Plain text of every page of a PDF (MuPDF structured text), plus the font sizes of its lines. */
async function readPdf(bytes) {
  const mupdf = (await import('mupdf')).default;
  const doc = mupdf.Document.openDocument(Buffer.from(bytes), 'application/pdf');
  const pages = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    const st = page.toStructuredText('preserve-whitespace');
    const lines = [];
    for (const blk of JSON.parse(st.asJSON()).blocks || []) for (const ln of blk.lines || []) lines.push({ text: ln.text || '', size: ln.font?.size || 0, y: ln.bbox.y, x: ln.bbox.x });
    pages.push({ text: st.asText(), lines });
  }
  return pages;
}

const fileIfExists = (...p) => {
  const f = path.join(ROOT, ...p);
  return fs.existsSync(f) ? f : null;
};

module.exports = { ROOT, readZip, xmlProblem, readPdf, fileIfExists, crc32 };
