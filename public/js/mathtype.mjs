/**
 * MathType / Microsoft Equation 3.0 equations embedded in Word files -> LaTeX.
 * Word keeps such a formula as an OLE object (word/embeddings/oleObjectN.bin) whose "Equation Native" stream holds
 * MTEF data (version 3 from Equation Editor, version 5 from MathType 4+ and WPS). This module reads that container
 * and turns the MTEF tree into LaTeX so the formula is visible on screen and in exports instead of silently missing.
 *
 * Format references: WIRIS/Design Science "MTEF v5" and "How MTEF is stored in files and objects"; the record layout
 * follows the MIT-licensed Ruby readers jure/mathtype and jure/mathtype_to_mathml (Copyright (c) 2015 Jure Triglav).
 */

import { charToLatex, joinTex, wrapAccent, functionName, textToLatex } from './math-chars.mjs';

/* ---------- OLE compound file (MS-CFB): just enough to read one stream ---------- */

const CFB_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END_OF_CHAIN = 0xfffffffe;

export function readOleStream(bytes, streamName) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 512 || CFB_SIG.some((b, i) => u8[i] !== b)) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const sectorSize = 1 << dv.getUint16(30, true);
  const miniSize = 1 << dv.getUint16(32, true);
  if (sectorSize < 64 || sectorSize > 65536) return null;
  const sector = (n) => {
    const at = (n + 1) * sectorSize;
    return at + sectorSize <= u8.length ? u8.subarray(at, at + sectorSize) : null;
  };
  const u32s = (s) => Array.from({ length: s.length / 4 }, (_, i) => new DataView(s.buffer, s.byteOffset + i * 4, 4).getUint32(0, true));
  // FAT sector list: 109 entries in the header, the rest in DIFAT sectors
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const n = dv.getUint32(76 + i * 4, true);
    if (n < END_OF_CHAIN) fatSectors.push(n);
  }
  let difat = dv.getUint32(68, true);
  for (let guard = 0; difat < END_OF_CHAIN && guard < 1000; guard++) {
    const s = sector(difat);
    if (!s) break;
    const v = u32s(s);
    for (const n of v.slice(0, -1)) if (n < END_OF_CHAIN) fatSectors.push(n);
    difat = v[v.length - 1];
  }
  const fat = fatSectors.flatMap((n) => { const s = sector(n); return s ? u32s(s) : []; });
  const chain = (start, table, read, size) => {
    const parts = [];
    let n = start;
    for (let guard = 0; n < END_OF_CHAIN && guard <= table.length; guard++) {
      const s = read(n);
      if (!s) break;
      parts.push(s);
      n = table[n];
    }
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    parts.reduce((at, p) => { out.set(p, at); return at + p.length; }, 0);
    return size === undefined ? out : out.subarray(0, size);
  };
  const dir = chain(dv.getUint32(48, true), fat, sector);
  const entries = [];
  for (let at = 0; at + 128 <= dir.length; at += 128) {
    const e = new DataView(dir.buffer, dir.byteOffset + at, 128);
    const len = Math.max(0, Math.min(64, e.getUint16(64, true)) - 2);
    let name = '';
    for (let i = 0; i < len; i += 2) name += String.fromCharCode(e.getUint16(i, true));
    entries.push({ name, type: e.getUint8(66), start: e.getUint32(116, true), size: e.getUint32(120, true) });
  }
  const entry = entries.find((e) => e.type === 2 && e.name === streamName);
  if (!entry) return null;
  if (entry.size >= dv.getUint32(56, true)) return chain(entry.start, fat, sector, entry.size);
  const root = entries.find((e) => e.type === 5);
  const miniStream = chain(root.start, fat, sector, root.size);
  const miniFatStart = dv.getUint32(60, true);
  const miniFat = miniFatStart < END_OF_CHAIN ? u32s(chain(miniFatStart, fat, sector)) : [];
  return chain(entry.start, miniFat, (n) => ((n + 1) * miniSize <= miniStream.length ? miniStream.subarray(n * miniSize, (n + 1) * miniSize) : null), entry.size);
}

/* ---------- MTEF records ---------- */

const V3_FENCES = { 0: 'angle', 1: 'paren', 2: 'brace', 3: 'brack', 4: 'bar', 5: 'dbar', 6: 'floor', 7: 'ceil', 8: 'interval', 9: 'interval', 10: 'interval', 11: 'interval', 12: 'interval' };
const V5_FENCES = ['angle', 'paren', 'brace', 'brack', 'bar', 'dbar', 'floor', 'ceil', 'obrack', 'interval'];
const V5_KINDS = { 10: 'root', 11: 'frac', 12: 'ubar', 13: 'obar', 14: 'arrow', 15: 'bigop', 16: 'bigop', 17: 'bigop', 18: 'bigop', 19: 'bigop', 20: 'bigop', 21: 'bigop', 22: 'bigop', 23: 'lim', 24: 'hbrace', 25: 'hbrack', 26: 'ldiv', 27: 'script', 28: 'script', 29: 'script', 30: 'dirac', 31: 'vec', 32: 'tilde', 33: 'hat', 34: 'arc', 35: 'jstatus', 36: 'strike', 37: 'box' };
const V3_KINDS = { 13: 'root', 14: 'frac', 15: 'script', 16: 'ubar', 17: 'obar', 18: 'arrow', 19: 'arrow', 20: 'arrow', 27: 'hbrace', 28: 'hbrace', 39: 'lim', 40: 'ldiv', 41: 'frac', 42: 'bigop', 43: 'bigop', 44: 'script', 45: 'dirac', 46: 'vec', 47: 'vec', 48: 'box' };
for (let s = 21; s <= 26; s++) V3_KINDS[s] = 'bigop';
for (let s = 29; s <= 38; s++) V3_KINDS[s] = 'bigop';

class Reader {
  constructor(u8) { this.u8 = u8; this.at = 0; }
  byte() {
    if (this.at >= this.u8.length) throw new Error('truncated MTEF');
    return this.u8[this.at++];
  }
  word() { const lo = this.byte(); return lo | (this.byte() << 8); }
  peek() { return this.u8[this.at]; }
  skip(n) { this.at += n; }
  str() { let s = ''; for (let b = this.byte(); b; b = this.byte()) s += String.fromCharCode(b); return s; }
  uint() { const b = this.byte(); return b < 255 ? b : this.word(); } // "unsigned integer" of the spec
}

function parseMtef(u8) {
  const r = new Reader(u8);
  const version = r.byte();
  if (version !== 3 && version !== 5) return null;
  r.skip(4); // platform, product, product version, subversion
  if (version === 5) {
    r.str(); // application key ("DSMT6")
    r.skip(1); // equation options (inline / block)
  }
  const nudge = () => {
    const x = r.byte();
    const y = r.byte();
    if (x === 0x80 && y === 0x80) r.skip(4);
  };
  const ruler = () => { r.skip(r.byte() * 3); };
  const optRuler = () => { if (r.peek() === 7) r.byte(); ruler(); };
  let depth = 0;

  /** One record; returns a node, null for records that carry no content, or END. */
  const record = () => {
    if (r.at >= r.u8.length) return END;
    const tag = r.byte();
    const type = version === 3 ? tag & 0x0f : tag;
    if (type === 0) return END;
    if (type >= 100) { r.skip(r.uint()); return null; }
    let opts = version === 3 ? tag >> 4 : 0;
    const readOpts = () => { if (version === 5) opts = r.byte(); if (opts & 0x08) nudge(); };
    switch (type) {
      case 1: { // LINE
        readOpts();
        if (opts & 0x04) r.skip(2);
        if (opts & 0x02) optRuler();
        return { t: 'line', empty: Boolean(opts & 0x01), items: opts & 0x01 ? [] : list() };
      }
      case 2: { // CHAR
        readOpts();
        const tf = r.byte() - 128;
        let cp = null;
        if (version === 3) cp = r.word();
        else {
          if (!(opts & 0x20)) cp = r.word();
          // the font position follows the MTCode when present, and stands in for it when not
          const position = opts & 0x04 ? r.byte() : opts & 0x10 ? r.word() : null;
          cp = cp ?? position;
        }
        const emb = opts & (version === 3 ? 0x02 : 0x01) ? list().map((e) => e.embell).filter(Boolean) : [];
        return { t: 'char', cp: cp ?? 0, tf, emb };
      }
      case 3: { // TMPL
        readOpts();
        const sel = r.byte();
        let variation = r.byte();
        if (version === 5 && variation & 0x80) variation = (variation & 0x7f) | (r.byte() << 8);
        r.skip(1); // template-specific options (fence alignment, expanding integral)
        const sub = list();
        return { t: 'tmpl', version, sel, variation, slots: sub.filter((n) => n.t === 'line' || n.t === 'pile'), chars: sub.filter((n) => n.t === 'char') };
      }
      case 4: { // PILE
        readOpts();
        r.skip(2); // horizontal and vertical alignment
        if (opts & 0x02) optRuler();
        return { t: 'pile', items: list() };
      }
      case 5: { // MATRIX
        readOpts();
        r.skip(3); // alignments
        const rows = r.byte();
        const cols = r.byte();
        r.skip(Math.ceil((rows + 1) / 4) + Math.ceil((cols + 1) / 4)); // partition lines
        return { t: 'matrix', rows, cols, cells: list().filter((n) => n.t === 'line' || n.t === 'pile') };
      }
      case 6: { // EMBELL
        readOpts();
        const embell = r.byte();
        if (version === 3) r.skip(1); // Equation Editor 3 writes a second, unused byte
        return { t: 'embell', embell };
      }
      case 7: ruler(); return null;
      case 8: // v3 FONT: typeface, style, name; v5 FONT_STYLE_DEF: font index, style
        if (version === 3) { r.skip(2); r.str(); } else { r.uint(); r.skip(1); }
        return null;
      case 9: { // SIZE
        const select = r.byte();
        if (select === 101) r.skip(2); else if (select === 100) r.skip(3); else r.skip(1);
        return null;
      }
      case 10: case 11: case 12: case 13: case 14: return null; // typesize shorthands
      case 15: r.uint(); return null; // COLOR
      case 16: { // COLOR_DEF
        const o = r.byte();
        r.skip(o & 0x01 ? 8 : 6);
        if (o & 0x04) r.str();
        return null;
      }
      case 17: r.uint(); r.str(); return null; // FONT_DEF
      case 18: eqnPrefs(r); return null;
      case 19: r.str(); return null; // ENCODING_DEF
      default: throw new Error(`unknown MTEF record ${type}`);
    }
  };
  const list = () => {
    if (++depth > 60) throw new Error('MTEF nested too deeply');
    const out = [];
    for (let guard = 0; guard < 20000; guard++) {
      const node = record();
      if (node === END) break;
      if (node) out.push(node);
    }
    depth--;
    return out;
  };
  return { t: 'root', items: list() };
}
const END = Symbol('end');

function eqnPrefs(r) {
  r.byte(); // options
  const dimensions = () => {
    let count = r.byte();
    let half = null;
    const nibble = () => {
      if (half === null) { const b = r.byte(); half = b & 0x0f; return b >> 4; }
      const n = half; half = null; return n;
    };
    for (; count > 0; count--) {
      nibble(); // unit
      for (let guard = 0; guard < 64 && nibble() !== 0x0f; guard++);
    }
  };
  dimensions(); // sizes
  dimensions(); // spacing
  for (let n = r.byte(); n > 0; n--) if (r.byte() !== 0) r.skip(1); // styles
}

/* ---------- MTEF tree -> LaTeX ---------- */

const EMBELL = { 2: '\\dot', 3: '\\ddot', 4: '\\overset{\\cdot\\cdot\\cdot}', 8: '\\tilde', 9: '\\hat', 11: '\\vec', 12: '\\overleftarrow', 13: '\\overleftrightarrow', 14: '\\overrightharpoon', 15: '\\overleftharpoon', 16: '\\bar', 17: '\\bar', 19: '\\overset{\\frown}', 20: '\\overset{\\smile}', 24: '\\overset{\\cdot\\cdot\\cdot\\cdot}', 25: '\\underset{\\cdot}', 26: '\\underset{\\cdot\\cdot}', 29: '\\underline', 30: '\\utilde', 33: '\\underrightarrow', 34: '\\underleftarrow', 35: '\\underleftrightarrow' };
const PRIMES = { 5: "'", 6: "''", 18: "'''" };
const FENCE_CHARS = { angle: ['\\langle', '\\rangle'], paren: ['(', ')'], brace: ['\\{', '\\}'], brack: ['[', ']'], bar: ['|', '|'], dbar: ['\\|', '\\|'], floor: ['\\lfloor', '\\rfloor'], ceil: ['\\lceil', '\\rceil'], obrack: ['[\\![', ']\\!]'] };
const FENCE_CP = { 40: '(', 41: ')', 91: '[', 93: ']', 123: '\\{', 125: '\\}', 124: '|', 0x2016: '\\|', 0x2329: '\\langle', 0x232a: '\\rangle', 0x27e8: '\\langle', 0x27e9: '\\rangle' };
const CLOSING = new Set([')', ']', '\\}', '\\rangle']);

function charNode(c) {
  // MathType spacing characters (typeface 24) and private-use glyph pieces carry no meaning of their own
  if (c.tf === 24 || (c.cp >= 0xea00 && c.cp <= 0xefff)) return c.cp === 0xef08 || c.cp === 0xeb08 ? '\\quad ' : c.cp === 0xef05 || c.cp === 0xef04 || c.cp === 0xeb05 || c.cp === 0xeb04 ? '\\ ' : '';
  if (c.cp >= 0xf000 && c.cp <= 0xf8ff) return '';
  let tex = charToLatex(String.fromCodePoint(c.cp || 0x20), c.tf === 7 ? 'bold' : null);
  for (const e of c.emb) {
    if (PRIMES[e]) tex = `${tex}${PRIMES[e]}`;
    else if (e === 7) tex = `{}^{\\backprime}${tex}`;
    else if (e === 10) tex = `\\not{${tex}}`;
    else if (e === 21) tex = `\\xcancel{${tex}}`;
    else if (e === 22) tex = `\\bcancel{${tex}}`;
    else if (e === 23) tex = `\\cancel{${tex}}`;
    else if (EMBELL[e]) tex = wrapAccent(EMBELL[e], tex);
  }
  return tex;
}

/** A run of characters: MathType "Text" and "Function" styles become \text{} and \sin, \log, \operatorname{}. */
function runsToLatex(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const c = items[i];
    if (c.t !== 'char') { out.push(c); continue; }
    if (c.tf === 1 || c.tf === 2) {
      let j = i;
      let word = '';
      const same = (x) => x && x.t === 'char' && x.tf === c.tf && !x.emb.length && /[\p{L}\p{N}]/u.test(String.fromCodePoint(x.cp));
      while (same(items[j])) word += String.fromCodePoint(items[j++].cp);
      if (c.tf === 1 && !c.emb.length && c.cp !== 0x2212 && (c.cp < 128 || /\p{L}/u.test(String.fromCodePoint(c.cp)))) {
        // text style: keep the whole stretch (words and spaces) as upright text
        let text = '';
        j = i;
        while (items[j] && items[j].t === 'char' && (items[j].tf === 1 || (items[j].tf === 24 && text)) && !items[j].emb.length) {
          text += items[j].tf === 24 ? ' ' : String.fromCodePoint(items[j].cp);
          j++;
        }
        out.push({ t: 'tex', tex: textToLatex(text) });
        i = j - 1;
        continue;
      }
      if (word.length > 1 || (c.tf === 2 && word && functionName(word))) {
        out.push({ t: 'tex', tex: functionName(word) || `\\operatorname{${word}}` });
        i = j - 1;
        continue;
      }
    }
    out.push({ t: 'tex', tex: charNode(c), cp: c.cp });
  }
  return out;
}

function toLatex(node) {
  if (!node) return '';
  if (node.t === 'line') return lineToLatex(node.items);
  if (node.t === 'pile') {
    const rows = node.items.map((x) => trimTex(toLatex(x))).filter(Boolean);
    return rows.length > 1 ? `\\begin{gathered}${rows.join(' \\\\ ')}\\end{gathered}` : rows[0] || '';
  }
  if (node.t === 'matrix') {
    const rows = [];
    for (let i = 0; i < node.rows; i++) rows.push(node.cells.slice(i * node.cols, (i + 1) * node.cols).map(toLatex).join(' & '));
    return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
  }
  if (node.t === 'tmpl') return tmplToLatex(node);
  if (node.t === 'char') return charNode(node);
  if (node.t === 'tex') return node.tex;
  if (node.t === 'root') return lineToLatex(node.items);
  return '';
}

/** Items of one line; a script template belongs to what stands just before it (or just after, for prescripts). */
function lineToLatex(items) {
  const out = [];
  for (const node of runsToLatex(items)) {
    if (node.t === 'tmpl' && kindOf(node) === 'script') {
      const [sub, sup] = node.slots.map(toLatex);
      const scripts = `${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}`;
      if (!scripts) continue;
      const precedes = node.version === 3 ? node.sel === 44 : node.variation & 0x01;
      if (precedes) out.push(`{}${scripts}`);
      else out.push(`${out.length ? out.pop() : '{}'}${scripts}`);
      continue;
    }
    const tex = toLatex(node);
    if (tex) out.push(tex);
  }
  return out.reduce(joinTex, '');
}

function kindOf(n) {
  if (n.version === 3) return V3_FENCES[n.sel] || V3_KINDS[n.sel] || '';
  return V5_FENCES[n.sel] || V5_KINDS[n.sel] || '';
}

function tmplToLatex(n) {
  const kind = kindOf(n);
  const slot = (i) => toLatex(n.slots[i]);
  const ch = (i) => (n.chars[i] ? String.fromCodePoint(n.chars[i].cp) : '');
  const body = slot(0);
  if (FENCE_CHARS[kind] || kind === 'interval') {
    const def = FENCE_CHARS[kind] || ['(', ')'];
    let [left, right] = n.chars.map((c) => FENCE_CP[c.cp]);
    if (kind === 'interval') {
      left = left || def[0];
      right = right || def[1];
    } else {
      const only = n.chars.length === 1 ? FENCE_CP[n.chars[0].cp] : null;
      const hasLeft = n.version === 3 ? n.variation !== 2 : n.variation & 0x01 || (!n.variation && !only);
      const hasRight = n.version === 3 ? n.variation !== 1 : n.variation & 0x02 || (!n.variation && !only);
      left = hasLeft && !(only && CLOSING.has(only)) ? def[0] : '.';
      right = hasRight && !(only && !CLOSING.has(only) && only !== '|' && only !== '\\|') ? def[1] : '.';
    }
    if (kind === 'brace' && right === '.' && n.slots[0] && (n.slots[0].items || []).some((x) => x.t === 'pile' || x.t === 'matrix')) {
      return `\\begin{cases}${casesBody(n.slots[0])}\\end{cases}`;
    }
    if (kind === 'paren' && n.slots[0]?.items?.length === 1 && n.slots[0].items[0].t === 'matrix') return body.replace(/^\\begin\{matrix\}/, '\\begin{pmatrix}').replace(/\\end\{matrix\}$/, '\\end{pmatrix}');
    if (kind === 'brack' && n.slots[0]?.items?.length === 1 && n.slots[0].items[0].t === 'matrix') return body.replace(/^\\begin\{matrix\}/, '\\begin{bmatrix}').replace(/\\end\{matrix\}$/, '\\end{bmatrix}');
    if (kind === 'bar' && n.slots[0]?.items?.length === 1 && n.slots[0].items[0].t === 'matrix') return body.replace(/^\\begin\{matrix\}/, '\\begin{vmatrix}').replace(/\\end\{matrix\}$/, '\\end{vmatrix}');
    return `\\left${left} ${body} \\right${right}`;
  }
  switch (kind) {
    case 'root': {
      const index = slot(1);
      return index ? `\\sqrt[${index}]{${body}}` : `\\sqrt{${body}}`;
    }
    case 'frac': {
      const den = slot(1);
      const slash = n.version === 3 ? n.sel === 41 : n.variation & 0x02;
      return slash ? `{${body}}/{${den}}` : `\\frac{${body}}{${den}}`;
    }
    case 'obar': return `\\overline{${body}}`;
    case 'ubar': return `\\underline{${body}}`;
    case 'hat': return `\\widehat{${body}}`;
    case 'tilde': return `\\widetilde{${body}}`;
    case 'arc': return `\\overset{\\frown}{${body}}`;
    case 'jstatus': return body;
    case 'vec': {
      const left = n.version === 3 ? n.variation === 0 : n.variation & 0x01;
      const right = n.version === 3 ? n.variation === 1 : n.variation & 0x02;
      const under = n.version === 3 ? n.sel === 46 : n.variation & 0x04;
      const arrow = left && right ? 'leftrightarrow' : left ? 'leftarrow' : 'rightarrow';
      return under ? `\\under${arrow}{${body}}` : `\\over${arrow}{${body}}`;
    }
    case 'arrow': {
      const top = slot(0);
      const bottom = slot(1);
      const c = ch(0);
      const name = c === '←' || c === '⇐' ? 'xleftarrow' : c === '↔' || c === '⇔' ? 'xleftrightarrow' : 'xrightarrow';
      return `\\${name}${bottom ? `[${bottom}]` : ''}{${top}}`;
    }
    case 'bigop': {
      const lower = limitSlot(n.slots[1]);
      const upper = limitSlot(n.slots[2]);
      // the operator glyph; stretched integrals add private-use pieces that carry no meaning
      let op = n.chars.map((c) => String.fromCodePoint(c.cp)).filter((c) => c < '\ue000' || c > '\uf8ff').join('');
      if (!op && n.slots[3]) op = toLatex(n.slots[3]);
      const integrals = (op.match(/∫/g) || []).length;
      const OPS = { '∮': '\\oint', '∯': '\\oiint', '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '⋃': '\\bigcup', '∪': '\\bigcup', '⋂': '\\bigcap', '∩': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge', '⨁': '\\bigoplus', '⨂': '\\bigotimes' };
      const fallback = n.sel === 15 || (n.version === 3 && n.sel < 27) ? '\\int' : '\\sum';
      const tex = integrals ? ['\\int', '\\iint', '\\iiint'][Math.min(integrals, 3) - 1] : OPS[op] || (op.startsWith('\\') ? op : op ? '\\mathop{' + charToLatex([...op][0]) + '}' : fallback);
      const sumLimits = n.version === 3 ? [24, 25, 26, 29, 31, 33, 35, 37, 43].includes(n.sel) : n.variation & 0x40;
      const integral = /int$/.test(tex);
      const limits = !(lower || upper) ? '' : integral ? (sumLimits ? '\\limits' : '') : sumLimits ? '' : '\\nolimits';
      const head = `${tex}${limits}${lower ? `_{${lower}}` : ''}${upper ? `^{${upper}}` : ''}`;
      return joinTex(head, body);
    }
    case 'lim': {
      const lower = limitSlot(n.slots[1]);
      const upper = limitSlot(n.slots[2]);
      const base = /^\\(?:lim|max|min|sup|inf|limsup|liminf)\b/.test(body) ? body : lower || upper ? `\\mathop{${body}}` : body;
      return `${base}${lower ? `\\limits_{${lower}}` : ''}${upper ? `\\limits^{${upper}}` : ''}`.replace(/^(\\(?:lim|max|min|sup|inf|limsup|liminf))\\limits/, '$1');
    }
    case 'hbrace':
    case 'hbrack': {
      const small = slot(1);
      const top = n.version === 3 ? n.sel === 27 : n.variation & 0x01;
      return top ? `\\overbrace{${body}}${small ? `^{${small}}` : ''}` : `\\underbrace{${body}}${small ? `_{${small}}` : ''}`;
    }
    case 'ldiv': return `${slot(1) ? `\\overset{${slot(1)}}{` : '{'}\\overline{\\left)${body}\\right.}}`;
    case 'dirac': {
      const bra = n.slots[0] && !n.slots[0].empty ? body : '';
      const ket = slot(1);
      if (bra && ket) return `\\left\\langle ${bra} \\middle| ${ket} \\right\\rangle`;
      return bra ? `\\left\\langle ${bra} \\right|` : `\\left| ${ket} \\right\\rangle`;
    }
    case 'strike': return `\\cancel{${body}}`;
    case 'box': return `\\boxed{${body}}`;
    default: return n.slots.map(toLatex).join('');
  }
}

const trimTex = (t) => String(t).replace(/^(?:\\ |\\quad |\s)+|(?:\\ |\\quad |\s)+$/g, '');

/** A limit of a sum or lim; several lines stack with \\substack. */
function limitSlot(slot) {
  if (slot?.t === 'pile' && slot.items.length > 1) return `\\substack{${slot.items.map((x) => trimTex(toLatex(x))).filter(Boolean).join(' \\\\ ')}}`;
  return trimTex(toLatex(slot));
}

function casesBody(line) {
  const inner = (line.items || []).find((x) => x.t === 'pile' || x.t === 'matrix');
  if (inner.t === 'pile') return inner.items.map(toLatex).join(' \\\\ ');
  const rows = [];
  for (let i = 0; i < inner.rows; i++) rows.push(inner.cells.slice(i * inner.cols, (i + 1) * inner.cols).map(toLatex).join(' & '));
  return rows.join(' \\\\ ');
}

/**
 * @param {Uint8Array} mtef MTEF data (the "Equation Native" stream without its 28-byte header)
 * @returns {string|null} LaTeX without $ delimiters
 */
export function mtefToLatex(mtef) {
  try {
    const tree = parseMtef(mtef);
    if (!tree) return null;
    const tex = trimTex(toLatex(tree).replace(/\\ (\\ )+/g, '\\ '));
    return tex || null;
  } catch {
    return null;
  }
}

/** An embedded equation object (oleObjectN.bin) -> LaTeX, or null when it is something else. */
export function oleEquationToLatex(bytes) {
  try {
    const stream = readOleStream(bytes, 'Equation Native');
    if (!stream || stream.length < 30) return null;
    const header = stream[0] | (stream[1] << 8); // EQNOLEFILEHDR.cbHdr, normally 28
    return mtefToLatex(stream.subarray(header >= 2 && header < stream.length ? header : 28));
  } catch {
    return null;
  }
}
