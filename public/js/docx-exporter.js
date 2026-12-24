/**
 * PPP Translate — Publication-Grade OOXML (.docx) Export Engine
 *
 * Generates 100% standards-compliant ISO/IEC 29500 Microsoft Word (.docx)
 * packages directly in the browser with ZERO external CDN dependencies:
 *   - Real ZIP archive (CRC-32 + Deflate-Raw / Store fallback)
 *   - Strictly unified cross-OS Unicode font (Times New Roman / Arial) across
 *     w:ascii, w:hAnsi, w:cs, w:eastAsia + vi-VN language tags (zero Vietnamese
 *     diacritic font fallback glitches in Word Windows/macOS/iOS/Android/Google Docs)
 *   - Native DrawingML (<w:drawing>) embedded high-DPI PNG/JPEG images for
 *     journal masthead logo & all paper figures (exact aspect ratio preserved!)
 *   - Publication tables (<w:tblHeader>, <w:cantSplit>, centered numeric cols)
 *   - Real Word superscripts/subscripts for authors, affiliations & inline LaTeX math
 *   - Native Word Outline levels (Navigation Pane / TOC) & dynamic Page X / Y footer
 *   - Both Single-Language A4 Portrait (.docx) and Bilingual 2-Column A4 Landscape (.docx)
 */

import { texToOmmlPara } from './math-omml.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// A4 Portrait (210mm x 297mm) in twips (1 mm = 56.6929 twips; 1 cm = 360000 EMU)
const A4_PORTRAIT = {
  w: 11906,
  h: 16838,
  marginTop: 1134,    // 20 mm
  marginBottom: 1134, // 20 mm
  marginLeft: 1247,   // 22 mm
  marginRight: 1247,  // 22 mm
  printableTwips: 11906 - 1247 * 2, // 9412 twips (~16.6 cm)
  printableEmu: 5976000             // 16.6 cm in EMU
};

// Tight academic A4 Portrait for page-locked multi-column PDF exports (14mm top/bottom, 15mm left/right)
const A4_PORTRAIT_PAGED = {
  w: 11906,
  h: 16838,
  marginTop: 794,     // 14 mm
  marginBottom: 794,  // 14 mm
  marginLeft: 850,    // 15 mm
  marginRight: 850,   // 15 mm
  printableTwips: 11906 - 850 * 2, // 10206 twips (~18.0 cm)
  printableEmu: 6480000,           // 18.0 cm in EMU
  printableHeightTwips: 16838 - 794 * 2 - 420 // leave ~7mm breathing room for header/footer
};

// A4 Landscape (297mm x 210mm) for spacious 2-column bilingual reading
const A4_LANDSCAPE = {
  w: 16838,
  h: 11906,
  marginTop: 964,     // 17 mm
  marginBottom: 964,  // 17 mm
  marginLeft: 1020,   // 18 mm
  marginRight: 1020,  // 18 mm
  printableTwips: 16838 - 1020 * 2, // 14798 twips (~26.1 cm)
  printableEmu: 9396000             // 26.1 cm in EMU
};

/* ==========================================================================
   XML & BINARY UTILITIES
   ========================================================================== */

/** Strip illegal XML 1.0 control characters & escape XML entities */
function escapeXml(str) {
  return String(str ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function utf8Bytes(str) {
  return new TextEncoder().encode(str);
}

function base64ToUint8Array(b64) {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Normalize any image data URL (including webp/svg) into PNG/JPEG bytes + exact pixel dims */
async function decodeImageDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null;

  let workingUrl = dataUrl;
  const mimeMatch = workingUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (!mimeMatch) return null;

  let mime = mimeMatch[1].toLowerCase();
  let b64 = mimeMatch[2];

  // Convert non-PNG/JPEG formats (e.g., webp) to PNG so every Word version renders cleanly
  if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/jpg') {
    if (typeof document !== 'undefined') {
      try {
        workingUrl = await rasterizeToPngDataUrl(workingUrl);
        const reMatch = workingUrl.match(/^data:(image\/png);base64,([\s\S]+)$/);
        if (reMatch) {
          mime = 'image/png';
          b64 = reMatch[2];
        }
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  let bytes;
  try {
    bytes = base64ToUint8Array(b64);
  } catch {
    return null;
  }
  if (!bytes || bytes.length < 24) return null;

  const ext = mime === 'image/png' ? 'png' : 'jpeg';
  const dims = readImagePixelDimensions(bytes, ext);
  return {
    bytes,
    ext,
    contentType: ext === 'png' ? 'image/png' : 'image/jpeg',
    widthPx: dims.width,
    heightPx: dims.height
  };
}

function rasterizeToPngDataUrl(srcUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width || 400;
      canvas.height = img.naturalHeight || img.height || 300;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      const url = canvas.toDataURL('image/png');
      canvas.width = canvas.height = 0;
      resolve(url);
    };
    img.onerror = reject;
    img.src = srcUrl;
  });
}

/** Read exact pixel width & height directly from PNG IHDR or JPEG SOF markers */
function readImagePixelDimensions(bytes, ext) {
  if (ext === 'png' && bytes.length >= 24) {
    // PNG signature: 89 50 4E 47 0D 0A 1A 0A; IHDR width @ 16..19, height @ 20..23
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      const width =
        ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
      const height =
        ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
      if (width > 0 && height > 0) return { width, height };
    }
  } else if (ext === 'jpeg' && bytes.length >= 16) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1];
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        if (width > 0 && height > 0) return { width, height };
      }
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
      } else {
        const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
  }
  return { width: 800, height: 500 };
}

/** Calculate aspect-ratio-locked EMU dimensions for Word DrawingML */
function computeImageEmu(widthPx, heightPx, maxWidthEmu, maxHeightEmu, dpiAssumed = 150) {
  const safeW = Math.max(16, widthPx || 600);
  const safeH = Math.max(16, heightPx || 400);
  let cx = Math.round((safeW * 914400) / dpiAssumed);
  let cy = Math.round((safeH * 914400) / dpiAssumed);

  // Upscale tiny low-res figures slightly if needed, never exceed max box
  const scaleDown = Math.min(1, maxWidthEmu / cx, maxHeightEmu / cy);
  cx = Math.round(cx * scaleDown);
  cy = Math.round(cy * scaleDown);

  return {
    cx: Math.max(180000, cx), // >= 0.5 cm
    cy: Math.max(120000, cy)  // >= 0.33 cm
  };
}

/* ==========================================================================
   MINIMAL ZERO-DEPENDENCY ZIP ARCHIVE WRITER (CRC-32 + Deflate-Raw / Store)
   ========================================================================== */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function tryDeflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined' || bytes.length < 128) return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const chunks = [];
    const reader = cs.readable.getReader();
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const ch of chunks) {
      out.set(ch, offset);
      offset += ch.length;
    }
    return out.length < bytes.length ? out : null;
  } catch {
    return null;
  }
}

function getDosDateTime(date = new Date()) {
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, date.getFullYear()) - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

async function buildZipArchive(entries) {
  const { dosTime, dosDate } = getDosDateTime();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = utf8Bytes(entry.name);
    const rawData = entry.data instanceof Uint8Array ? entry.data : utf8Bytes(String(entry.data));
    const checksum = crc32(rawData);

    // Compress XML/rels with deflate-raw; store already-compressed PNG/JPEG verbatim
    let method = 0;
    let payload = rawData;
    if (entry.compress !== false) {
      const deflated = await tryDeflateRaw(rawData);
      if (deflated) {
        method = 8;
        payload = deflated;
      }
    }

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true); // signature
    lv.setUint16(4, 20, true);         // version needed (2.0)
    lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
    lv.setUint16(8, method, true);     // compression method (0 = store, 8 = deflate)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, rawData.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);         // extra length
    lfh.set(nameBytes, 30);

    localParts.push(lfh, payload);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true); // signature
    cv.setUint16(4, 20, true);         // version made by
    cv.setUint16(6, 20, true);         // version needed
    cv.setUint16(8, 0x0800, true);     // UTF-8 flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, rawData.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);         // extra len
    cv.setUint16(32, 0, true);         // comment len
    cv.setUint16(34, 0, true);         // disk start
    cv.setUint16(36, 0, true);         // internal attrs
    cv.setUint32(38, 0, true);         // external attrs
    cv.setUint32(42, offset, true);    // local header offset
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.length + payload.length;
  }

  let centralSize = 0;
  for (const c of centralParts) centralSize += c.length;

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const result = new Uint8Array(totalSize);
  let pos = 0;
  for (const p of localParts) {
    result.set(p, pos);
    pos += p.length;
  }
  for (const c of centralParts) {
    result.set(c, pos);
    pos += c.length;
  }
  result.set(eocd, pos);
  return result;
}

/* ==========================================================================
   OOXML RUNS, ACADEMIC INLINE MATH & RICH TEXT FORMATTER
   ========================================================================== */

/* ---- Language / script awareness: Word needs the right language tag (spell-check), a font for East Asian and complex scripts, and RTL flags for Arabic ---- */
const LANG_TAGS = { vi: 'vi-VN', en: 'en-US', zh: 'zh-CN', 'zh-TW': 'zh-TW', ja: 'ja-JP', ko: 'ko-KR', fr: 'fr-FR', de: 'de-DE', es: 'es-ES', it: 'it-IT', pt: 'pt-BR', ru: 'ru-RU', ar: 'ar-SA', hi: 'hi-IN', th: 'th-TH', id: 'id-ID', pl: 'pl-PL', nl: 'nl-NL', tr: 'tr-TR' };
let docLangTag = 'vi-VN'; // w:lang for Latin / Cyrillic text of the document being built
const RE_ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const RE_ARABIC_LETTER = /[\u0620-\u064A\u066E-\u06D3\u06FA-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const RE_DEVA = /[\u0900-\u097F]/;
const RE_THAI = /[\u0E00-\u0E7F]/;
const RE_KANA = /[\u3040-\u30FF]/;
const RE_HANGUL = /[\uAC00-\uD7AF\u1100-\u11FF]/;
const RE_HAN = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const isSerifFont = (n) => /times|serif|georgia|cambria|garamond|palatino|book/i.test(String(n || ''));
/** Script facts about a run's text: which fonts / language tags / RTL flag its characters need. */
function scriptProps(text, fn) {
  const serif = isSerifFont(fn);
  const latin = /^(zh|ja|ko|ar|hi|th)/.test(docLangTag) ? 'en-US' : docLangTag; // Latin words inside Chinese/Arabic/... text are English
  const out = { ea: fn, cs: fn, lang: latin, eaLang: 'zh-CN', bidiLang: 'ar-SA', rtl: false };
  if (!text) return out;
  if (RE_ARABIC.test(text)) { out.rtl = RE_ARABIC_LETTER.test(text); out.bidiLang = 'ar-SA'; }
  if (RE_DEVA.test(text)) { out.cs = serif ? 'Mangal' : 'Nirmala UI'; out.bidiLang = 'hi-IN'; }
  if (RE_THAI.test(text)) { out.cs = serif ? 'Angsana New' : 'Tahoma'; out.bidiLang = 'th-TH'; }
  if (RE_KANA.test(text)) { out.ea = serif ? 'MS Mincho' : 'Yu Gothic'; out.eaLang = 'ja-JP'; }
  else if (RE_HANGUL.test(text)) { out.ea = serif ? 'Batang' : 'Malgun Gothic'; out.eaLang = 'ko-KR'; }
  else if (RE_HAN.test(text)) {
    const tw = docLangTag === 'zh-TW';
    out.ea = tw ? (serif ? 'PMingLiU' : 'Microsoft JhengHei') : serif ? 'SimSun' : 'Microsoft YaHei';
    out.eaLang = tw ? 'zh-TW' : docLangTag === 'ja-JP' ? 'ja-JP' : docLangTag === 'ko-KR' ? 'ko-KR' : 'zh-CN';
  }
  return out;
}

function buildRunProps(fontName, opts = {}) {
  const parts = [];
  const fn = escapeXml(opts.font || fontName);
  const sp = scriptProps(opts.__text || '', fn);
  parts.push(`<w:rFonts w:ascii="${fn}" w:hAnsi="${fn}" w:cs="${escapeXml(sp.cs)}" w:eastAsia="${escapeXml(sp.ea)}"/>`);
  if (opts.bold) parts.push('<w:b/><w:bCs/>');
  if (opts.italic) parts.push('<w:i/><w:iCs/>');
  if (opts.color) parts.push(`<w:color w:val="${opts.color.replace(/^#/, '')}"/>`);
  if (opts.sizePt) {
    const halfPts = Math.round(opts.sizePt * 2);
    parts.push(`<w:sz w:val="${halfPts}"/><w:szCs w:val="${halfPts}"/>`);
  }
  if (opts.underline) parts.push('<w:u w:val="single"/>');
  if (opts.vertAlign === 'superscript' || opts.vertAlign === 'subscript') {
    parts.push(`<w:vertAlign w:val="${opts.vertAlign}"/>`);
  }
  if (sp.rtl) parts.push('<w:rtl/>');
  parts.push(`<w:lang w:val="${sp.lang}" w:eastAsia="${sp.eaLang}" w:bidi="${sp.bidiLang}"/>`);
  return `<w:rPr>${parts.join('')}</w:rPr>`;
}

function makeTabRun(fontName, opts = {}) {
  return `<w:r>${buildRunProps(fontName, opts)}<w:tab/></w:r>`;
}

// Characters Times New Roman & co. do not carry (math alphanumerics 𝑁 𝔼 ℝ, operators ∑ ∫ ⊂ ⟨ ⟩ …): pin them to Cambria Math so Word never shows boxes
const MATH_GLYPH_RE = /[\u{1D400}-\u{1D7FF}\u2100-\u214F\u2190-\u21FF\u2200-\u22FF\u2300-\u23FF\u27C0-\u27EF\u27F0-\u27FF\u2900-\u2AFF\u0300-\u036F\u20D0-\u20FF]/u;
function makeTextRun(text, fontName, opts = {}) {
  const str = String(text ?? '');
  if (!str) return '';
  if (!opts.__mathSplit && MATH_GLYPH_RE.test(str)) {
    const pieces = [];
    let cur = '';
    let curMath = null;
    for (const ch of str) {
      const isMath = MATH_GLYPH_RE.test(ch) || (curMath && /[\u0300-\u036F\u20D0-\u20FF\uFE00-\uFE0F]/.test(ch));
      if (curMath === null || isMath === curMath) { cur += ch; curMath = isMath; }
      else { pieces.push([cur, curMath]); cur = ch; curMath = isMath; }
    }
    if (cur) pieces.push([cur, curMath]);
    return pieces
      .map(([t, m]) => makeTextRun(t, fontName, { ...opts, __mathSplit: true, font: m ? 'Cambria Math' : opts.font }))
      .join('');
  }
  const rPr = buildRunProps(fontName, { ...opts, __text: str });
  // Preserve explicit newlines inside a single block as soft line breaks <w:br/>
  const lines = str.split('\n');
  if (lines.length === 1) {
    return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(lines[0])}</w:t></w:r>`;
  }
  return lines
    .map((line, idx) => {
      const br = idx > 0 ? '<w:br/>' : '';
      return `<w:r>${rPr}${br}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r>`;
    })
    .join('');
}

/* ---- LaTeX -> Unicode (used for Word export). Unknown commands are NEVER leaked half-converted: caller falls back to the verbatim $…$ source ---- */
const TEX_SYMBOLS = {
  // greek
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ',
  sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  // big operators & calculus
  sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮', bigcup: '⋃', bigcap: '⋂', bigoplus: '⨁', bigotimes: '⨂', bigvee: '⋁', bigwedge: '⋀',
  partial: '∂', nabla: '∇', infty: '∞', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ', wp: '℘', emptyset: '∅', varnothing: '∅',
  prime: '′', backslash: '\\', angle: '∠', degree: '°', surd: '√', top: '⊤', bot: '⊥', perp: '⊥', parallel: '∥', mid: '|', vert: '|', Vert: '‖',
  // operators
  cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘', bullet: '•', oplus: '⊕', ominus: '⊖', otimes: '⊗', odot: '⊙',
  cup: '∪', cap: '∩', setminus: '∖', wedge: '∧', land: '∧', vee: '∨', lor: '∨', neg: '¬', lnot: '¬', sqcup: '⊔', sqcap: '⊓',
  // relations
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝', doteq: '≐',
  ll: '≪', gg: '≫', prec: '≺', succ: '≻', preceq: '⪯', succeq: '⪰', asymp: '≍', models: '⊨', vdash: '⊢', dashv: '⊣',
  in: '∈', ni: '∋', notin: '∉', subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇', nsubseteq: '⊈', sqsubseteq: '⊑', sqsupseteq: '⊒',
  forall: '∀', exists: '∃', nexists: '∄', therefore: '∴', because: '∵',
  // arrows
  to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔',
  implies: '⟹', impliedby: '⟸', iff: '⟺', mapsto: '↦', longmapsto: '⟼', uparrow: '↑', downarrow: '↓', updownarrow: '↕', Uparrow: '⇑', Downarrow: '⇓',
  longrightarrow: '⟶', longleftarrow: '⟵', Longrightarrow: '⟹', Longleftarrow: '⟸', hookrightarrow: '↪', nearrow: '↗', searrow: '↘', rightsquigarrow: '⇝',
  // delimiters & dots
  langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋', lbrace: '{', rbrace: '}', lbrack: '[', rbrack: ']',
  ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', dotsc: '…', dotsb: '⋯',
  // misc
  checkmark: '✓', dag: '†', ddag: '‡', S: '§', P: '¶', copyright: '©', pounds: '£', textdegree: '°', textbackslash: '\\',
  // spacing / sizing (dropped)
  quad: '  ', qquad: '    ', enspace: ' ', thinspace: ' ', medspace: ' ', thickspace: ' ', displaystyle: '', textstyle: '', scriptstyle: '', limits: '', nolimits: '',
  left: '', right: '', big: '', Big: '', bigg: '', Bigg: '', bigl: '', bigr: '', Bigl: '', Bigr: '', middle: '', hfill: ' ', noindent: '', centering: '', rm: '', bf: '', it: '', cal: '',
  // function names (upright text)
  sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc', arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan', sinh: 'sinh', cosh: 'cosh', tanh: 'tanh',
  log: 'log', ln: 'ln', lg: 'lg', exp: 'exp', lim: 'lim', limsup: 'lim sup', liminf: 'lim inf', max: 'max', min: 'min', sup: 'sup', inf: 'inf', det: 'det', dim: 'dim',
  ker: 'ker', deg: 'deg', gcd: 'gcd', Pr: 'Pr', arg: 'arg', hom: 'hom', mod: 'mod', bmod: 'mod', pmod: 'mod', trace: 'tr', tr: 'tr', rank: 'rank', var: 'Var', cov: 'Cov', E: 'E'
};
const TEX_ACCENTS = {
  hat: '\u0302', widehat: '\u0302', check: '\u030C', tilde: '\u0303', widetilde: '\u0303', acute: '\u0301', grave: '\u0300', dot: '\u0307', ddot: '\u0308',
  breve: '\u0306', bar: '\u0304', vec: '\u20D7', overline: '\u0305', underline: '\u0332', mathring: '\u030A', overrightarrow: '\u20D7'
};
const TEX_PLAIN_WRAP = /^(?:text|mathrm|mathbf|mathit|mathsf|mathtt|mathnormal|boldsymbol|bm|operatorname|textbf|textit|textrm|textsf|texttt|mbox|hbox|emph|mathop|mathrel|mathbin|textnormal|upright|pmb|cancel|phantom|hphantom|vphantom)$/;
const SUP_MAP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ' };
const BB_EXC = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };
const CAL_EXC = { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' };
const FRAK_EXC = { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' };

function texAlphabet(s, kind) {
  const base = { bb: [0x1d538, 0x1d552, 0x1d7d8, BB_EXC], cal: [0x1d49c, 0x1d4b6, null, CAL_EXC], frak: [0x1d504, 0x1d51e, null, FRAK_EXC] }[kind];
  let out = '';
  for (const ch of s) {
    if (base[3][ch]) out += base[3][ch];
    else if (/[A-Z]/.test(ch)) out += String.fromCodePoint(base[0] + ch.charCodeAt(0) - 65);
    else if (/[a-z]/.test(ch)) out += String.fromCodePoint(base[1] + ch.charCodeAt(0) - 97);
    else if (/[0-9]/.test(ch) && base[2]) out += String.fromCodePoint(base[2] + ch.charCodeAt(0) - 48);
    else out += ch;
  }
  return out;
}

/** Read a balanced {...} group (or a single token) starting at i (after optional spaces). Returns [content, nextIndex] or null. */
function texReadArg(s, i) {
  while (s[i] === ' ') i++;
  if (i >= s.length) return null;
  if (s[i] === '{') {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return [s.slice(i + 1, j), j + 1];
    }
    return null;
  }
  if (s[i] === '\\') {
    const m = /^\\(?:[A-Za-z]+|.)/.exec(s.slice(i));
    return m ? [m[0], i + m[0].length] : null;
  }
  return [s[i], i + 1];
}

function texConvert(src, depth = 0) {
  if (depth > 12) return src;
  let out = '';
  let i = 0;
  const s = src;
  while (i < s.length) {
    const ch = s[i];
    if (ch !== '\\') {
      out += ch === '~' ? '\u00A0' : ch;
      i++;
      continue;
    }
    const m = /^\\([A-Za-z]+)\*?/.exec(s.slice(i));
    if (!m) {
      // escaped single char: \% \& \$ \_ \# \{ \} \, \; \: \! \| \\ \space
      const c = s[i + 1] ?? '';
      i += 2;
      if (c === ',' || c === ';' || c === ':' || c === ' ') out += ' ';
      else if (c === '!' ) out += '';
      else if (c === '|') out += '‖';
      else if (c === '\\') out += ' ';
      else if (c === '_') out += '\uE000';
      else if (c === '^') out += '\uE001';
      else out += c;
      continue;
    }
    const name = m[1];
    const after = i + m[0].length;
    if (TEX_ACCENTS[name]) {
      const arg = texReadArg(s, after);
      if (!arg) { out += '\uFFFF'; i = after; continue; }
      const inner = texConvert(arg[0], depth + 1);
      const mark = TEX_ACCENTS[name];
      out += [...inner].map((c) => (/\s/.test(c) ? c : c + mark)).join('');
      i = arg[1];
    } else if (TEX_PLAIN_WRAP.test(name)) {
      const arg = texReadArg(s, after);
      if (!arg) { i = after; continue; }
      out += texConvert(arg[0], depth + 1);
      i = arg[1];
    } else if (name === 'mathbb' || name === 'mathcal' || name === 'mathscr' || name === 'mathfrak' || name === 'bbb') {
      const arg = texReadArg(s, after);
      if (!arg) { out += '\uFFFF'; i = after; continue; }
      const kind = name === 'mathbb' || name === 'bbb' ? 'bb' : name === 'mathfrak' ? 'frak' : 'cal';
      out += texAlphabet(texConvert(arg[0], depth + 1), kind);
      i = arg[1];
    } else if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
      const a = texReadArg(s, after);
      const b = a && texReadArg(s, a[1]);
      if (!a || !b) { out += '\uFFFF'; i = after; continue; }
      const n = texConvert(a[0], depth + 1);
      const d = texConvert(b[0], depth + 1);
      const simple = (x) => /^[\w.,·]+$/u.test(x);
      out += `${simple(n) ? n : `(${n})`}/${simple(d) ? d : `(${d})`}`;
      i = b[1];
    } else if (name === 'binom' || name === 'dbinom' || name === 'tbinom') {
      const a = texReadArg(s, after);
      const b = a && texReadArg(s, a[1]);
      if (!a || !b) { out += '\uFFFF'; i = after; continue; }
      out += `C(${texConvert(a[0], depth + 1)}, ${texConvert(b[0], depth + 1)})`;
      i = b[1];
    } else if (name === 'sqrt') {
      let k = after;
      let idx = null;
      if (s[k] === '[') {
        const e = s.indexOf(']', k);
        if (e > 0) { idx = texConvert(s.slice(k + 1, e), depth + 1); k = e + 1; }
      }
      const arg = texReadArg(s, k);
      if (!arg) { out += '\uFFFF'; i = after; continue; }
      const inner = texConvert(arg[0], depth + 1);
      const root = idx === '3' ? '∛' : idx === '4' ? '∜' : idx ? `${[...idx].map((c) => SUP_MAP[c] || c).join('')}√` : '√';
      out += /^[\w.]$/u.test(inner) ? `${root}${inner}` : `${root}(${inner})`;
      i = arg[1];
    } else if (name === 'overset' || name === 'underset' || name === 'stackrel') {
      const a = texReadArg(s, after);
      const b = a && texReadArg(s, a[1]);
      if (!a || !b) { out += '\uFFFF'; i = after; continue; }
      out += texConvert(b[0], depth + 1);
      i = b[1];
    } else if (name === 'begin' || name === 'end') {
      const arg = texReadArg(s, after);
      i = arg ? arg[1] : after;
    } else if (name === 'color' || name === 'textcolor') {
      const c = texReadArg(s, after);
      i = c ? c[1] : after;
      if (name === 'textcolor') {
        const t = texReadArg(s, i);
        if (t) { out += texConvert(t[0], depth + 1); i = t[1]; }
      }
    } else if (Object.prototype.hasOwnProperty.call(TEX_SYMBOLS, name)) {
      out += TEX_SYMBOLS[name];
      i = after;
      // a command swallows a single following space, like TeX does
      if (s[i] === ' ' && /^[A-Za-z]+$/.test(name)) {
        const nx = s[i + 1];
        if (nx !== undefined && !/[A-Za-z0-9(\[{\\]/.test(nx)) i++;
      }
    } else {
      out += '\uFFFF'; // unknown command marker
      i = after;
    }
  }
  return out;
}

/** Returns { text, ok }. ok=false when some LaTeX could not be converted faithfully. */
function latexCommandToUnicodeEx(tex) {
  let s = String(tex || '').trim();
  s = s.replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '').trim();
  // European/Vietnamese LaTeX decimal commas like 88{,}2 -> 88,2
  s = s.replace(/\{,\}/g, ',').replace(/\{\.\}/g, '.');
  const text = texConvert(s);
  const ok = !/\uFFFF/.test(text);
  return { text: text.replace(/\uFFFF/g, ''), ok };
}

function latexCommandToUnicode(tex) {
  return latexCommandToUnicodeEx(tex).text;
}

/** Convert an inline LaTeX formula into properly styled Word runs (italics + real sup/sub) */
function makeMathRuns(tex, fontName, baseOpts = {}, delim = '$') {
  const conv = latexCommandToUnicodeEx(tex);
  // Could not convert every command: keep the author's exact LaTeX instead of a half-converted formula
  if (!conv.ok) return makeTextRun(`${delim}${String(tex)}${delim}`, fontName, baseOpts);
  const normalized = conv.text;
  const runs = [];
  // Split into superscripts ^{...}/^x, subscripts _{...}/_x, and normal math text
  const tokenRe = /(\^\{[^{}]+\}|\^[A-Za-z0-9]|_\{[^{}]+\}|_[A-Za-z0-9])/g;
  let last = 0;
  let m;

  const pushMathChunk = (chunk, extraOpts = {}) => {
    // Italicize single Latin variable names (e.g., n, p, t, F, x), keep numbers/operators upright
    const parts = chunk.replace(/\uE000/g, '_').replace(/\uE001/g, '^').split(/([A-Za-z]+)/);
    for (const part of parts) {
      if (!part) continue;
      const isVar = /^[A-Za-z]{1,2}$/.test(part);
      runs.push(
        makeTextRun(part, fontName, {
          ...baseOpts,
          ...extraOpts,
          italic: isVar ? true : Boolean(baseOpts.italic)
        })
      );
    }
  };

  while ((m = tokenRe.exec(normalized)) !== null) {
    if (m.index > last) pushMathChunk(normalized.slice(last, m.index));
    const tok = m[0];
    const isSup = tok.startsWith('^');
    const inner = tok.slice(1).replace(/^\{|\}$/g, '');
    pushMathChunk(inner, { vertAlign: isSup ? 'superscript' : 'subscript' });
    last = tokenRe.lastIndex;
  }
  if (last < normalized.length) pushMathChunk(normalized.slice(last));
  return runs.join('');
}

// Structure that text runs flatten into something else (a\frac{2}{b} would read "a2/b", a matrix would show its "&")
const NEEDS_EQUATION_RE = /\\(?:[dt]?frac|sqrt|begin|binom|sum|prod|o?int|lim|overline|underline|widehat|widetilde|hat|bar|vec|tilde)(?![A-Za-z])/;

/** A formula inside a line: text runs, or a real Word equation when runs would change what it says */
function makeInlineFormula(tex, fontName, baseOpts, delim) {
  const omml = NEEDS_EQUATION_RE.test(tex) ? texToOmmlPara(tex, { sizePt: baseOpts.sizePt, display: false }) : null;
  return omml || makeMathRuns(tex, fontName, baseOpts, delim);
}

/** A formula block holding one `$$…$$` (what the Word reader writes) as a Word equation, its printed number kept */
function makeFormulaBlock(value, fontName, baseOpts) {
  const whole = /^\s*\$\$([^$]+)\$\$\s*$/.exec(String(value));
  if (whole) {
    const num = /\\qquad\s*(\([^()\\]{1,12}\))\s*$/.exec(whole[1]);
    const omml = texToOmmlPara(num ? whole[1].slice(0, num.index) : whole[1], { tag: num ? num[1] : '', sizePt: baseOpts.sizePt });
    if (omml) return omml;
  }
  return makeMathRuns(value, fontName, baseOpts);
}

/**
 * Parse academic text with:
 *   - Inline LaTeX math ($...$) -> crisp Word math runs (zero raw $ signs)
 *   - Markdown **bold** and *italic* -> real Word runs
 *   - Citations [1], [2, 3] -> subtle academic navy accent
 */
function buildRichAcademicRuns(rawText, fontName, baseOpts = {}, highlightCitations = true) {
  const text = String(rawText ?? '');
  if (!text) return '';

  const tokenRe = /(\$\$[^$]+?\$\$|\$(?=\S)[^$\n]*?\S\$(?!\d)|\*\*\*(?=\S)[^*\n]*?\S\*\*\*|\*\*(?=\S)[^*\n]*?\S\*\*|(?<![*\w])\*(?=[^\s*])[^*\n]*?[^\s*]\*(?![*\w])|[\u2070\u00B9\u00B2\u00B3\u2074-\u207E\u207F\u2071]+|[\u2080-\u208E\u2090-\u209C\u1D62-\u1D65]+|(?<=\uD835[\uDC00-\uDFFF]|[\u210E\u2032])[_^](?:\uD835[\uDC00-\uDFFF]|\u210E){2,}|\[\d+(?:[\s,–-]+\d+)*\])/g;
  const UNI_SUP = { '\u2070': '0', '\u00B9': '1', '\u00B2': '2', '\u00B3': '3', '\u2074': '4', '\u2075': '5', '\u2076': '6', '\u2077': '7', '\u2078': '8', '\u2079': '9', '\u207A': '+', '\u207B': '−', '\u207C': '=', '\u207D': '(', '\u207E': ')', '\u207F': 'n', '\u2071': 'i' };
  const UNI_SUB = { '\u2080': '0', '\u2081': '1', '\u2082': '2', '\u2083': '3', '\u2084': '4', '\u2085': '5', '\u2086': '6', '\u2087': '7', '\u2088': '8', '\u2089': '9', '\u208A': '+', '\u208B': '−', '\u208C': '=', '\u208D': '(', '\u208E': ')', '\u2090': 'a', '\u2091': 'e', '\u2092': 'o', '\u2093': 'x', '\u2095': 'h', '\u2096': 'k', '\u2097': 'l', '\u2098': 'm', '\u2099': 'n', '\u209A': 'p', '\u209B': 's', '\u209C': 't', '\u1D62': 'i', '\u1D63': 'r', '\u1D64': 'u', '\u1D65': 'v' };
  const out = [];
  let last = 0;
  let m;
  // D_{R}, T_{c}: a script the PDF reader could not write as a Unicode character
  const styled = (s, opts) =>
    s.split(/([_^]\{[^{}\s]{1,4}\})/)
      .map((part, i) => {
        if (!part) return '';
        if (i % 2) return makeTextRun(part.slice(2, -1), fontName, { ...opts, vertAlign: part[0] === '^' ? 'superscript' : 'subscript' });
        return makeTextRun(part, fontName, opts);
      })
      .join('');

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      out.push(styled(text.slice(last, m.index), baseOpts));
    }
    const tok = m[0];
    if (tok.startsWith('$') && tok.endsWith('$')) {
      const display = tok.startsWith('$$');
      const inner = display ? tok.slice(2, -2) : tok.slice(1, -1);
      // "$5 và 10$" (currency in prose) is not a formula: no LaTeX markers + a real word, or two plain words in a row
      const bare = inner.replace(/\\(?:text|mathrm|mbox|textbf|operatorname)\{[^{}]*\}/g, ' ').replace(/\\[A-Za-z]+/g, ' ');
      const hasMarker = /[\\^_{}=<>+*/]/.test(inner);
      const isProse = (!hasMarker && /[A-Za-zÀ-ỹ]{2,}/.test(bare)) || /(?:^|[\s(])[A-Za-zÀ-ỹ]{3,}\s+[A-Za-zÀ-ỹ]{3,}(?:[\s).,]|$)/.test(bare);
      if (isProse) out.push(makeTextRun(tok, fontName, baseOpts));
      else out.push(makeInlineFormula(inner, fontName, baseOpts, display ? '$$' : '$'));
    } else if (tok.startsWith('***') && tok.endsWith('***')) {
      out.push(styled(tok.slice(3, -3), { ...baseOpts, bold: true, italic: true }));
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      out.push(styled(tok.slice(2, -2), { ...baseOpts, bold: true }));
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      out.push(styled(tok.slice(1, -1), { ...baseOpts, italic: true }));
    } else if (/^[\u2070\u00B9\u00B2\u00B3\u2074-\u207E\u207F\u2071]+$/.test(tok)) {
      const dec = [...tok].map((c) => UNI_SUP[c] || c).join('');
      out.push(makeTextRun(dec, fontName, { ...baseOpts, vertAlign: 'superscript' }));
    } else if (/^[\u2080-\u208E\u2090-\u209C\u1D62-\u1D65]+$/.test(tok)) {
      const dec = [...tok].map((c) => UNI_SUB[c] || c).join('');
      out.push(makeTextRun(dec, fontName, { ...baseOpts, vertAlign: 'subscript' }));
    } else if (/^[_^]\uD835|^[_^]\u210E/.test(tok)) {
      // a written-out subscript word from the PDF reader (F_RGB)
      out.push(makeTextRun(tok.slice(1), fontName, { ...baseOpts, vertAlign: tok[0] === '^' ? 'superscript' : 'subscript' }));
    } else if (tok.startsWith('[') && tok.endsWith(']') && highlightCitations) {
      out.push(makeTextRun(tok, fontName, { ...baseOpts, bold: true, color: '1D3E8A' }));
    } else {
      out.push(makeTextRun(tok, fontName, baseOpts));
    }
    last = tokenRe.lastIndex;
  }

  if (last < text.length) {
    out.push(styled(text.slice(last), baseOpts));
  }
  return out.join('');
}

/** Bold concise lead-in labels before ':' (e.g., "Ánh xạ trực tiếp: ...", "Tài trợ: ...") */
function buildLeadInRuns(rawText, fontName, baseOpts = {}) {
  const s = String(rawText || '').trim();
  const colonIdx = s.indexOf(':');
  if (colonIdx > 1 && colonIdx <= 68 && !/^https?$/i.test(s.slice(0, colonIdx))) {
    const lead = s.slice(0, colonIdx + 1);
    const rest = s.slice(colonIdx + 1).trim();
    if (rest.length > 0 && !lead.includes('://')) {
      return (
        makeTextRun(`${lead} `, fontName, { ...baseOpts, bold: true }) +
        buildRichAcademicRuns(rest, fontName, baseOpts)
      );
    }
  }
  return buildRichAcademicRuns(s, fontName, baseOpts);
}

/** Convert author names with trailing affiliation numbers into true Word superscripts */
function buildAuthorRuns(rawText, fontName, baseOpts = {}) {
  const s = String(rawText || '').trim();
  const out = [];
  const UNI_SUP_DIG = '\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079';
  const re = /([\u2070\u00B9\u00B2\u00B3\u2074-\u2079]+(?:[,–-][\u2070\u00B9\u00B2\u00B3\u2074-\u2079]+)*)|(\p{L})\s*([1-9](?:[,–-][1-9])*(?:\s*[*†‡])?)(?=\s*(?:[·•,;&✉*†‡]|and\b|$))/gu;
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) out.push(makeTextRun(s.slice(last, m.index), fontName, baseOpts));
    if (m[1]) {
      const dec = [...m[1]].map((c) => {
        const idx = UNI_SUP_DIG.indexOf(c);
        return idx >= 0 ? String(idx) : c;
      }).join('');
      out.push(makeTextRun(dec, fontName, { ...baseOpts, vertAlign: 'superscript' }));
    } else {
      out.push(makeTextRun(m[2], fontName, baseOpts));
      out.push(makeTextRun(m[3], fontName, { ...baseOpts, vertAlign: 'superscript' }));
    }
    last = re.lastIndex;
  }
  if (last < s.length) out.push(makeTextRun(s.slice(last), fontName, baseOpts));
  return out.join('');
}

/** Format affiliation lines with leading superscript number or bold Corresponding Author lead-in */
function buildAffiliationRuns(rawText, fontName, baseOpts = {}) {
  const s = String(rawText || '').trim();
  if (/^(Corresponding Author|Tác giả liên hệ)/i.test(s)) {
    return buildLeadInRuns(s, fontName, { ...baseOpts, italic: false, color: '1E293B' });
  }
  const m = s.match(/^(\d+)\s*([\s\S]+)$/);
  if (m) {
    return (
      makeTextRun(m[1], fontName, { ...baseOpts, vertAlign: 'superscript' }) +
      buildRichAcademicRuns(m[2].trim(), fontName, baseOpts, false)
    );
  }
  return buildRichAcademicRuns(s, fontName, baseOpts, false);
}

/* ==========================================================================
   OOXML PARAGRAPH, DRAWING & TABLE BUILDERS
   ========================================================================== */

function makeParagraph(runsXml, opts = {}) {
  const pPr = [];
  if (opts.keepNext) pPr.push('<w:keepNext/>');
  if (opts.keepLines) pPr.push('<w:keepLines/>');
  if (opts.pageBreakBefore) pPr.push('<w:pageBreakBefore/>');

  if (opts.borders) {
    const b = [];
    if (opts.borders.top) b.push(`<w:top ${opts.borders.top}/>`);
    if (opts.borders.left) b.push(`<w:left ${opts.borders.left}/>`);
    if (opts.borders.bottom) b.push(`<w:bottom ${opts.borders.bottom}/>`);
    if (opts.borders.right) b.push(`<w:right ${opts.borders.right}/>`);
    if (b.length) pPr.push(`<w:pBdr>${b.join('')}</w:pBdr>`);
  }

  if (opts.shading) {
    pPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${opts.shading.replace(/^#/, '')}"/>`);
  }

  if (opts.tabs && opts.tabs.length > 0) {
    pPr.push(
      `<w:tabs>${opts.tabs
        .map((t) => `<w:tab w:val="${t.val || 'left'}" w:pos="${t.pos}"/>`)
        .join('')}</w:tabs>`
    );
  }

  // a paragraph whose text is mostly right-to-left (Arabic) is a right-to-left paragraph
  if ((runsXml.match(/<w:rtl\/>/g) || []).length > (runsXml.match(/<w:r>/g) || []).length / 2) pPr.push('<w:bidi/>');

  const spAttrs = [];
  if (opts.spaceBefore !== undefined) spAttrs.push(`w:before="${opts.spaceBefore}"`);
  if (opts.spaceAfter !== undefined) spAttrs.push(`w:after="${opts.spaceAfter}"`);
  if (opts.line !== undefined) spAttrs.push(`w:line="${opts.line}" w:lineRule="auto"`);
  if (spAttrs.length) pPr.push(`<w:spacing ${spAttrs.join(' ')}/>`);

  const indAttrs = [];
  if (opts.indentLeft !== undefined) indAttrs.push(`w:left="${opts.indentLeft}"`);
  if (opts.indentRight !== undefined) indAttrs.push(`w:right="${opts.indentRight}"`);
  if (opts.hanging !== undefined) indAttrs.push(`w:hanging="${opts.hanging}"`);
  if (opts.firstLine !== undefined) indAttrs.push(`w:firstLine="${opts.firstLine}"`);
  if (indAttrs.length) pPr.push(`<w:ind ${indAttrs.join(' ')}/>`);

  if (opts.align) pPr.push(`<w:jc w:val="${opts.align}"/>`);
  if (opts.outlineLvl !== undefined) pPr.push(`<w:outlineLvl w:val="${opts.outlineLvl}"/>`);

  const pPrXml = pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : '';
  return `<w:p>${pPrXml}${runsXml}</w:p>`;
}

/** Standards-compliant DrawingML inline image run (<w:r><w:drawing>...</w:drawing></w:r>) */
function makeDrawingRun(rId, docPrId, name, cx, cy) {
  const safeName = escapeXml(name);
  return `<w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="${cx}" cy="${cy}"/>
      <wp:effectExtent l="0" t="0" r="0" b="0"/>
      <wp:docPr id="${docPrId}" name="${safeName}"/>
      <wp:cNvGraphicFramePr>
        <a:graphicFrameLocks noChangeAspect="1"/>
      </wp:cNvGraphicFramePr>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic>
            <pic:nvPicPr>
              <pic:cNvPr id="${docPrId}" name="${safeName}"/>
              <pic:cNvPicPr/>
            </pic:nvPicPr>
            <pic:blipFill>
              <a:blip r:embed="${rId}"/>
              <a:stretch><a:fillRect/></a:stretch>
            </pic:blipFill>
            <pic:spPr>
              <a:xfrm>
                <a:off x="0" y="0"/>
                <a:ext cx="${cx}" cy="${cy}"/>
              </a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            </pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:inline>
  </w:drawing></w:r>`;
}

function isNumericCell(val) {
  const s = String(val || '').trim();
  return (
    /^[-+]?\d+(?:[.,]\d+)?%?(?:\s*[–-]\s*\d+(?:[.,]\d+)?%?)?$/.test(s) ||
    /^n\s*=\s*\d+$/i.test(s)
  );
}

function normalizeTableData(tbl) {
  if (tbl && Array.isArray(tbl.headers) && tbl.headers.length > 0) return tbl;
  if (typeof tbl === 'string' && tbl.includes('|')) {
    const lines = tbl
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('|'));
    if (lines.length >= 2) {
      const splitRow = (ln) =>
        ln
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitRow(lines[0]);
      const bodyStart = /^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(lines[1]) ? 2 : 1;
      const rows = lines.slice(bodyStart).map(splitRow);
      if (headers.length > 0) return { headers, rows };
    }
  }
  return null;
}

/** Build a native OOXML academic table with crisp borders, repeating header & smart widths */
function makeAcademicTable(rawTbl, fontName, totalWidthTwips, fontSizePt = 9.5, isNested = false) {
  const tbl = normalizeTableData(rawTbl);
  if (!tbl || !Array.isArray(tbl.headers) || tbl.headers.length === 0) return '';
  const headers = tbl.headers;
  const rows = Array.isArray(tbl.rows) ? tbl.rows : [];
  const colCount = headers.length;

  // Smart proportional column widths based on longest single word + average cell length
  const colWeights = headers.map((h, cIdx) => {
    let maxLen = String(h || '').length;
    let longestWord = 0;
    const scanWords = (val) => {
      for (const w of String(val || '').split(/\s+/)) {
        if (w.length > longestWord) longestWord = w.length;
      }
    };
    scanWords(h);
    for (const r of rows) {
      const cell = String(r?.[cIdx] || '');
      maxLen = Math.max(maxLen, cell.length);
      scanWords(cell);
    }
    return Math.min(60, Math.max(10, longestWord * 1.15, Math.sqrt(maxLen) * 4.8));
  });
  const totalWeight = colWeights.reduce((a, b) => a + b, 0) || colCount;
  const minColW = Math.min(1180, Math.floor(totalWidthTwips / colCount));
  const colWidths = colWeights.map((w) => Math.max(minColW, Math.floor((w / totalWeight) * totalWidthTwips)));
  // Adjust widest column so sum matches totalWidthTwips exactly without squishing the last col
  const sumW = colWidths.reduce((a, b) => a + b, 0);
  if (sumW !== totalWidthTwips) {
    let widestIdx = 0;
    for (let i = 1; i < colWidths.length; i++) {
      if (colWidths[i] > colWidths[widestIdx]) widestIdx = i;
    }
    colWidths[widestIdx] = Math.max(minColW, colWidths[widestIdx] + (totalWidthTwips - sumW));
  }

  const centeredCols = headers.map((_, cIdx) => {
    if (rows.length === 0) return false;
    const numCount = rows.filter((r) => isNumericCell(r?.[cIdx])).length;
    return numCount >= Math.ceil(rows.length * 0.65);
  });

  const borderSpec = 'w:val="single" w:sz="6" w:space="0" w:color="475569"';
  const innerBorderSpec = 'w:val="single" w:sz="4" w:space="0" w:color="94A3B8"';

  const tblGrid = `<w:tblGrid>${colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;

  const headerCells = headers
    .map((h, cIdx) => {
      const align = centeredCols[cIdx] ? 'center' : 'left';
      const runs = buildRichAcademicRuns(h, fontName, { sizePt: fontSizePt, bold: true, color: '0F172A' }, false);
      const p = makeParagraph(runs, { align, spaceBefore: 20, spaceAfter: 20, line: 276 });
      return `<w:tc>
        <w:tcPr>
          <w:tcW w:w="${colWidths[cIdx]}" w:type="dxa"/>
          <w:shd w:val="clear" w:color="auto" w:fill="EEF2F6"/>
          <w:tcMar><w:top w:w="90" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
          <w:vAlign w:val="center"/>
        </w:tcPr>
        ${p}
      </w:tc>`;
    })
    .join('');

  const headerRow = `<w:tr><w:trPr><w:cantSplit/>${isNested ? '' : '<w:tblHeader/>'}</w:trPr>${headerCells}</w:tr>`;

  const bodyRows = rows
    .map((row, rIdx) => {
      const fill = rIdx % 2 === 1 ? '<w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/>' : '';
      const cells = headers
        .map((_, cIdx) => {
          const cellVal = row?.[cIdx] ?? '';
          const align = centeredCols[cIdx] ? 'center' : 'left';
          const runs = buildRichAcademicRuns(cellVal, fontName, { sizePt: fontSizePt, color: '141821' }, false);
          const p = makeParagraph(runs, { align, spaceBefore: 20, spaceAfter: 20, line: 276 });
          return `<w:tc>
            <w:tcPr>
              <w:tcW w:w="${colWidths[cIdx]}" w:type="dxa"/>
              ${fill}
              <w:tcMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
              <w:vAlign w:val="top"/>
            </w:tcPr>
            ${p}
          </w:tc>`;
        })
        .join('');
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells}</w:tr>`;
    })
    .join('');

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${totalWidthTwips}" w:type="dxa"/>
      <w:jc w:val="center"/>
      <w:tblBorders>
        <w:top ${borderSpec}/>
        <w:left ${borderSpec}/>
        <w:bottom ${borderSpec}/>
        <w:right ${borderSpec}/>
        <w:insideH ${innerBorderSpec}/>
        <w:insideV ${innerBorderSpec}/>
      </w:tblBorders>
      <w:tblLayout w:type="fixed"/>
    </w:tblPr>
    ${tblGrid}
    ${headerRow}
    ${bodyRows}
  </w:tbl>`;
}

/** Build a clean 2-column borderless masthead header table (Journal meta left + Logo right) */
function makeMastheadXml(text, logoMedia, fontName, totalWidthTwips) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const textParagraphs = lines
    .map((ln, idx) =>
      makeParagraph(
        makeTextRun(ln, fontName, {
          sizePt: idx === 0 ? 10.5 : 9,
          bold: idx === 0,
          color: idx === 0 ? '0F172A' : '475569'
        }),
        { spaceBefore: 0, spaceAfter: idx === lines.length - 1 ? 40 : 20, line: 264 }
      )
    )
    .join('');

  if (!logoMedia) {
    return makeParagraph(
      lines
        .map((ln, idx) =>
          makeTextRun((idx > 0 ? '\n' : '') + ln, fontName, {
            sizePt: idx === 0 ? 10.5 : 9,
            bold: idx === 0,
            color: idx === 0 ? '0F172A' : '475569'
          })
        )
        .join(''),
      {
        borders: { bottom: 'w:val="single" w:sz="12" w:space="6" w:color="CBD5E1"' },
        spaceBefore: 0,
        spaceAfter: 160,
        line: 264
      }
    );
  }

  const leftW = Math.round(totalWidthTwips * 0.72);
  const rightW = totalWidthTwips - leftW;
  const { cx, cy } = computeImageEmu(logoMedia.widthPx, logoMedia.heightPx, 1512000, 612000, 150);
  const logoRun = makeDrawingRun(logoMedia.rId, logoMedia.docPrId, `Logo_${logoMedia.docPrId}`, cx, cy);
  const logoP = makeParagraph(logoRun, { align: 'right', spaceBefore: 0, spaceAfter: 20 });

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${totalWidthTwips}" w:type="dxa"/>
      <w:tblBorders>
        <w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:bottom w:val="single" w:sz="12" w:space="0" w:color="CBD5E1"/>
        <w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>
      </w:tblBorders>
      <w:tblLayout w:type="fixed"/>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="${leftW}"/><w:gridCol w:w="${rightW}"/></w:tblGrid>
    <w:tr>
      <w:trPr><w:cantSplit/></w:trPr>
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="${leftW}" w:type="dxa"/>
          <w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
          <w:vAlign w:val="center"/>
        </w:tcPr>
        ${textParagraphs || '<w:p/>'}
      </w:tc>
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="${rightW}" w:type="dxa"/>
          <w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="60" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tcMar>
          <w:vAlign w:val="center"/>
        </w:tcPr>
        ${logoP}
      </w:tc>
    </w:tr>
  </w:tbl>
  ${makeParagraph('', { spaceBefore: 0, spaceAfter: 100 })}`;
}

/* ==========================================================================
   OOXML PACKAGE XML TEMPLATES
   ========================================================================== */

function buildContentTypesXml(mediaItems, headerParts = []) {
  const hasPng = mediaItems.some((m) => m.ext === 'png');
  const hasJpeg = mediaItems.some((m) => m.ext === 'jpeg');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${hasPng ? '<Default Extension="png" ContentType="image/png"/>' : ''}
  ${hasJpeg ? '<Default Extension="jpeg" ContentType="image/jpeg"/>' : ''}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
  ${headerParts.map((h) => `<Override PartName="/word/${h.part}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`).join('\n  ')}
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
}

function buildRootRelsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;
}

function buildDocumentRelsXml(mediaItems, headerParts = []) {
  const imgRels = mediaItems
    .map(
      (m) =>
        `  <Relationship Id="${m.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.filename}"/>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
${headerParts.map((h) => `  <Relationship Id="${h.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="${h.part}"/>`).join('\n')}
${imgRels}
</Relationships>`;
}

function buildStylesXml(fontName) {
  const fn = escapeXml(fontName);
  const sp0 = scriptProps('', fn);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${fn}" w:hAnsi="${fn}" w:cs="${fn}" w:eastAsia="${fn}"/>
        <w:color w:val="141821"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
        <w:lang w:val="${sp0.lang}" w:eastAsia="zh-CN" w:bidi="ar-SA"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="120" w:line="312" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
    <w:rPr>
      <w:rFonts w:ascii="${fn}" w:hAnsi="${fn}" w:cs="${fn}" w:eastAsia="${fn}"/>
      <w:color w:val="141821"/>
      <w:sz w:val="22"/>
      <w:szCs w:val="22"/>
      <w:lang w:val="${sp0.lang}" w:eastAsia="zh-CN" w:bidi="ar-SA"/>
    </w:rPr>
  </w:style>
</w:styles>`;
}

function buildSettingsXml(evenOdd = false) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:zoom w:percent="100"/>
  <w:updateFields w:val="true"/>
  ${evenOdd ? '<w:evenAndOddHeaders/>' : ''}
  <w:compat>
    <w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>
  </w:compat>
</w:settings>`;
}

function buildFooterXml(fontName, printableTwips, originalText = '', hasOriginalFooter = false, pageLabelPrefix = '') {
  const rPr = buildRunProps(fontName, { sizePt: 8.5, color: '64748B' });
  const fieldInstr = (code) =>
    `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r>${rPr}<w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>` +
    `<w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r>${rPr}<w:t>1</w:t></w:r>` +
    `<w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`;

  const runs = originalText || hasOriginalFooter
    ? // Original running footer text kept verbatim + live page number
      makeTextRun(originalText, fontName, { sizePt: 8.5, color: '64748B' }) +
      `<w:r>${rPr}<w:tab/></w:r>` +
      (pageLabelPrefix ? makeTextRun(pageLabelPrefix, fontName, { sizePt: 8.5, color: '64748B' }) : '') +
      fieldInstr('PAGE')
    : makeTextRun('PPP Translate · Bản dịch học thuật chuẩn xuất bản', fontName, { sizePt: 8.5, color: '64748B' }) +
      `<w:r>${rPr}<w:tab/></w:r>` +
      makeTextRun('Trang ', fontName, { sizePt: 8.5, color: '64748B' }) +
      fieldInstr('PAGE') +
      makeTextRun(' / ', fontName, { sizePt: 8.5, color: '64748B' }) +
      fieldInstr('NUMPAGES');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  ${makeParagraph(runs, {
    borders: { top: 'w:val="single" w:sz="4" w:space="6" w:color="E2E8F0"' },
    tabs: [{ val: 'right', pos: printableTwips }],
    spaceBefore: 40,
    spaceAfter: 0
  })}
</w:ftr>`;
}

/** Running page header = the untouched crop of the original page (never translated). */
function buildHeaderXml(item, page) {
  const cx = page.w * 635; // full page width in EMU (1 twip = 635 EMU)
  const cy = Math.round((cx * (item.heightPx || 100)) / (item.widthPx || 1000));
  const run = makeDrawingRun(item.rId, item.docPrId, 'Original page header', cx, cy);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="-${page.marginLeft}"/></w:pPr>${run}</w:p>
</w:hdr>`;
}

function buildHeaderRelsXml(item) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="${item.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${item.filename}"/>
</Relationships>`;
}

/** Picks first / odd / even header strips and the original footer text from the PDF's visual pages. */
async function prepareHeaderFooter(visualPages, mediaItems, page) {
  const out = { headers: [], footerText: '', hasOriginalFooter: false, pageLabelPrefix: '', evenOdd: false, titlePg: false };
  const vps = Array.isArray(visualPages) ? visualPages : [];
  if (vps.length === 0) return out;
  const withHdr = (pred) => vps.find((v) => v.headerStripUrl && pred(v.pageNum));
  const firstPg = withHdr((n) => n === 1);
  const oddPg = withHdr((n) => n >= 3 && n % 2 === 1);
  const evenPg = withHdr((n) => n >= 2 && n % 2 === 0);
  const body = oddPg || evenPg;
  const addItem = async (url, docPrId) => {
    const decoded = await decodeImageDataUrl(url);
    if (!decoded) return null;
    const idx = mediaItems.length + 1;
    const item = { ...decoded, rId: `rIdImg${idx}`, docPrId, filename: `image${idx}.${decoded.ext}` };
    mediaItems.push(item);
    return item;
  };
  let n = 0;
  const addHeader = async (type, url) => {
    const item = await addItem(url, 9000 + n);
    if (!item) return;
    n += 1;
    out.headers.push({ type, part: `header${n}.xml`, rId: `rIdHdr${n}`, xml: buildHeaderXml(item, page), relsXml: buildHeaderRelsXml(item) });
  };
  if (body) {
    await addHeader('default', (oddPg || evenPg).headerStripUrl);
    await addHeader('even', (evenPg || oddPg).headerStripUrl);
    out.evenOdd = true;
  }
  if (firstPg) {
    await addHeader('first', firstPg.headerStripUrl);
    out.titlePg = true;
  } else if (body) {
    // no distinct first page header: show the regular one on page 1 as well
    out.titlePg = false;
  }
  const ft = vps.find((v) => v.pageNum >= 2 && v.runningFooterText)?.runningFooterText || '';
  out.footerText = ft.replace(/\s{2,}/g, '   ').trim();
  out.hasOriginalFooter = vps.some((v) => v.pageNum >= 2 && v.footerStripUrl);
  const pgLabel = vps.find((v) => v.pageNum >= 2 && v.footerStripUrl)?.runningFooterPage || '';
  out.pageLabelPrefix = /\d/.test(pgLabel) ? pgLabel.replace(/\d+.*$/, '').replace(/^Trang\s*$/i, '') : '';
  return out;
}

function buildCorePropsXml(title) {
  const iso = new Date().toISOString();
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties
  xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:dcterms="http://purl.org/dc/terms/"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(title || 'PPP Translate Academic Paper')}</dc:title>
  <dc:creator>PPP Translate</dc:creator>
  <cp:lastModifiedBy>PPP Translate</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>
</cp:coreProperties>`;
}

function buildAppPropsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>PPP Translate Academic Studio</Application>
</Properties>`;
}

/* ==========================================================================
   MAIN DOCUMENT BODY COMPILERS (Single-Language & Bilingual 2-Column)
   ========================================================================== */

function resolveUnifiedFontName(doc, fontStyleOverride = null, fontNameOverride = null) {
  if (fontNameOverride) return String(fontNameOverride);
  // Keep the source PDF's real typeface (Times New Roman, Arial, Calibri, Cambria...) unless user forced serif/sans
  const realFamily = !fontStyleOverride ? doc?.sourceMeta?.docFontFamily : null;
  if (realFamily) return realFamily;
  const mode = fontStyleOverride || doc?.sourceMeta?.docFontStyle || 'serif';
  // Times New Roman & Arial are natively present across Windows, macOS, iOS, Android, Google Docs & LibreOffice
  // with 100% Vietnamese Unicode diacritic coverage!
  return mode === 'sans' ? 'Arial' : 'Times New Roman';
}

function renderSingleBlockXml(block, fontName, mediaByBlock, printableTwips, printableEmu, scale = 1, inMultiCol = false) {
  const val = block.translated || block.source || '';
  const type = block.type || 'paragraph';
  const s = Math.max(0.7, Math.min(1, Number(scale) || 1));
  const pt = (v) => Math.max(7, Math.round(v * s * 2) / 2);
  const tw = (v) => Math.max(0, Math.round(v * s));
  const ln = (v) => Math.max(210, Math.round(v * (0.76 + 0.24 * s)));
  const bodySize = inMultiCol ? 9.5 : 11;

  if (type === 'masthead') {
    const logoMedia = mediaByBlock.get(`${block.id}:logo`) || null;
    return makeMastheadXml(val, logoMedia, fontName, printableTwips);
  }

  if (type === 'figure') {
    // equations read by Gemini Vision become real, editable Word equations (the picture stays as the fallback)
    if (block.mathTex) {
      const omml = texToOmmlPara(block.mathTexTranslated || block.mathTex, { tag: block.mathNo ? `(${block.mathNo})` : '', sizePt: pt(bodySize) });
      if (omml) return `<w:p><w:pPr><w:keepLines/><w:spacing w:before="${tw(100)}" w:after="${tw(100)}"/><w:jc w:val="center"/></w:pPr>${omml}</w:p>`;
    }
    const figMedia = mediaByBlock.get(`${block.id}:figure`);
    if (!figMedia) return '';
    // equation images keep their size relative to the text column instead of stretching to the full width
    const widthFrac = block.isMathImage ? Math.max(0.2, Math.min(0.94, (block.pdfLayout?.wPct || 80) / 88)) : 0.94;
    const maxW = Math.round(printableEmu * widthFrac);
    const maxH = Math.round(4100000 * s);
    const { cx, cy } = computeImageEmu(figMedia.widthPx, figMedia.heightPx, maxW, maxH, 133);
    const run = makeDrawingRun(figMedia.rId, figMedia.docPrId, `Figure_${figMedia.docPrId}`, cx, cy);
    return makeParagraph(run, {
      align: 'center',
      keepNext: true,
      spaceBefore: tw(120),
      spaceAfter: tw(50)
    });
  }

  if (type === 'table') {
    const tblXml = makeAcademicTable(val, fontName, printableTwips, pt(inMultiCol ? 8.5 : 9.5));
    return tblXml ? `${tblXml}${makeParagraph('', { spaceBefore: 0, spaceAfter: tw(80) })}` : '';
  }

  if (type === 'math') {
    const runs = makeFormulaBlock(val, fontName, { sizePt: pt(bodySize), color: '0F172A' });
    return makeParagraph(runs, {
      align: 'center',
      shading: 'F8FAFC',
      borders: { left: 'w:val="single" w:sz="18" w:space="10" w:color="1D3E8A"' },
      indentLeft: tw(200),
      indentRight: tw(200),
      spaceBefore: tw(100),
      spaceAfter: tw(100),
      keepLines: true
    });
  }

  if (type === 'section-tag') {
    const clean = String(val).replace(/^\|\s*/, '').trim().toUpperCase();
    return makeParagraph(
      makeTextRun(clean, fontName, { sizePt: pt(9.5), bold: true, color: '1D3E8A' }),
      {
        borders: { left: 'w:val="single" w:sz="18" w:space="8" w:color="1D3E8A"' },
        keepNext: true,
        spaceBefore: tw(140),
        spaceAfter: tw(50)
      }
    );
  }

  if (type === 'title') {
    return makeParagraph(
      buildRichAcademicRuns(val, fontName, { sizePt: pt(15), bold: true, color: '0F172A' }, false),
      {
        keepNext: true,
        outlineLvl: 0,
        spaceBefore: tw(60),
        spaceAfter: tw(100),
        line: ln(280)
      }
    );
  }

  if (type === 'authors') {
    return makeParagraph(
      buildAuthorRuns(val, fontName, { sizePt: pt(10), bold: true, color: '141821' }),
      { spaceBefore: tw(20), spaceAfter: tw(50), line: ln(268), align: block.pdfLayout?.align }
    );
  }

  if (type === 'affiliation') {
    const isCorr = /^(Corresponding Author|Tác giả liên hệ)/i.test(String(val).trim());
    return makeParagraph(
      buildAffiliationRuns(val, fontName, { sizePt: pt(inMultiCol ? 8.5 : 9.2), italic: !isCorr, color: '334155' }),
      { spaceBefore: tw(isCorr ? 50 : 10), spaceAfter: tw(isCorr ? 80 : 24), line: ln(252), align: block.pdfLayout?.align }
    );
  }

  if (type === 'info-bar') {
    return makeParagraph(
      buildRichAcademicRuns(val, fontName, { sizePt: pt(8.8), color: '334155' }, false),
      {
        shading: 'F8FAFC',
        borders: {
          top: 'w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"',
          bottom: 'w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"'
        },
        spaceBefore: tw(60),
        spaceAfter: tw(110),
        line: ln(252)
      }
    );
  }

  if (type === 'heading') {
    const level = Math.min(3, Math.max(1, Number(block.level) || 2));
    const baseSz = inMultiCol ? (level === 1 ? 11 : 10) : level === 1 ? 13 : level === 2 ? 12 : 11;
    return makeParagraph(
      buildRichAcademicRuns(val, fontName, { sizePt: pt(baseSz), bold: true, color: '0F172A' }, false),
      {
        keepNext: true,
        outlineLvl: level,
        spaceBefore: tw(150),
        spaceAfter: tw(60),
        line: ln(276)
      }
    );
  }

  if (type === 'caption') {
    const isTableCaption = /^(Table|Bảng)\s+\d+/i.test(String(val).trim());
    return makeParagraph(
      buildRichAcademicRuns(val, fontName, { sizePt: pt(inMultiCol ? 8.8 : 9.5), bold: true, color: '1E293B' }, false),
      {
        align: 'center',
        keepNext: isTableCaption,
        spaceBefore: tw(isTableCaption ? 110 : 30),
        spaceAfter: tw(isTableCaption ? 50 : 110),
        line: ln(264)
      }
    );
  }

  if (type === 'bullet') {
    const bSz = pt(bodySize);
    const bulletRuns =
      makeTextRun('•', fontName, { sizePt: bSz, bold: true, color: '1D3E8A' }) +
      makeTabRun(fontName, { sizePt: bSz }) +
      buildLeadInRuns(val, fontName, { sizePt: bSz, color: '141821' });
    return makeParagraph(bulletRuns, {
      align: inMultiCol ? 'left' : 'both',
      indentLeft: inMultiCol ? 360 : 540,
      hanging: inMultiCol ? 180 : 240,
      tabs: [{ val: 'left', pos: inMultiCol ? 360 : 540 }],
      spaceBefore: tw(30),
      spaceAfter: tw(60),
      line: ln(inMultiCol ? 272 : 300)
    });
  }

  if (type === 'note-line') {
    return makeParagraph(
      buildLeadInRuns(val, fontName, { sizePt: pt(inMultiCol ? 8.8 : 9.8), color: '1E293B' }),
      { align: inMultiCol ? 'left' : 'both', spaceBefore: tw(45), spaceAfter: tw(45), line: ln(272) }
    );
  }

  if (type === 'reference') {
    const rSz = pt(inMultiCol ? 8.4 : 9.2);
    if (block.refNumber) {
      const numTag = String(block.refNumber).trim();
      const refRuns =
        makeTextRun(numTag, fontName, { sizePt: rSz, bold: true, color: '0F172A' }) +
        makeTabRun(fontName, { sizePt: rSz }) +
        buildRichAcademicRuns(val, fontName, { sizePt: rSz, color: '1E293B' }, false);
      return makeParagraph(refRuns, {
        align: inMultiCol ? 'left' : 'both',
        indentLeft: inMultiCol ? 380 : 540,
        hanging: inMultiCol ? 380 : 540,
        tabs: [{ val: 'left', pos: inMultiCol ? 380 : 540 }],
        spaceBefore: tw(24),
        spaceAfter: tw(54),
        line: ln(256),
        keepLines: true
      });
    }
    // Author-year APA/Harvard reference (e.g. UNESCO) — clean hanging indent without bogus bullet
    const apaRuns = buildRichAcademicRuns(val, fontName, { sizePt: rSz, color: '1E293B' }, false);
    return makeParagraph(apaRuns, {
      align: 'left',
      indentLeft: inMultiCol ? 300 : 420,
      hanging: inMultiCol ? 300 : 420,
      spaceBefore: tw(24),
      spaceAfter: tw(54),
      line: ln(256),
      keepLines: true
    });
  }

  if (type === 'copyright' || type === 'footnote') {
    return makeParagraph(
      buildRichAcademicRuns(val, fontName, { sizePt: pt(8.2), color: '475569' }, false),
      {
        align: 'both',
        borders: { top: 'w:val="single" w:sz="4" w:space="6" w:color="CBD5E1"' },
        spaceBefore: tw(120),
        spaceAfter: tw(60),
        line: ln(244)
      }
    );
  }

  // Standard academic body paragraph
  return makeParagraph(
    buildRichAcademicRuns(val, fontName, { sizePt: pt(bodySize), color: '141821' }, true),
    {
      align: inMultiCol ? 'left' : 'both',
      firstLine: block.pdfLayout?.hasIndent ? (inMultiCol ? 280 : 420) : undefined,
      spaceBefore: 0,
      spaceAfter: tw(inMultiCol ? 75 : 100),
      line: ln(inMultiCol ? 276 : 300)
    }
  );
}

/** Resolve column index (-1 = full width, 0..N-1 = column N) from pdfLayout */
function resolveDocxColIndex(block) {
  const l = block?.pdfLayout;
  if (!l) return -1;
  if (typeof l.colIndex === 'number' && l.colIndex >= 0) return l.colIndex;
  const z = l.colZone || 'full';
  if (z === 'left') return 0;
  if (z === 'right') return 1;
  const m = String(z).match(/^col-(\d+)$/);
  return m ? Number(m[1]) : -1;
}

/** Estimate rendered vertical height (twips) of one block inside a column of width `colTwips` */
function estimateBlockHeightTwips(block, colTwips, mediaByBlock, inMultiCol, colEmu) {
  const type = block.type || 'paragraph';
  const val = block.translated || block.source || '';
  if (type === 'figure') {
    const fig = mediaByBlock.get(`${block.id}:figure`);
    if (!fig) return block.mathTex ? 480 : 0;
    const { cy } = computeImageEmu(fig.widthPx, fig.heightPx, Math.round(colEmu * 0.94), 4100000, 133);
    return Math.round(cy / 635) + 220;
  }
  if (type === 'table') {
    const rows = Array.isArray(val?.rows) ? val.rows.length : 3;
    return (rows + 1) * 340 + 220;
  }
  const textLen = String(val).length;
  const fontPt = type === 'title' ? 15 : type === 'heading' ? (inMultiCol ? 10.5 : 12) : type === 'reference' ? 8.8 : inMultiCol ? 9.5 : 11;
  const charsPerLine = Math.max(14, Math.floor((colTwips / 20) / (fontPt * 0.5)));
  const lines = Math.max(1, Math.ceil(textLen / charsPerLine));
  const lineTwips = Math.round(fontPt * 20 * 1.24);
  return lines * lineTwips + (type === 'heading' ? 210 : 100);
}

/** Build a borderless fixed-width OOXML multi-column layout table for one vertical band */
function makeMultiColBandTableXml(colXmlArrays, colWidthsTwips, gutterTwips) {
  const noBorder = 'w:val="none" w:sz="0" w:space="0" w:color="auto"';
  const totalW = colWidthsTwips.reduce((a, b) => a + b, 0) + gutterTwips * Math.max(0, colWidthsTwips.length - 1);
  const gridCols = [];
  const cells = [];

  for (let c = 0; c < colWidthsTwips.length; c++) {
    if (c > 0 && gutterTwips > 0) {
      gridCols.push(`<w:gridCol w:w="${gutterTwips}"/>`);
      cells.push(`<w:tc><w:tcPr><w:tcW w:w="${gutterTwips}" w:type="dxa"/><w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tcMar></w:tcPr>${makeParagraph('', { spaceBefore: 0, spaceAfter: 0 })}</w:tc>`);
    }
    const w = colWidthsTwips[c];
    gridCols.push(`<w:gridCol w:w="${w}"/>`);
    const content = (colXmlArrays[c] || []).filter(Boolean).join('\n');
    // OOXML spec requires every <w:tc> to end with a <w:p>
    const safeContent = content ? (content.trimEnd().endsWith('</w:p>') ? content : `${content}${makeParagraph('', { spaceBefore: 0, spaceAfter: 0 })}`) : makeParagraph('', { spaceBefore: 0, spaceAfter: 0 });
    cells.push(`<w:tc>
      <w:tcPr>
        <w:tcW w:w="${w}" w:type="dxa"/>
        <w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tcMar>
        <w:vAlign w:val="top"/>
      </w:tcPr>
      ${safeContent}
    </w:tc>`);
  }

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${totalW}" w:type="dxa"/>
      <w:tblLayout w:type="fixed"/>
      <w:tblBorders>
        <w:top ${noBorder}/><w:left ${noBorder}/><w:bottom ${noBorder}/>
        <w:right ${noBorder}/><w:insideH ${noBorder}/><w:insideV ${noBorder}/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblGrid>${gridCols.join('')}</w:tblGrid>
    <w:tr>${cells.join('\n')}</w:tr>
  </w:tbl>`;
}

/**
 * Page-Locked & Multi-Column-Preserving Single-Language Word Body Builder:
 * Keeps every original PDF page N strictly on Word Page N with exact vertical bands & N columns!
 */
function renderPagedSingleBodyXml(doc, fontName, mediaByBlock, page) {
  const byPage = new Map();
  for (const block of doc.blocks || []) {
    const p = Number(block?.pdfLayout?.page) || 1;
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p).push(block);
  }
  const pageNums = [...byPage.keys()].sort((a, b) => a - b);
  const availH = page.printableHeightTwips || 14500;
  const pageBreakXml = '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>';
  const out = [];

  for (let pi = 0; pi < pageNums.length; pi++) {
    const pBlocks = byPage.get(pageNums[pi]) || [];
    const bands = new Map();
    for (const blk of pBlocks) {
      const bIdx = blk.pdfLayout?.bandIndex ?? 0;
      const cIdx = resolveDocxColIndex(blk);
      if (!bands.has(bIdx)) bands.set(bIdx, { full: [], cols: new Map(), colCount: 1, colWidthsPct: null });
      const bucket = bands.get(bIdx);
      if (cIdx >= 0) {
        if (!bucket.cols.has(cIdx)) bucket.cols.set(cIdx, []);
        bucket.cols.get(cIdx).push(blk);
        bucket.colCount = Math.max(bucket.colCount, blk.pdfLayout?.colCount || 2, cIdx + 1);
        if (!bucket.colWidthsPct && Array.isArray(blk.pdfLayout?.colWidthsPct)) {
          bucket.colWidthsPct = blk.pdfLayout.colWidthsPct;
        }
      } else {
        bucket.full.push(blk);
      }
    }
    const orderedBandKeys = [...bands.keys()].sort((a, b) => a - b);

    // Estimate natural vertical height of this page to compute clean per-page fit scale (0.72..1.0)
    let estTwips = 0;
    for (const bIdx of orderedBandKeys) {
      const bucket = bands.get(bIdx);
      for (const blk of bucket.full) {
        estTwips += estimateBlockHeightTwips(blk, page.printableTwips, mediaByBlock, false, page.printableEmu);
      }
      if (bucket.cols.size > 0) {
        const colCount = Math.max(2, bucket.colCount);
        const gutter = colCount >= 3 ? 180 : 260;
        const usable = page.printableTwips - gutter * (colCount - 1);
        const pcts = Array.isArray(bucket.colWidthsPct) && bucket.colWidthsPct.length === colCount
          ? bucket.colWidthsPct
          : Array.from({ length: colCount }, () => 100 / colCount);
        const pctSum = pcts.reduce((a, b) => a + b, 0) || 100;
        let maxColH = 0;
        for (let c = 0; c < colCount; c++) {
          const cw = Math.max(1200, Math.round((usable * pcts[c]) / pctSum));
          const cEmu = Math.round((cw / page.printableTwips) * page.printableEmu);
          let colH = 0;
          for (const blk of bucket.cols.get(c) || []) {
            colH += estimateBlockHeightTwips(blk, cw, mediaByBlock, true, cEmu);
          }
          if (colH > maxColH) maxColH = colH;
        }
        estTwips += maxColH + 80;
      }
    }

    const pageScale = estTwips > availH ? Math.max(0.72, Math.min(1, Math.sqrt(availH / estTwips) * 0.96)) : 1;

    const pageParts = [];
    for (const bIdx of orderedBandKeys) {
      const bucket = bands.get(bIdx);
      for (const blk of bucket.full) {
        const xml = renderSingleBlockXml(blk, fontName, mediaByBlock, page.printableTwips, page.printableEmu, pageScale, false);
        if (xml) pageParts.push(xml);
      }
      if (bucket.cols.size > 0) {
        const colCount = Math.max(2, bucket.colCount);
        const gutter = colCount >= 3 ? 180 : 260;
        const usable = page.printableTwips - gutter * (colCount - 1);
        const pcts = Array.isArray(bucket.colWidthsPct) && bucket.colWidthsPct.length === colCount
          ? bucket.colWidthsPct
          : Array.from({ length: colCount }, () => 100 / colCount);
        const pctSum = pcts.reduce((a, b) => a + b, 0) || 100;
        const colWidthsTwips = pcts.map((p) => Math.max(1200, Math.round((usable * p) / pctSum)));
        const colXmlArrays = [];
        let anyCol = false;
        for (let c = 0; c < colCount; c++) {
          const cw = colWidthsTwips[c];
          const cEmu = Math.round((cw / page.printableTwips) * page.printableEmu);
          const items = (bucket.cols.get(c) || [])
            .map((blk) => renderSingleBlockXml(blk, fontName, mediaByBlock, cw, cEmu, pageScale, true))
            .filter(Boolean);
          if (items.length) anyCol = true;
          colXmlArrays.push(items);
        }
        if (anyCol) {
          pageParts.push(makeMultiColBandTableXml(colXmlArrays, colWidthsTwips, gutter));
        }
      }
    }

    if (pageParts.length > 0) {
      out.push(pageParts.join('\n'));
      if (pi < pageNums.length - 1) {
        out.push(pageBreakXml);
      }
    }
  }

  return out.join('\n');
}

/** Build Bilingual 2-Column Side-by-Side Document Body (A4 Landscape, real Word tables & figures) */
function renderBilingualBodyXml(doc, fontName, mediaByBlock, page) {
  const halfW = Math.floor(page.printableTwips / 2);
  const innerCellW = halfW - 240; // subtract cell horizontal padding
  const out = [];

  // Render journal masthead + logo cleanly above the bilingual table (never nested inside gridSpan!)
  const mastheadBlocks = (doc.blocks || []).filter((b) => b.type === 'masthead');
  for (const mb of mastheadBlocks) {
    const logoMedia = mediaByBlock.get(`${mb.id}:logo`) || null;
    out.push(makeMastheadXml(mb.translated || mb.source || '', logoMedia, fontName, page.printableTwips));
  }

  // Title banner
  out.push(
    makeParagraph(
      makeTextRun(doc.title || 'Bản đối chiếu song ngữ học thuật', fontName, {
        sizePt: 15,
        bold: true,
        color: '0F172A'
      }),
      { spaceBefore: 0, spaceAfter: 60, keepNext: true }
    )
  );
  out.push(
    makeParagraph(
      makeTextRun(
        `Đối chiếu song ngữ (${(doc.sourceLang || 'AUTO').toUpperCase()} → ${(doc.targetLang || 'VI').toUpperCase()}) · PPP Translate Academic Studio`,
        fontName,
        { sizePt: 9.5, italic: true, color: '475569' }
      ),
      { spaceBefore: 0, spaceAfter: 140, keepNext: true }
    )
  );

  const borderOuter = 'w:val="single" w:sz="6" w:space="0" w:color="475569"';
  const borderInner = 'w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"';

  const makeHeaderCell = (label, width) => `<w:tc>
    <w:tcPr>
      <w:tcW w:w="${width}" w:type="dxa"/>
      <w:shd w:val="clear" w:color="auto" w:fill="1D3E8A"/>
      <w:tcMar><w:top w:w="100" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
      <w:vAlign w:val="center"/>
    </w:tcPr>
    ${makeParagraph(makeTextRun(label, fontName, { sizePt: 10.5, bold: true, color: 'FFFFFF' }), { spaceBefore: 0, spaceAfter: 0 })}
  </w:tc>`;

  const rowsXml = [];
  rowsXml.push(
    `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${makeHeaderCell('Văn bản gốc (Source)', halfW)}${makeHeaderCell('Bản dịch học thuật (Translation)', page.printableTwips - halfW)}</w:tr>`
  );

  for (const block of doc.blocks || []) {
    const type = block.type || 'paragraph';
    if (type === 'masthead') continue;

    // Span figures cleanly across both columns so charts/diagrams stay sharp & legible
    if (type === 'figure') {
      const figMedia = mediaByBlock.get(`${block.id}:figure`);
      if (!figMedia) continue;
      const { cx, cy } = computeImageEmu(figMedia.widthPx, figMedia.heightPx, Math.round(page.printableEmu * 0.72), 3600000, 144);
      const run = makeDrawingRun(figMedia.rId, figMedia.docPrId, `Figure_${figMedia.docPrId}`, cx, cy);
      rowsXml.push(`<w:tr>
        <w:trPr><w:cantSplit/></w:trPr>
        <w:tc>
          <w:tcPr>
            <w:tcW w:w="${page.printableTwips}" w:type="dxa"/>
            <w:gridSpan w:val="2"/>
            <w:shd w:val="clear" w:color="auto" w:fill="FAFBFC"/>
            <w:tcMar><w:top w:w="100" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
          </w:tcPr>
          ${makeParagraph(run, { align: 'center', spaceBefore: 20, spaceAfter: 20 })}
        </w:tc>
      </w:tr>`);
      continue;
    }

    const renderCellContent = (sideVal, isTarget) => {
      if (type === 'table') {
        const nestedTbl = makeAcademicTable(sideVal, fontName, innerCellW, 8.5, true);
        // CRITICAL OOXML RULE: Every <w:tc> ending with a nested <w:tbl> MUST be followed by a trailing <w:p>!
        return `${nestedTbl}${makeParagraph('', { spaceBefore: 0, spaceAfter: 0 })}`;
      }
      if (type === 'math') {
        return makeParagraph(makeFormulaBlock(sideVal, fontName, { sizePt: 10, color: '0F172A' }), {
          align: 'center',
          shading: 'F8FAFC',
          spaceBefore: 20,
          spaceAfter: 20
        });
      }
      const isHeadingLike = type === 'title' || type === 'heading' || type === 'section-tag';
      const prefix =
        type === 'reference' && block.refNumber
          ? `${block.refNumber} `
          : type === 'bullet'
            ? '• '
            : '';
      const txt = `${prefix}${String(sideVal || '')}`;
      const runs =
        type === 'authors'
          ? buildAuthorRuns(txt, fontName, { sizePt: 9.5, bold: true, color: '141821' })
          : buildRichAcademicRuns(
              txt,
              fontName,
              {
                sizePt: type === 'title' ? 11.5 : isHeadingLike ? 10.5 : 9.8,
                bold: isHeadingLike,
                italic: type === 'affiliation',
                color: isHeadingLike ? '1D3E8A' : '141821'
              },
              isTarget
            );
      return makeParagraph(runs, { align: isHeadingLike ? 'left' : 'both', spaceBefore: 20, spaceAfter: 20, line: 276 });
    };

    const leftContent = renderCellContent(block.source, false);
    const rightContent = renderCellContent(block.translated || block.source, true);

    const smallTable = type === 'table' && ((block.source?.rows?.length || 0) <= 6);
    const trPr = (type !== 'table' || smallTable) ? '<w:trPr><w:cantSplit/></w:trPr>' : '';
    rowsXml.push(`<w:tr>
      ${trPr}
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="${halfW}" w:type="dxa"/>
          <w:tcMar><w:top w:w="90" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
          <w:vAlign w:val="top"/>
        </w:tcPr>
        ${leftContent}
      </w:tc>
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="${page.printableTwips - halfW}" w:type="dxa"/>
          <w:tcMar><w:top w:w="90" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
          <w:vAlign w:val="top"/>
        </w:tcPr>
        ${rightContent}
      </w:tc>
    </w:tr>`);
  }

  out.push(`<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${page.printableTwips}" w:type="dxa"/>
      <w:jc w:val="center"/>
      <w:tblBorders>
        <w:top ${borderOuter}/>
        <w:left ${borderOuter}/>
        <w:bottom ${borderOuter}/>
        <w:right ${borderOuter}/>
        <w:insideH ${borderInner}/>
        <w:insideV ${borderInner}/>
      </w:tblBorders>
      <w:tblLayout w:type="fixed"/>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="${halfW}"/><w:gridCol w:w="${page.printableTwips - halfW}"/></w:tblGrid>
    ${rowsXml.join('\n')}
  </w:tbl>`);

  return out.join('\n');
}

/* ==========================================================================
   PUBLIC API — GENERATE REAL BINARY .DOCX BLOB
   ========================================================================== */

/**
 * Generate a 100% valid, publication-grade Microsoft Word (.docx) Uint8Array.
 *
 * @param {object} doc - Active academic document with blocks[]
 * @param {object} options
 * @param {boolean} [options.bilingual=false] - Single-language A4 Portrait vs Bilingual 2-Column A4 Landscape
 * @param {function} [options.getAsset] - (block) => { imageUrl, logoUrl } resolver for cropped PDF assets
 * @param {string|null} [options.fontStyleOverride] - 'serif' | 'sans' | null
 * @returns {Promise<{ bytes: Uint8Array, blob: Blob, filename: string, mime: string, imageCount: number, fontName: string }>}
 */
export async function generateAcademicDocx(doc, options = {}) {
  const bilingual = Boolean(options.bilingual);
  const tgt = String(doc?.targetLang || '');
  // Latin-script text is tagged with the target language (single-language export); bilingual keeps the Vietnamese default for its source column
  docLangTag = !bilingual && LANG_TAGS[tgt] ? LANG_TAGS[tgt] : 'vi-VN';
  const getAsset = typeof options.getAsset === 'function' ? options.getAsset : (b) => ({ imageUrl: b.imageUrl || null, logoUrl: b.logoUrl || null });
  const fontName = resolveUnifiedFontName(doc, options.fontStyleOverride, options.fontNameOverride);
  const hasPdfPages = !bilingual && (doc.blocks || []).some((b) => Number(b?.pdfLayout?.page) > 0);
  const page = bilingual ? A4_LANDSCAPE : hasPdfPages ? A4_PORTRAIT_PAGED : A4_PORTRAIT;

  // 1. Collect & decode every embedded PNG/JPEG image (journal logo + all body figures)
  const mediaItems = [];
  const mediaByBlock = new Map();
  let nextDocPrId = 1;

  for (const block of doc.blocks || []) {
    const asset = getAsset(block) || {};
    if (block.type === 'masthead' && asset.logoUrl) {
      const decoded = await decodeImageDataUrl(asset.logoUrl);
      if (decoded) {
        const idx = mediaItems.length + 1;
        const item = {
          ...decoded,
          rId: `rIdImg${idx}`,
          docPrId: nextDocPrId++,
          filename: `image${idx}.${decoded.ext}`
        };
        mediaItems.push(item);
        mediaByBlock.set(`${block.id}:logo`, item);
      }
    } else if (block.type === 'figure' && asset.imageUrl) {
      const decoded = await decodeImageDataUrl(asset.imageUrl);
      if (decoded) {
        const idx = mediaItems.length + 1;
        const item = {
          ...decoded,
          rId: `rIdImg${idx}`,
          docPrId: nextDocPrId++,
          filename: `image${idx}.${decoded.ext}`
        };
        mediaItems.push(item);
        mediaByBlock.set(`${block.id}:figure`, item);
      }
    }
  }

  // 1b. Running headers (original page crops) + original footer text — single-language export only
  const hf = bilingual
    ? { headers: [], footerText: '', hasOriginalFooter: false, pageLabelPrefix: '', evenOdd: false, titlePg: false }
    : await prepareHeaderFooter(options.visualPages, mediaItems, page);

  // 2. Compile document body XML
  let bodyContentXml = '';
  if (bilingual) {
    bodyContentXml = renderBilingualBodyXml(doc, fontName, mediaByBlock, page);
  } else if (hasPdfPages) {
    bodyContentXml = renderPagedSingleBodyXml(doc, fontName, mediaByBlock, page);
    if (!bodyContentXml.trim()) {
      bodyContentXml = makeParagraph(makeTextRun(doc.title || 'Tài liệu dịch thuật', fontName, { sizePt: 12 }), {});
    }
  } else {
    const parts = [];
    const deferredCopyright = [];
    for (const block of doc.blocks || []) {
      const chunk = renderSingleBlockXml(block, fontName, mediaByBlock, page.printableTwips, page.printableEmu);
      if (!chunk) continue;
      // Keep page-1 copyright footers at end of continuous Word document so they never cut body prose mid-sentence
      if (block.type === 'copyright') {
        deferredCopyright.push(chunk);
      } else {
        parts.push(chunk);
      }
    }
    parts.push(...deferredCopyright);
    if (parts.length === 0) {
      parts.push(
        makeParagraph(makeTextRun(doc.title || 'Tài liệu dịch thuật', fontName, { sizePt: 12 }), {})
      );
    }
    bodyContentXml = parts.join('\n');
  }

  const orientAttr = bilingual ? ' w:orient="landscape"' : '';
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${bodyContentXml}
    <w:sectPr>
      ${hf.headers.map((h) => `<w:headerReference w:type="${h.type}" r:id="${h.rId}"/>`).join('\n      ')}
      <w:footerReference w:type="default" r:id="rIdFooter"/>
      ${hf.evenOdd ? '<w:footerReference w:type="even" r:id="rIdFooter"/>' : ''}
      ${hf.titlePg ? '<w:footerReference w:type="first" r:id="rIdFooter"/>' : ''}
      <w:pgSz w:w="${page.w}" w:h="${page.h}"${orientAttr}/>
      <w:pgMar w:top="${page.marginTop}" w:right="${page.marginRight}" w:bottom="${page.marginBottom}" w:left="${page.marginLeft}" w:header="${hf.headers.length ? 0 : 708}" w:footer="708" w:gutter="0"/>
      ${hf.titlePg ? '<w:titlePg/>' : ''}
    </w:sectPr>
  </w:body>
</w:document>`;

  // 3. Assemble OOXML ZIP package
  const zipEntries = [
    { name: '[Content_Types].xml', data: buildContentTypesXml(mediaItems, hf.headers), compress: true },
    { name: '_rels/.rels', data: buildRootRelsXml(), compress: true },
    { name: 'docProps/core.xml', data: buildCorePropsXml(doc.title), compress: true },
    { name: 'docProps/app.xml', data: buildAppPropsXml(), compress: true },
    { name: 'word/_rels/document.xml.rels', data: buildDocumentRelsXml(mediaItems, hf.headers), compress: true },
    { name: 'word/styles.xml', data: buildStylesXml(fontName), compress: true },
    { name: 'word/settings.xml', data: buildSettingsXml(hf.evenOdd), compress: true },
    { name: 'word/footer1.xml', data: buildFooterXml(fontName, page.printableTwips, hf.footerText, hf.hasOriginalFooter, hf.pageLabelPrefix), compress: true },
    ...hf.headers.flatMap((h) => [
      { name: `word/${h.part}`, data: h.xml, compress: true },
      { name: `word/_rels/${h.part}.rels`, data: h.relsXml, compress: true }
    ]),
    { name: 'word/document.xml', data: documentXml, compress: true }
  ];

  for (const m of mediaItems) {
    zipEntries.push({
      name: `word/media/${m.filename}`,
      data: m.bytes,
      compress: false // PNG/JPEG already compressed — store verbatim per OOXML best practice
    });
  }

  const bytes = await buildZipArchive(zipEntries);
  const safeBase = String(doc.title || 'PPP_Translate_Paper')
    .replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF _-]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 64) || 'PPP_Translate_Paper';

  const filename = bilingual ? `${safeBase}_song_ngu.docx` : `${safeBase}.docx`;
  const blob = typeof Blob !== 'undefined' ? new Blob([bytes], { type: DOCX_MIME }) : null;

  return {
    bytes,
    blob,
    filename,
    mime: DOCX_MIME,
    imageCount: mediaItems.length,
    fontName
  };
}
