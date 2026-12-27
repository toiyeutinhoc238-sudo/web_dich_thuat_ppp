/**
 * PPP Translate — True In-Place Vector PDF Translation Engine
 *
 * One engine for two hosts: the browser (public/js/pdf-export-worker.js, so an export runs on the reader's own computer and
 * the file is there almost at once) and the Node server (lib/pdf-inplace.js, the fallback). No library is imported or
 * required here: each host calls configureEngine() with its own copies of pdf-lib, fontkit, MuPDF, the fonts and the hyphenator.
 *
 * Combines:
 *   1. ArtifexSoftware/mupdf.js (MuPDF WASM): Selective text-only redaction
 *      (black_boxes=false, REDACT_IMAGE_NONE=0, REDACT_LINE_ART_NONE=0, REDACT_TEXT_REMOVE=0)
 *      -> deletes ONLY original text glyphs inside translatable bounding boxes while keeping
 *      100% of vector drawings, table borders, colored shading, logos, images, and formulas untouched!
 *   2. Hopding/pdf-lib + @pdf-lib/fontkit: Embeds subsetted Apache 2.0 Unicode TTF fonts
 *      (Tinos = Times New Roman metrics, Arimo = Arial metrics; full Vietnamese + Latin + Greek)
 *      and draws translated text at exact original PDF (x, y, w, h) coordinates with binary-search
 *      font-size & line-height fitting -> 1 original page = EXACTLY 1 translated page, 0mm shift!
 *   3. Optional Dual Bilingual Vector PDF: Original Page (Left) | Translated Page (Right).
 */

import { isRunawayTranslation } from './translation-checks.mjs';
import { areaOf, common, joinOverlapping, keepsPlace, lineSlots, outsideOf, rectOfLayout } from './text-placement.mjs';

let PDFDocument, rgb, PDFHexString, PDFName, beginText, endText, setFontAndSize, setTextMatrix, showText, pushGraphicsState, popGraphicsState, setFillingColor, concatTransformationMatrix, rectangle, clip, endPath;
let fontkit;
let deps = null;
const fontBytesCache = new Map();
let mupdfPromise = null;

/**
 * @param {{pdfLib:object, fontkit:object, loadMuPdf:()=>Promise<object>, loadFontBytes:(name:string)=>(Uint8Array|Promise<Uint8Array>), loadHyphenator:(code:string)=>(object|Promise<object>)}} d
 */
export function configureEngine(d) {
  deps = d;
  ({ PDFDocument, rgb, PDFHexString, PDFName, beginText, endText, setFontAndSize, setTextMatrix, showText, pushGraphicsState, popGraphicsState, setFillingColor, concatTransformationMatrix, rectangle, clip, endPath } = d.pdfLib);
  fontkit = d.fontkit;
}

async function getMuPdf() {
  if (!mupdfPromise) {
    mupdfPromise = Promise.resolve(deps.loadMuPdf()).catch((err) => {
      mupdfPromise = null; // a failed download must not poison every later export
      throw err;
    });
  }
  return mupdfPromise;
}

const toBytes = (data) => (data instanceof Uint8Array ? data : new Uint8Array(data));
const latin1 = (bytes) => Array.from(bytes, (c) => String.fromCharCode(c)).join('');
function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Serif or sans-serif body font of the original (MuPDF reads the font flags even when the font name is scrambled). */
async function detectBodyFontStyle(pdfBytes) {
  try {
    const mupdf = await getMuPdf();
    const d = mupdf.Document.openDocument(toBytes(pdfBytes), 'application/pdf');
    let serif = 0;
    let sans = 0;
    const pages = Math.min(3, d.countPages());
    for (let i = 0; i < pages; i++) {
      const st = d.loadPage(i).toStructuredText();
      st.walk({
        onChar(c, o, font) {
          if (!/\p{L}/u.test(c)) return;
          if (font.isMono()) return;
          if (font.isSerif()) serif++;
          else sans++;
        }
      });
    }
    if (serif + sans < 80) return null;
    return serif >= sans ? 'serif' : 'sans';
  } catch {
    return null;
  }
}

/**
 * Which bundled CJK font (lib/fonts/NotoSans{SC,TC,JP,KR}-Subset.ttf, built by scripts/build-cjk-fonts.js) the translation needs, or null for the
 * Latin fonts. Decided by the target language, and by the script the translated text really contains.
 */
function pickCjkFont(doc, options) {
  const lang = String(options.targetLang || doc?.targetLang || '').toLowerCase();
  const text = (doc?.blocks || []).map((b) => b.translated || '').join('').slice(0, 20000);
  const count = (re) => (text.match(re) || []).length;
  const kana = count(/[\u3040-\u30ff]/g), hangul = count(/[\uac00-\ud7af]/g), han = count(/[\u3400-\u9fff]/g);
  if (lang.startsWith('ko') || (hangul > 20 && hangul > han)) return 'KR';
  if (lang.startsWith('ja') || (kana > 20 && kana > han * 0.1)) return 'JP';
  if (lang === 'zh-tw' || lang === 'zh-hant' || lang === 'zh-hk') return 'TC';
  if (lang.startsWith('zh') || han > 40) return 'SC';
  return null;
}

function loadFontBytes(filename) {
  if (!fontBytesCache.has(filename)) {
    fontBytesCache.set(filename, Promise.resolve(deps.loadFontBytes(filename)).catch((err) => {
      fontBytesCache.delete(filename); // retry the download next time
      throw err;
    }));
  }
  return fontBytesCache.get(filename);
}

const CJK_CH = '\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af\u3000-\u303f\uff00-\uffef';
const CJK_TEST = new RegExp(`[${CJK_CH}]`);
const CJK_UNIT = new RegExp(`[${CJK_CH}]|[^\\s${CJK_CH}]+`, 'g');
const CJK_CLOSE = /^[，。、；：！？）」』】》〉”’．,.;:!?)\]}%]$/;
const CJK_OPEN = /^[（「『【《〈“‘([{]$/;
/** One whitespace-free chunk of Chinese/Japanese/Korean text as units a line may break between: each CJK character, each Latin/number run; closing punctuation sticks to the unit before it, opening punctuation to the one after. */
function splitCjkUnits(chunk) {
  const units = [];
  let pendingOpen = '';
  for (const u of chunk.match(CJK_UNIT) || []) {
    if (CJK_CLOSE.test(u) && units.length) units[units.length - 1] += u;
    else if (CJK_OPEN.test(u)) pendingOpen += u;
    else { units.push(pendingOpen + u); pendingOpen = ''; }
  }
  if (pendingOpen) units.push(pendingOpen);
  return units;
}

/**
 * Complex scripts (Arabic, Devanagari, Thai) need real shaping: joining forms, vowel signs and conjuncts, mark positions. pdf-lib only maps
 * characters to glyphs, so these faces shape each run with fontkit and place every glyph by hand (absolute text matrix per glyph).
 */
class ShapedFace {
  constructor(pdfFont, bytes, { rtl = false, thai = false } = {}) {
    this.pdfFont = pdfFont;
    this.fk = fontkit.create(bytes);
    this.upm = this.fk.unitsPerEm;
    this.rtl = rtl;
    this.thai = thai;
    this.shaped = true;
    this.cache = new Map();
  }
  shape(text) {
    let r = this.cache.get(text);
    if (!r) {
      const run = this.fk.layout(text);
      r = { ids: run.glyphs.map((g) => g.id), pos: run.positions, adv: run.positions.reduce((a, p) => a + p.xAdvance, 0) };
      if (this.cache.size > 4000) this.cache.clear();
      this.cache.set(text, r);
    }
    return r;
  }
  hasGlyph(cp) { return this.fk.hasGlyphForCodePoint(cp); }
  widthOfTextAtSize(text, size) { return (this.shape(text).adv * size) / this.upm; }
  encodeText() { return []; }
  draw(page, text, x, y, size, color) {
    const r = this.shape(text);
    page.setFont(this.pdfFont);
    const key = page.getFont()[1];
    const k = size / this.upm;
    const ops = [pushGraphicsState(), setFillingColor(color), beginText(), setFontAndSize(key, size)];
    let px = x;
    r.ids.forEach((id, i) => {
      const p = r.pos[i];
      ops.push(setTextMatrix(1, 0, 0, 1, px + p.xOffset * k, y + p.yOffset * k), showText(PDFHexString.of(id.toString(16).padStart(4, '0'))));
      px += p.xAdvance * k;
    });
    ops.push(endText(), popGraphicsState());
    page.pushOperators(...ops);
  }
}

const SCRIPT_DEFS = [
  { name: 'Arabic', re: /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/, rtl: true },
  { name: 'Devanagari', re: /[\u0900-\u097F]/ },
  { name: 'Thai', re: /[\u0E00-\u0E7F]/, thai: true }
];
// operators, arrows, primes and combining marks that the text faces may lack: a small maths font fills them in
const MATH_SYMBOL_RE = /[\u0300-\u036F\u2016\u2032-\u2037\u20D0-\u20FF\u2100-\u214F\u2190-\u23FF\u25A0-\u25FF\u27C0-\u27FF\u2900-\u2AFF]/;
const ARABIC_LETTER = /[\u0620-\u064A\u066E-\u06D3\u06FA-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
const charSets = new WeakMap();
function charSetOf(font) {
  if (font.shaped) return { has: (cp) => font.hasGlyph(cp) };
  let st = charSets.get(font);
  if (!st) { st = new Set(font.getCharacterSet()); charSets.set(font, st); }
  return st;
}
const hasCp = (font, cp) => { const st = charSetOf(font); return st.has(cp); };
let thaiSegmenter = null;
const splitThai = (t) => {
  try { thaiSegmenter ||= new Intl.Segmenter('th', { granularity: 'word' }); return [...thaiSegmenter.segment(t)].map((x) => x.segment); } catch { return [t]; }
};
const unitDir = (u) => (u.font.rtl && ARABIC_LETTER.test(u.text) ? 'rtl' : /[\p{L}\p{N}]/u.test(u.text) ? 'ltr' : 'n');

/** Does this word need per-script fonts or a fallback face? (false = the plain single-font path) */
function wordNeedsFaces(w, f, faces) {
  if (!faces) return false;
  if (faces.anyRe.test(w)) return true;
  if (faces.uni || faces.math) for (const ch of w) if (!hasCp(f, ch.codePointAt(0))) return true;
  return false;
}
/** A whitespace-free word as units: runs of one font each (Arabic / Devanagari / Thai face, fallback face, or the base font), Thai cut into words. */
function unitsForWord(w, style, f, faces) {
  const bold = style === 'bold' || style === 'boldItalic';
  const hasRtl = ARABIC_LETTER.test(w);
  const runs = [];
  for (let ch of w) {
    const cp = ch.codePointAt(0);
    let face = null;
    for (const sc of faces.scripts) if (sc.re.test(ch)) { face = bold ? sc.bold : sc.regular; break; }
    const prev = runs[runs.length - 1];
    // marks stay with their base letter, unless only the maths font has them (the arrow over a vector)
    if (!face && prev && /[\p{M}\u200C\u200D]/u.test(ch) && !(faces.math && /\p{M}/u.test(ch) && !hasCp(prev.font, cp) && hasCp(faces.math, cp))) face = prev.font;
    if (!face) {
      if (hasCp(f, cp) || cp < 0x20 || (!faces.uni && !faces.math)) face = f;
      else {
        const u = faces.uni && (bold ? faces.uni.bold : style === 'italic' ? faces.uni.italic : faces.uni.regular);
        face = u && hasCp(u, cp) ? u : faces.math && hasCp(faces.math, cp) ? faces.math : f;
      }
      if (hasRtl && MIRROR[ch]) ch = MIRROR[ch]; // brackets are mirrored when drawn inside right-to-left text
    }
    if (prev && prev.font === face) prev.text += ch;
    else runs.push({ font: face, text: ch });
  }
  const units = [];
  for (const run of runs) {
    const parts = run.font.thai ? splitThai(run.text) : [run.text];
    for (const p of parts) units.push({ text: p, font: run.font, glue: units.length > 0 });
  }
  for (const u of units) u.dir = unitDir(u);
  return units;
}
/** Visual (left to right) order of a line's units: right-to-left text reads from the right, Latin words and numbers keep their own order. */
function visualOrder(words) {
  const dirs = [];
  let prev = 'rtl';
  for (const w of words) {
    let d = w.dir || 'n';
    if (d === 'n') d = prev; else prev = d;
    dirs.push(d);
  }
  const idx = words.map((_, i) => i).reverse();
  for (let i = 0; i < idx.length; ) {
    if (dirs[idx[i]] === 'ltr') {
      let j = i;
      while (j < idx.length && dirs[idx[j]] === 'ltr') j++;
      const seg = idx.slice(i, j).reverse();
      for (let k = i; k < j; k++) idx[k] = seg[k - i];
      i = j;
    } else i++;
  }
  return idx;
}
// F_RGB written in maths letters, D_{R} for a letter with no Unicode script form (how the reader marks scripts, see
// pdf-layout-engine.js): set as real scripts
const MATH_SCRIPT_RE = /((?<=[\u{1D400}-\u{1D7FF}\u210E\u2032])[_^][\u{1D400}-\u{1D7FF}\u210E]{2,}|[_^]\{[^{}\s]{1,4}\})/u;
function scriptFace(font, sup) {
  const scale = 0.7;
  const rise = sup ? 0.36 : -0.14;
  return {
    shaped: true, // drawn by its own draw(), like the Arabic faces
    hasGlyph: (cp) => hasCp(font, cp),
    widthOfTextAtSize: (text, size) => font.widthOfTextAtSize(text, size * scale),
    draw: (page, text, x, y, size, color) => drawWord(page, { text, font }, x, y + size * rise, size * scale, color)
  };
}
function drawWord(page, word, x, y, size, color) {
  if (word.font.shaped) { word.font.draw(page, word.text, x, y, size, color); return; }
  page.drawText(word.text, { x, y, size, font: word.font, color });
  if (word.font.fauxBold) page.drawText(word.text, { x: x + size * 0.028, y, size, font: word.font, color });
}

const SKIP_BLOCK_TYPES = new Set(['figure', 'math', 'masthead', 'authors', 'pagenote', 'table']);

function isTranslatableTableInPlace(block) {
  if (!block || block.type !== 'table') return false;
  const l = block.pdfLayout;
  if (!l || !Number(l.page) || !(Number(l.wPct) > 2) || !(Number(l.hPct) > 1)) return false;
  const src = block.source;
  const trg = block.translated;
  if (!trg || !Array.isArray(trg.headers) || trg.headers.length === 0) return false;
  if (!src || !Array.isArray(src.headers)) return true;
  return JSON.stringify(trg) !== JSON.stringify(src);
}

function isTranslatableInPlace(block) {
  if (!block || SKIP_BLOCK_TYPES.has(block.type)) return false;
  const l = block.pdfLayout;
  if (!l || !Number(l.page) || !(Number(l.wPct) > 0.5) || !(Number(l.hPct) > 0.3)) return false;
  const src = typeof block.source === 'string' ? block.source.trim() : '';
  const trg = typeof block.translated === 'string' ? block.translated.trim() : '';
  if (!trg || trg === src) return false;
  // a saved document may hold an answer many times longer than its source (a model wrote other paragraphs into a fragment):
  // when its box could not hold it even in 6 pt type it would run over the page, so the original stays. What the user typed
  // is theirs to place. (The page is taken as A4: only the order of magnitude matters.)
  const room = ((Number(l.wPct) / 100) * 595 * (Number(l.hPct) / 100) * 842) / 18;
  if (!block.edited && trg.length > room && isRunawayTranslation(src, trg)) return false;
  return true;
}

function decodeDataUrlToBytes(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:image\/(png|jpe?g);base64,([\s\S]+)$/i);
  if (!m) return null;
  return { kind: m[1].toLowerCase() === 'png' ? 'png' : 'jpg', bytes: base64ToBytes(m[2]) };
}

function isNumericCellStr(val) {
  const s = String(val || '').trim();
  return /^[-+]?\d+(?:[.,]\d+)?%?(?:\s*[–-]\s*\d+(?:[.,]\d+)?%?)?$/.test(s) || /^n\s*=\s*\d+$/i.test(s);
}

/**
 * Draw a translated native table cleanly inside its exact original PDF (x, yTop, w, h) bounding box.
 * Because MuPDF redacted ONLY the text (keeping original vector table grid & shaded headers),
 * this fits every translated header & cell right into the preserved table frame!
 */
function drawTranslatedTableInBox(page, blk, { x, yTop, w, h, fontRegular, fontBold, drawFallbackGrid, pageW = 0, pageH = 0, faces = null }) {
  const tbl = blk.translated || blk.source;
  const headers = Array.isArray(tbl?.headers) ? tbl.headers : [];
  const rows = Array.isArray(tbl?.rows) ? tbl.rows : [];
  const colCount = Math.max(headers.length, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 1);
  const allRows = [headers, ...rows];
  const rowCount = allRows.length;
  if (rowCount === 0 || colCount === 0) return;

  // Estimate proportional column widths from average/max cell string length
  const colWeights = Array.from({ length: colCount }, (_, c) => {
    let maxLen = 4;
    for (const r of allRows) {
      const len = String((r && r[c]) ?? '').trim().length;
      if (len > maxLen) maxLen = len;
    }
    return Math.min(48, Math.max(6, maxLen));
  });
  const totalWeight = colWeights.reduce((a, b) => a + b, 0) || colCount;
  // the table's real rules (stored at extraction): each translated cell is drawn inside its own original cell
  const grid = blk.tableGrid && pageW && pageH && blk.tableGrid.cols?.length === colCount + 1 && blk.tableGrid.rows?.length === rowCount + 1 ? blk.tableGrid : null;
  const colWidths = grid
    ? grid.cols.slice(1).map((v, i) => Math.max(8, ((v - grid.cols[i]) / 100) * pageW))
    : colWeights.map((wt) => Math.max(20, (w * wt) / totalWeight));
  const widthSum = colWidths.reduce((a, b) => a + b, 0);
  const scaleW = w / widthSum;
  for (let c = 0; c < colCount; c++) colWidths[c] *= scaleW;

  const centeredCols = Array.from({ length: colCount }, (_, c) => {
    if (!rows.length) return false;
    const numCount = rows.filter((r) => isNumericCellStr(r?.[c])).length;
    return numCount >= Math.ceil(rows.length * 0.65);
  });

  // Allocate row heights proportionally to max text density per row inside total table height `h`
  const rowWeights = allRows.map((r, rIdx) => {
    let maxLinesEst = 1;
    for (let c = 0; c < colCount; c++) {
      const len = String(r?.[c] ?? '').trim().length;
      const charsPerLine = Math.max(6, Math.floor(colWidths[c] / 4.4));
      maxLinesEst = Math.max(maxLinesEst, Math.ceil(len / charsPerLine));
    }
    return (rIdx === 0 ? 1.15 : 1) * Math.min(4, maxLinesEst);
  });
  const rowWeightSum = rowWeights.reduce((a, b) => a + b, 0) || rowCount;
  const rowHeights = grid
    ? grid.rows.slice(1).map((v, i) => Math.max(6, ((v - grid.rows[i]) / 100) * pageH))
    : rowWeights.map((rw) => (h * rw) / rowWeightSum);

  if (drawFallbackGrid) {
    page.drawRectangle({ x, y: yTop - h, width: w, height: h, color: rgb(1, 1, 1), borderColor: rgb(0.55, 0.6, 0.68), borderWidth: 0.5 });
  }

  let curY = yTop;
  for (let rIdx = 0; rIdx < rowCount; rIdx++) {
    const rh = rowHeights[rIdx];
    const isHdr = rIdx === 0;
    const font = isHdr ? fontBold : fontRegular;
    const color = isHdr ? rgb(0.06, 0.09, 0.16) : rgb(0.1, 0.12, 0.17);
    if (drawFallbackGrid && isHdr) {
      page.drawRectangle({ x, y: curY - rh, width: w, height: rh, color: rgb(0.94, 0.96, 0.98) });
    }
    if (drawFallbackGrid && rIdx > 0) {
      page.drawLine({ start: { x, y: curY }, end: { x: x + w, y: curY }, thickness: 0.35, color: rgb(0.75, 0.79, 0.85) });
    }

    let curX = x;
    for (let c = 0; c < colCount; c++) {
      const cw = colWidths[c];
      const cellRaw = String(allRows[rIdx]?.[c] ?? '').replace(/\s+/g, ' ').trim();
      if (cellRaw) {
        const text = sanitizeForFont(cleanTextForVectorPdf({ type: 'paragraph', translated: cellRaw }), font);
        if (text.trim()) {
          const padX = Math.min(3, cw * 0.06);
          const padY = Math.min(2, rh * 0.1);
          const innerW = Math.max(10, cw - padX * 2);
          const innerH = Math.max(6, rh - padY * 2);
          const ideal = Math.min(isHdr ? 8.8 : 8.4, Math.max(6, innerH * 0.68));
          // (the helper was renamed to the styled-text version in ab22bb8; the table cells were left calling the old name)
          const styled = parseStyledParagraphs(text, isHdr ? 'bold' : 'regular', { regular: fontRegular, bold: fontBold, italic: fontRegular, faces });
          const fitted = styled.length
            ? fitStyledTextInBox(styled, font, innerW, innerH, ideal, Math.max(5.2, ideal * 0.62), 0)
            : { wrapped: [], fontSize: ideal, step: ideal, totalH: 0 };
          const align = isHdr || centeredCols[c] ? 'center' : 'left';
          const blockTop = curY - padY - Math.max(0, (innerH - fitted.totalH) * 0.5);
          const asc = fitted.fontSize * 0.82;
          for (let li = 0; li < fitted.wrapped.length; li++) {
            const by = blockTop - asc - li * fitted.step;
            if (by < curY - rh + 1) break;
            drawAlignedLine(page, fitted.wrapped[li], {
              x: curX + padX,
              y: by,
              boxW: innerW,
              font,
              fontSize: fitted.fontSize,
              color,
              align,
              indentPx: 0
            });
          }
        }
      }
      curX += cw;
    }
    curY -= rh;
  }
}

const LATEX_MAP = [
  [/\\alpha\b/g, 'α'], [/\\beta\b/g, 'β'], [/\\gamma\b/g, 'γ'], [/\\delta\b/g, 'δ'],
  [/\\epsilon\b/g, 'ε'], [/\\theta\b/g, 'θ'], [/\\lambda\b/g, 'λ'], [/\\mu\b/g, 'μ'],
  [/\\pi\b/g, 'π'], [/\\sigma\b/g, 'σ'], [/\\tau\b/g, 'τ'], [/\\phi\b/g, 'φ'],
  [/\\omega\b/g, 'ω'], [/\\Delta\b/g, 'Δ'], [/\\Sigma\b/g, 'Σ'], [/\\Omega\b/g, 'Ω'],
  [/\\leq?\b/g, '≤'], [/\\geq?\b/g, '≥'], [/\\neq?\b/g, '≠'], [/\\approx\b/g, '≈'],
  [/\\times\b/g, '×'], [/\\pm\b/g, '±'], [/\\infty\b/g, '∞'], [/\\rightarrow\b/g, '→'],
  [/\\leftarrow\b/g, '←'], [/\\cdot\b/g, '·'], [/\\sim\b/g, '~'], [/\\circ\b/g, '°']
];

function cleanTextForVectorPdf(block) {
  let s = String(block.translated || block.source || '');
  // Strip unencodable control chars, replacement glyphs (U+FFFD), and Private Use Area symbols so pdf-lib never throws
  s = s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFD\uE000-\uF8FF]/g, '');
  // Preserve inline ***bold italic***, **bold**, *italic* while normalizing LaTeX emphasis commands
  s = s
    .replace(/\$\$([\s\S]+?)\$\$/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^}]*)\}/g, '$1')
    .replace(/\\mathbf\{([^}]*)\}/g, '**$1**')
    .replace(/\\textbf\{([^}]*)\}/g, '**$1**')
    .replace(/\\emph\{([^}]*)\}/g, '*$1*')
    .replace(/\\textit\{([^}]*)\}/g, '*$1*');
  for (const [re, rep] of LATEX_MAP) s = s.replace(re, rep);
  s = s.replace(/\s+\n/g, '\n').replace(/\n\s+/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();

  if (block.type === 'bullet' && !/^[•\-–—▪▫]/.test(s.replace(/^\*{1,3}/, ''))) {
    s = `• ${s}`;
  } else if (block.type === 'reference' && block.refNumber) {
    const rn = String(block.refNumber).trim();
    if (!s.replace(/^\*{1,3}/, '').startsWith(rn)) s = `${rn} ${s}`;
  } else if (block.type === 'section-tag') {
    s = s.replace(/^\|\s*/, '').trim();
  }
  return s;
}

/** Ensure every character in `text` is encodable by the embedded TTF font (prevents pdf-lib encoding crashes). */
function sanitizeForFont(text, font) {
  const normalized = String(text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u2010|\u2011|\u2012/g, '-')
    // Unicode mathematical letters (𝑁 𝑝 𝑡 …) are not in the text fonts and would print as blanks: use their plain letters
    .replace(/[\u{1D400}-\u{1D7FF}]/gu, (c) => c.normalize('NFKC'))
    .normalize('NFC') // y + combining hat: one letter, which the font draws with the hat in place
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl');

  try {
    font.encodeText(normalized);
    return normalized;
  } catch {
    let out = '';
    for (const ch of normalized) {
      if (ch === '\n' || ch === '\r' || ch === ' ') {
        out += ch;
        continue;
      }
      try {
        font.encodeText(ch);
        out += ch;
      } catch {
        // Unicode math letters (𝑁 𝑝 𝑡 …) have no glyph in the text fonts: their plain-letter form (NFKC) is the readable fallback
        const plain = ch.normalize('NFKC');
        let ok = false;
        if (plain !== ch) {
          try {
            font.encodeText(plain);
            out += plain;
            ok = true;
          } catch {
            /* fall through */
          }
        }
        if (ok) continue;
        // Map common special symbols gracefully; drop unencodable glyphs cleanly
        if (ch === '✉') out += ' ';
        else if (/[•●▪■◆▸►]/.test(ch)) out += '-';
        else out += ' ';
      }
    }
    return out.replace(/[ \t]{2,}/g, ' ');
  }
}

function rectsOverlap(a, b) {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

/** Wrap text cleanly inside `maxWidth` at `fontSize`, breaking long URLs/tokens safely. */
/** Cut a token that is wider than the box (URL, DOI, long identifier) into chunks that fit, preferring to break after / - . _ ? & = , ; */
function breakLongToken(token, widthOf, avail, firstAvail = avail) {
  const chunks = [];
  let chunk = '';
  let lastOpp = -1;
  let limit = firstAvail;
  for (const ch of token) {
    if (chunk && widthOf(chunk + ch) > limit) {
      let cut = chunk.length;
      if (lastOpp >= Math.floor(chunk.length * 0.4)) cut = lastOpp + 1;
      chunks.push(chunk.slice(0, cut));
      chunk = chunk.slice(cut);
      lastOpp = -1;
      for (let i = 0; i < chunk.length; i++) if (/[\/\-._?&=,;]/.test(chunk[i])) lastOpp = i;
      limit = avail;
    }
    chunk += ch;
    if (/[\/\-._?&=,;]/.test(ch)) lastOpp = chunk.length - 1;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

function wrapTextToWidth(text, font, fontSize, maxWidth, firstLineIndent = 0) {
  const safeMax = Math.max(fontSize * 2, maxWidth);
  const paragraphs = String(text || '').split('\n');
  const lines = [];

  for (let pi = 0; pi < paragraphs.length; pi++) {
    const para = paragraphs[pi].trim();
    if (!para) continue;
    const words = para.split(/\s+/);
    let current = '';
    let isFirst = pi === 0 && firstLineIndent > 0;

    for (const rawWord of words) {
      const avail = isFirst ? Math.max(fontSize * 2, safeMax - firstLineIndent) : safeMax;
      if (font.widthOfTextAtSize(rawWord, fontSize) > avail) {
        // a token wider than the whole box: finish the current line, then cut the token itself
        if (current) {
          lines.push({ text: current, indented: isFirst, isParaEnd: false });
          isFirst = false;
          current = '';
        }
        const parts = breakLongToken(rawWord, (t) => font.widthOfTextAtSize(t, fontSize), safeMax);
        for (let k = 0; k < parts.length - 1; k++) lines.push({ text: parts[k], indented: false, isParaEnd: false });
        current = parts[parts.length - 1] || '';
        continue;
      }
      const candidate = current ? `${current} ${rawWord}` : rawWord;
      const w = font.widthOfTextAtSize(candidate, fontSize);
      if (w <= avail) {
        current = candidate;
      } else if (!current) {
        // Single long token (e.g., DOI or URL): break by character cleanly
        let chunk = '';
        for (const ch of rawWord) {
          if (chunk && font.widthOfTextAtSize(chunk + ch, fontSize) > avail) {
            lines.push({ text: chunk, indented: isFirst, isParaEnd: false });
            isFirst = false;
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        lines.push({ text: current, indented: isFirst, isParaEnd: false });
        isFirst = false;
        current = rawWord;
      }
    }
    if (current) {
      lines.push({ text: current, indented: isFirst, isParaEnd: true });
    }
  }
  return lines;
}

/**
 * Parse inline ***bold italic***, **bold**, *italic*, and regular spans into word tokens
 * bound to their exact embedded TTF font (fontBold / fontItalic / fontRegular).
 */
function parseStyledParagraphs(rawText, baseStyle, fonts) {
  const pickFont = (style) => {
    if (style === 'bold' || style === 'boldItalic') return fonts.bold;
    if (style === 'italic') return fonts.italic;
    return fonts.regular;
  };
  const emphasisRe = /(\*\*\*(?=\S)[^*\n]*?\S\*\*\*|\*\*(?=\S)[^*\n]*?\S\*\*|(?<![*\w])\*(?=[^\s*])[^*\n]*?[^\s*]\*(?![*\w]))/g;
  const paragraphs = [];

  for (const rawPara of String(rawText || '').split('\n')) {
    const para = rawPara.trim();
    if (!para) continue;
    const words = [];
    let last = 0;
    let m;
    emphasisRe.lastIndex = 0;

    let prevRaw = '';
    const pushSegmentWords = (segText, style, script) => {
      if (!script) {
        const parts = segText.split(MATH_SCRIPT_RE); // text, script, text, …
        if (parts.length > 1) {
          parts.forEach((part, i) => {
            if (!part) return;
            if (i % 2) pushSegmentWords(part.slice(1).replace(/^\{|\}$/g, ''), style, part[0] === '^' ? 'sup' : 'sub');
            else pushSegmentWords(part, style);
          });
          return;
        }
      }
      const base = pickFont(style);
      const clean = sanitizeForFont(segText, base);
      const f = script ? scriptFace(base, script === 'sup') : base;
      // "(*Gallahue*, 2012)": a style change inside a word-less gap must not open a space between the parts
      const touchesPrev = words.length > 0 && /\S$/.test(prevRaw) && /^\S/.test(segText);
      prevRaw = segText;
      const firstAt = words.length;
      try {
      for (const w of clean.split(/\s+/).filter(Boolean)) {
        if (CJK_TEST.test(w)) {
          // no spaces in CJK text: the line may break between units, and the units are drawn without a gap
          splitCjkUnits(w).forEach((u, k) => words.push({ text: u, font: f, glue: k > 0 }));
        } else if (wordNeedsFaces(w, f, fonts.faces)) {
          words.push(...unitsForWord(w, style, f, fonts.faces));
        } else {
          words.push({ text: w, font: f });
        }
      }
      } finally {
        if (touchesPrev && words.length > firstAt) {
          const w0 = words[firstAt];
          w0.glue = true;
          if (!CJK_TEST.test(w0.text) && !CJK_TEST.test(words[firstAt - 1].text)) w0.nobreak = true; // never wrap between "(" and the italic name
        }
      }
    };

    while ((m = emphasisRe.exec(para)) !== null) {
      if (m.index > last) pushSegmentWords(para.slice(last, m.index), baseStyle);
      const tok = m[0];
      if (tok.startsWith('***') && tok.endsWith('***')) {
        pushSegmentWords(tok.slice(3, -3), 'boldItalic');
      } else if (tok.startsWith('**') && tok.endsWith('**')) {
        pushSegmentWords(tok.slice(2, -2), 'bold');
      } else if (tok.startsWith('*') && tok.endsWith('*')) {
        pushSegmentWords(tok.slice(1, -1), 'italic');
      } else {
        pushSegmentWords(tok, baseStyle);
      }
      last = emphasisRe.lastIndex;
    }
    if (last < para.length) pushSegmentWords(para.slice(last), baseStyle);
    if (words.length) {
      for (const w of words) if (!w.dir) w.dir = unitDir(w);
      const nR = words.filter((w) => w.dir === 'rtl').length, nL = words.filter((w) => w.dir === 'ltr').length;
      words.rtl = nR > 0 && nR >= nL; // paragraph direction: mostly Arabic-script words
      if (words.rtl) {
        // sentence punctuation after a Latin word / number belongs to the right-to-left text: it sits on the far side of that word
        for (let i = 0; i < words.length; i++) {
          const w = words[i];
          const m = w.dir === 'ltr' && !w.font.rtl ? /^(.*?[\p{L}\p{N}%\]\)])([.,;:!?]+)$/u.exec(w.text) : null;
          if (m) {
            words.splice(i, 1, { text: m[1], font: w.font, glue: w.glue, dir: 'ltr' }, { text: m[2], font: w.font, glue: true, dir: 'rtl' });
            i++;
          }
        }
      }
      paragraphs.push(words);
    }
  }
  return paragraphs;
}

// Hyphenation (Liang patterns from the `hyphen` package, ISC): body text breaks long words at syllables instead of leaving short ragged lines
const HYPH_MODULES = { en: 'en-us', de: 'de', fr: 'fr', es: 'es', it: 'it', pt: 'pt', ru: 'ru', id: 'id', tr: 'tr', el: 'el-monoton' };
const hyphCache = new Map();
let activeHyphenator = null; // set only while the (synchronous) block planning runs
async function makeHyphenator(lang) {
  const code = HYPH_MODULES[String(lang || '').toLowerCase().split(/[-_]/)[0]];
  if (!code) return null;
  try {
    const { hyphenateSync } = await deps.loadHyphenator(code);
    const fn = (word) => {
      let parts = hyphCache.get(code + word);
      if (!parts) {
        parts = hyphenateSync(word, { hyphenChar: '\u00AD', minWordLength: 6 }).split('\u00AD');
        hyphCache.set(code + word, parts);
      }
      return parts;
    };
    fn.capitalNouns = code.startsWith('de');
    return fn;
  } catch {
    return null;
  }
}
const HYPH_CORE_RE = /^([^\p{L}]*)(\p{L}{6,})([^\p{L}]*)$/u;
/** Splits `tok` so that its first part plus a hyphen fits `room`; null when no syllable boundary fits. */
function hyphenateToken(tok, room, fontSize) {
  if (!activeHyphenator || tok.glue || tok.nobreak || tok.dir === 'rtl' || tok.font?.rtl || tok.font instanceof ShapedFace) return null;
  const m = HYPH_CORE_RE.exec(tok.text);
  // numbers, URLs, acronyms and (outside German, where every noun is capitalised) capitalised words such as names are never split
  if (!m || (/^\p{Lu}/u.test(m[2]) && (m[2] === m[2].toUpperCase() || !activeHyphenator.capitalNouns))) return null;
  const [, lead, core, trail] = m;
  const parts = activeHyphenator(core);
  if (parts.length < 2) return null;
  let head = lead;
  let best = -1;
  for (let k = 0; k < parts.length - 1; k++) {
    head += parts[k];
    const letters = head.length - lead.length;
    const restLen = core.length - (head.length - lead.length);
    if (letters < 2 || restLen < 3) continue;
    if (tok.font.widthOfTextAtSize(head + '-', fontSize) <= room) best = head.length;
    else break;
  }
  if (best < 0) return null;
  const whole = lead + core + trail;
  return { head: { ...tok, text: whole.slice(0, best) + '-' }, tail: { ...tok, text: whole.slice(best), glue: false } };
}

/** Wrap inline-styled word tokens cleanly inside `maxWidth` at `fontSize`, preserving per-word font metrics. */
function wrapStyledParagraphsToWidth(styledParagraphs, baseFont, fontSize, maxWidth, firstLineIndent = 0) {
  const spaceW = baseFont.widthOfTextAtSize(' ', fontSize);
  const lines = [];
  // one width for every line, or { at(line), full } where lines go around something else on the page
  const widthAt = typeof maxWidth === 'number' ? () => maxWidth : maxWidth.at;
  const full = typeof maxWidth === 'number' ? maxWidth : maxWidth.full;
  const lineMax = () => Math.max(fontSize * 2, widthAt(lines.length));
  // a word that does not fit the narrow room beside something else starts lower down (lines past the last slot are full)
  const skipNarrow = (need) => {
    while (lineMax() < Math.min(need, full) - 0.01) lines.push({ words: [], indented: false, isParaEnd: false });
  };

  for (let pi = 0; pi < styledParagraphs.length; pi++) {
    const words = styledParagraphs[pi];
    const firstLine = lines.length;
    let current = [];
    let currentW = 0;
    let isFirst = pi === 0 && firstLineIndent > 0;
    let hyphRun = 0; // consecutive lines already ending in a hyphen (at most two)

    for (const tok of words) {
      const wWidth = tok.font.widthOfTextAtSize(tok.text, fontSize);
      if (!current.length) skipNarrow(wWidth + (isFirst ? firstLineIndent : 0));
      let safeMax = lineMax();
      let avail = isFirst ? Math.max(fontSize * 2, safeMax - firstLineIndent) : safeMax;
      if (wWidth > avail) {
        if (current.length) {
          lines.push({ words: current, indented: isFirst, isParaEnd: false });
          isFirst = false;
          current = [];
          currentW = 0;
          skipNarrow(wWidth);
          safeMax = lineMax();
          avail = safeMax;
          if (wWidth <= avail) {
            current = [tok];
            currentW = wWidth;
            continue;
          }
        }
        const parts = breakLongToken(tok.text, (t) => tok.font.widthOfTextAtSize(t, fontSize), safeMax);
        for (let k = 0; k < parts.length - 1; k++) lines.push({ words: [{ text: parts[k], font: tok.font }], indented: false, isParaEnd: false });
        const last = parts[parts.length - 1] || '';
        current = last ? [{ text: last, font: tok.font }] : [];
        currentW = last ? tok.font.widthOfTextAtSize(last, fontSize) : 0;
        continue;
      }
      const nextW = current.length ? currentW + (tok.glue ? 0 : spaceW) + wWidth : wWidth;
      if (nextW <= avail) {
        current.push(tok);
        currentW = nextW;
      } else if (!current.length) {
        // Single long token (e.g., DOI or URL): break by character cleanly
        let chunk = '';
        for (const ch of tok.text) {
          if (chunk && tok.font.widthOfTextAtSize(chunk + ch, fontSize) > avail) {
            lines.push({ words: [{ text: chunk, font: tok.font }], indented: isFirst, isParaEnd: false });
            isFirst = false;
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        if (chunk) {
          current = [{ text: chunk, font: tok.font }];
          currentW = tok.font.widthOfTextAtSize(chunk, fontSize);
        }
      } else {
        const hy = styledParagraphs.hyphenate && hyphRun < 2 ? hyphenateToken(tok, avail - currentW - spaceW, fontSize) : null;
        if (hy) {
          current.push(hy.head);
          lines.push({ words: current, indented: isFirst, isParaEnd: false });
          isFirst = false;
          current = [hy.tail];
          currentW = hy.tail.font.widthOfTextAtSize(hy.tail.text, fontSize);
          hyphRun++;
          continue;
        }
        hyphRun = 0;
        let carry = [];
        if (tok.nobreak) {
          let i = current.length - 1;
          while (i > 0 && current[i].nobreak) i--;
          if (i > 0) carry = current.splice(i);
        }
        lines.push({ words: current, indented: isFirst, isParaEnd: false });
        isFirst = false;
        current = [...carry, tok];
        currentW = 0;
        current.forEach((w, k) => { currentW += w.font.widthOfTextAtSize(w.text, fontSize) + (k && !w.glue ? spaceW : 0); });
        skipNarrow(currentW);
      }
    }
    if (current.length) {
      lines.push({ words: current, indented: isFirst, isParaEnd: true });
    }
    if (words.rtl) for (let k = firstLine; k < lines.length; k++) lines[k].rtl = true;
  }
  return lines;
}

/**
 * Binary-search the largest clean font size & line-height ratio so styled wrapped text fits strictly inside (boxW, maxH).
 */
function fitStyledTextInBox(styledParagraphs, baseFont, boxW, maxH, idealSize, minSize, firstLineIndent = 0, preferredLh = 0, slotsAt = null) {
  // slotsAt(size, step): the places left for the lines where something else reaches into the box (text-placement.mjs)
  const measure = (size, lhRatio) => {
    const step = size * lhRatio;
    const slots = slotsAt ? slotsAt(size, step) : null;
    const wrapped = wrapStyledParagraphsToWidth(
      styledParagraphs,
      baseFont,
      size,
      slots ? { at: (i) => (slots[i] ? slots[i].w : boxW), full: boxW } : boxW,
      firstLineIndent > 0 ? Math.min(firstLineIndent, boxW * 0.12) : 0
    );
    const totalH = wrapped.length > 0 ? (wrapped.length - 1) * step + size * 1.05 : 0;
    const fits = slots ? wrapped.length <= slots.length : totalH <= maxH + 0.5;
    return { wrapped, step, totalH, slots, fits };
  };

  // the original's own line pitch first (same rhythm as the source page), then the compact fallbacks
  if (preferredLh >= 1.12) {
    const pref = measure(idealSize, Math.min(2.2, preferredLh));
    if (pref.fits) return { fontSize: idealSize, lhRatio: Math.min(2.2, preferredLh), ...pref };
  }
  const ideal = measure(idealSize, 1.2);
  if (ideal.fits) return { fontSize: idealSize, lhRatio: 1.2, ...ideal };

  const tightIdeal = measure(idealSize, 1.12);
  if (tightIdeal.fits) return { fontSize: idealSize, lhRatio: 1.12, ...tightIdeal };

  let lo = minSize;
  let hi = idealSize;
  let best = null;
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    const lh = mid >= idealSize * 0.85 ? 1.14 : 1.09;
    const res = measure(mid, lh);
    if (res.fits) {
      best = { fontSize: mid, lhRatio: lh, ...res };
      lo = mid;
    } else {
      hi = mid;
    }
  }
  if (best) return best;

  // still too long: smaller type keeps every word without running over what is printed below
  const floorSize = Math.max(4.8, minSize * 0.72);
  for (const [size, lh] of [[floorSize, 1.05], [4.2, 1.02], [3.5, 1], [2.8, 1]]) {
    const res = measure(size, lh);
    if (res.fits) return { fontSize: size, lhRatio: lh, ...res };
  }
  // no room at all beside what is there: the whole box, as if nothing else reached into it
  if (slotsAt) return fitStyledTextInBox(styledParagraphs, baseFont, boxW, maxH, idealSize, minSize, firstLineIndent, preferredLh);
  return { fontSize: floorSize, lhRatio: 1.05, ...measure(floorSize, 1.05) };
}

/**
 * Draw a justified or aligned line with mixed per-word bold / italic / regular fonts cleanly in pdf-lib.
 */
function drawAlignedLine(page, lineObj, { x, y, boxW, font, fontSize, color, align, indentPx }) {
  const logical = lineObj.words || [];
  if (!logical.length) return;
  const rtl = Boolean(lineObj.rtl);
  const order = rtl ? visualOrder(logical) : logical.map((_, i) => i);
  const words = order.map((i) => logical[i]);
  // does a word touch the next one without a gap? (units of one CJK/Thai/mixed-script word)
  const joins = order.slice(1).map((ib, k) => { const ia = order[k]; return ib === ia + 1 ? Boolean(logical[ib].glue) : ia === ib + 1 ? Boolean(logical[ia].glue) : false; });
  const xStart = x + (lineObj.indented && !rtl ? indentPx : 0);
  const availW = boxW - (lineObj.indented && !rtl ? indentPx : 0);
  const baseSpace = font.widthOfTextAtSize(' ', fontSize);
  const wordWidths = words.map((w) => w.font.widthOfTextAtSize(w.text, fontSize));
  const totalWordsW = wordWidths.reduce((s, v) => s + v, 0);
  const gaps = joins.filter((j) => !j).length; // glued units touch: only real word boundaries get a space
  const naturalW = totalWordsW + gaps * baseSpace;

  let curX = xStart;
  let gap = baseSpace;
  let glueShare = 0; // CJK justification: spread the slack over every character boundary
  let justified = false;
  let justifiedThaiMix = false;

  if (align === 'center') {
    curX = x + Math.max(0, (boxW - naturalW) / 2);
  } else if (align === 'justify' && !lineObj.isParaEnd && gaps * 3 <= words.length - 1 && words.length >= 4) { // (mostly glued units: CJK, Thai)
    const share = (availW - totalWordsW - gaps * baseSpace) / (words.length - 1);
    if (share >= 0 && share <= fontSize * 0.5) { glueShare = share; justified = true; }
  } else if (align === 'justify' && !lineObj.isParaEnd && gaps >= 1 && words.some((w) => w.font.thai) && joins.filter(Boolean).length >= 2) {
    // Thai: phrases are separated by real spaces, words inside a phrase touch. Spread the slack over both, mostly over the word joins,
    // so a line is not left with wide holes at the few spaces and no air between the words
    const slack = availW - totalWordsW - gaps * baseSpace;
    const joinCount = joins.filter(Boolean).length;
    const g = Math.min(Math.max(0, slack * 0.55) / joinCount, fontSize * 0.14);
    const extraGap = (availW - totalWordsW - g * joinCount) / gaps;
    if (slack >= 0 && extraGap >= baseSpace * 0.65 && extraGap <= baseSpace * 2.6) {
      glueShare = g;
      gap = extraGap;
      justified = true;
      justifiedThaiMix = true;
    }
  } else if (align === 'justify' && !lineObj.isParaEnd && gaps >= 2) {
    const extraGap = (availW - totalWordsW) / gaps;
    if (extraGap >= baseSpace * 0.65 && extraGap <= baseSpace * 2.6) {
      gap = extraGap;
      justified = true;
    }
  }
  if (rtl && align !== 'center' && !justified) curX = x + boxW - naturalW; // right-to-left text sits against the right edge

  for (let i = 0; i < words.length; i++) {
    drawWord(page, words[i], curX, y, fontSize, color);
    curX += wordWidths[i] + (joins[i] ? glueShare : gap + (justifiedThaiMix ? 0 : glueShare));
  }
}

/**
 * Stage 1: Use MuPDF WASM to perform true vector text-only redaction on the original PDF.
 * Removes ONLY the source text glyphs inside translatable block bboxes while leaving all
 * vector lines, table borders, shaded boxes, images, logos, and equations 100% intact.
 */
/**
 * Opens the source with MuPDF (lenient: repairs a missing header/xref) and, when it is encrypted, saves an unencrypted copy so pdf-lib and
 * the redaction read real streams. A file that needs a password to open is refused with a clear message.
 */
async function prepareSourcePdf(bytes, headerOk) {
  let mupdf;
  try {
    mupdf = await getMuPdf();
  } catch {
    return bytes;
  }
  let doc;
  try {
    doc = mupdf.Document.openDocument(toBytes(bytes), 'application/pdf');
  } catch {
    return bytes; // later stages report it
  }
  if (doc.needsPassword() && !doc.authenticatePassword('')) {
    throw Object.assign(new Error('File PDF này có mật khẩu mở nên không thể xuất in-place. Hãy bỏ mật khẩu rồi tải lên lại.'), { statusCode: 422 });
  }
  const pdf = doc.asPDF();
  if (!pdf) return bytes;
  const encrypted = Boolean(pdf.getTrailer().get('Encrypt')?.isIndirect?.() || pdf.getTrailer().get('Encrypt')?.isDictionary?.());
  if (!encrypted && headerOk) return bytes;
  try {
    return new Uint8Array(pdf.saveToBuffer('decrypt,compress').asUint8Array());
  } catch {
    return bytes;
  }
}

async function redactSourceTextWithMuPdf(pdfBytes, blocksByPage, protectedByPage, extraViewRotationOf = () => 0) {
  const mupdf = await getMuPdf();
  const doc = mupdf.Document.openDocument(toBytes(pdfBytes), 'application/pdf').asPDF();
  const pageCount = doc.countPages();

  for (let pNum = 1; pNum <= pageCount; pNum++) {
    const blocks = blocksByPage.get(pNum);
    if (!blocks || blocks.length === 0) continue;

    const page = doc.loadPage(pNum - 1);
    const bounds = page.getBounds(); // [x0, y0, x1, y1]
    const bx0 = bounds[0];
    const by0 = bounds[1];
    const pw = bounds[2] - bounds[0];
    const ph = bounds[3] - bounds[1];

    // a page that was read from the side (landscape table on a portrait page): its block boxes are percentages of the turned view, so map them back onto the page frame
    const extra = extraViewRotationOf(pNum);
    const frameRect = (l) => {
      const fx0 = l.xPct / 100;
      const fx1 = (l.xPct + l.wPct) / 100;
      const fy0 = l.yPct / 100;
      const fy1 = (l.yPct + l.hPct) / 100;
      if (extra === 90) return [bx0 + fy0 * pw, by0 + (1 - fx1) * ph, bx0 + fy1 * pw, by0 + (1 - fx0) * ph];
      if (extra === 270) return [bx0 + (1 - fy1) * pw, by0 + fx0 * ph, bx0 + (1 - fy0) * pw, by0 + fx1 * ph];
      if (extra === 180) return [bx0 + (1 - fx1) * pw, by0 + (1 - fy1) * ph, bx0 + (1 - fx0) * pw, by0 + (1 - fy0) * ph];
      return [bx0 + fx0 * pw, by0 + fy0 * ph, bx0 + fx1 * pw, by0 + fy1 * ph];
    };

    const protectedRects = (protectedByPage.get(pNum) || []).map((b) => frameRect(b.pdfLayout));

    let added = 0;
    for (const blk of blocks) {
      const l = blk.pdfLayout;
      const fr = frameRect(l);
      let rx0 = fr[0] - 0.8;
      let ry0 = fr[1] - 0.8;
      let rx1 = fr[2] + 0.8;
      let ry1 = fr[3] + 0.8;

      rx0 = Math.max(bx0, rx0);
      ry0 = Math.max(by0, ry0);
      rx1 = Math.min(bounds[2], rx1);
      ry1 = Math.min(bounds[3], ry1);
      if (rx1 <= rx0 + 1 || ry1 <= ry0 + 1) continue;

      // Shrink an edge where a protected figure/equation/table comes in across it. One that lies inside the box, or only
      // touches its side, must not trim it: everything beyond it would keep the source text (it is painted back instead).
      for (const pr of protectedRects) {
        if (!rectsOverlap([rx0, ry0, rx1, ry1], pr)) continue;
        if (Math.min(rx1, pr[2]) - Math.max(rx0, pr[0]) < 0.3 * Math.min(rx1 - rx0, pr[2] - pr[0])) continue;
        // Trim bottom if protected rect starts below our center
        const myMidY = (ry0 + ry1) * 0.5;
        if (pr[1] > myMidY && pr[1] < ry1 && pr[3] >= ry1 - 1) ry1 = Math.max(ry0 + 2, pr[1] - 0.5);
        else if (pr[3] < myMidY && pr[3] > ry0 && pr[1] <= ry0 + 1) ry0 = Math.min(ry1 - 2, pr[3] + 0.5);
      }
      if (rx1 <= rx0 + 1 || ry1 <= ry0 + 1) continue;

      const annot = page.createAnnotation('Redact');
      annot.setRect([rx0, ry0, rx1, ry1]);
      added++;
    }

    if (added > 0) {
      // black_boxes=false, REDACT_IMAGE_NONE=0, REDACT_LINE_ART_NONE=0, REDACT_TEXT_REMOVE=0
      page.applyRedactions(false, 0, 0, 0);
    }
  }

  const outBuf = doc.saveToBuffer('compress');
  return new Uint8Array(outBuf.asUint8Array());
}

const INK_SCALE = 0.75; // 54 dpi is enough to tell printed strokes from empty ground

/** Where a page picture carries strokes (pixels far from the ground around them), and the ground's colour in a rectangle. */
function inkOfPicture(mupdf, page, toFrame) {
  const pix = page.toPixmap(mupdf.Matrix.scale(INK_SCALE, INK_SCALE), mupdf.ColorSpace.DeviceRGB, false, true);
  const W = pix.getWidth();
  const H = pix.getHeight();
  const stride = pix.getStride();
  const rgbPixels = pix.getPixels().slice(); // a copy: the view lives in the WASM memory
  pix.destroy?.();
  const lum = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0, o = y * stride; x < W; x++, o += 3) lum[y * W + x] = (rgbPixels[o] * 3 + rgbPixels[o + 1] * 6 + rgbPixels[o + 2]) / 10;
  }
  // the ground is the commonest shade of each 32 px tile (a coloured panel is ground, the letters on it are not)
  const strokes = new Uint8Array(W * H);
  const counts = new Uint32Array(64);
  for (let ty = 0; ty < H; ty += 32) {
    for (let tx = 0; tx < W; tx += 32) {
      const x1 = Math.min(W, tx + 32);
      const y1 = Math.min(H, ty + 32);
      counts.fill(0);
      for (let y = ty; y < y1; y++) for (let x = tx; x < x1; x++) counts[lum[y * W + x] >> 2]++;
      let ground = 0;
      for (let k = 1; k < 64; k++) if (counts[k] > counts[ground]) ground = k;
      // heavy type can outweigh the paper in a tile: a dark shade is the ground only where light pixels are rare
      if (ground < 16) {
        let light = 0;
        let lightest = 48;
        for (let k = 48; k < 64; k++) {
          light += counts[k];
          if (counts[k] > counts[lightest]) lightest = k;
        }
        if (light * 3 > (x1 - tx) * (y1 - ty)) ground = lightest;
      }
      for (let y = ty; y < y1; y++) for (let x = tx; x < x1; x++) if (Math.abs(lum[y * W + x] - (ground * 4 + 2)) > 55) strokes[y * W + x] = 1;
    }
  }
  const pixelsOf = (r) => {
    const [a, b] = [toFrame(r.u0, r.v0), toFrame(r.u1, r.v1)];
    return [
      Math.max(0, Math.floor(Math.min(a[0], b[0]) * INK_SCALE)), Math.max(0, Math.floor(Math.min(a[1], b[1]) * INK_SCALE)),
      Math.min(W, Math.ceil(Math.max(a[0], b[0]) * INK_SCALE)), Math.min(H, Math.ceil(Math.max(a[1], b[1]) * INK_SCALE))
    ];
  };
  return {
    /** share of the rectangle (fractions of the upright page) that is stroke */
    inkIn(r) {
      const [x0, y0, x1, y1] = pixelsOf(r);
      let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) n += strokes[y * W + x];
      return n / Math.max(1, (x1 - x0) * (y1 - y0));
    },
    /** the ground colour in the rectangle, each channel 0..1 */
    groundIn(r) {
      const [x0, y0, x1, y1] = pixelsOf(r);
      const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (strokes[y * W + x]) continue;
          const o = y * stride + x * 3;
          hist[0][rgbPixels[o]]++; hist[1][rgbPixels[o + 1]]++; hist[2][rgbPixels[o + 2]]++;
          n++;
        }
      }
      return hist.map((h) => {
        let seen = 0;
        for (let v = 0; v < 256; v++) { seen += h[v]; if (seen * 2 >= n && n) return v / 255; }
        return 1;
      });
    }
  };
}

/**
 * What is left on the pages once the source text is removed: the lines of text that stay (authors, references, page
 * furniture, formulas) and, where a picture covers most of the page (a scan, a full-page design), where it has strokes.
 * Rectangles are fractions of the upright view. A page that cannot be read gets no entry.
 */
async function readWhatStays(bytes, pageNums, extraViewRotationOf) {
  const mupdf = await getMuPdf();
  const doc = mupdf.Document.openDocument(toBytes(bytes), 'application/pdf');
  const pages = new Map();
  for (const pNum of pageNums) {
    try {
      const page = doc.loadPage(pNum - 1);
      const [bx0, by0, bx1, by1] = page.getBounds();
      const pw = bx1 - bx0;
      const ph = by1 - by0;
      const extra = extraViewRotationOf(pNum);
      // page frame <-> upright view (the same turns as the redaction rectangles)
      const toView = (mx, my) => {
        const u = (mx - bx0) / pw;
        const v = (my - by0) / ph;
        return extra === 90 ? [1 - v, u] : extra === 270 ? [v, 1 - u] : extra === 180 ? [1 - u, 1 - v] : [u, v];
      };
      const toFrame = (u, v) => (extra === 90 ? [v * pw, (1 - u) * ph] : extra === 270 ? [(1 - v) * pw, u * ph] : extra === 180 ? [(1 - u) * pw, (1 - v) * ph] : [u * pw, v * ph]);
      const text = page.toStructuredText('preserve-whitespace,preserve-images');
      const found = JSON.parse(text.asJSON());
      // the direction of each line, in the order the JSON lists them
      const dirs = [];
      text.walk({ beginLine: (bbox, wmode, dir) => dirs.push(dir) });
      let n = 0;
      const lines = [];
      let backdrop = false;
      for (const blk of found.blocks || []) {
        if (blk.type === 'image') {
          if (blk.bbox.w * blk.bbox.h >= 0.5 * pw * ph) backdrop = true;
          continue;
        }
        for (const ln of blk.lines || []) {
          const dir = dirs[n++];
          // a slanted line (a watermark across the page) has no place of its own: the original prints text over it too
          if (!(ln.text || '').trim() || (dir && Math.abs(dir[0]) > 0.2 && Math.abs(dir[1]) > 0.2)) continue;
          const b = ln.bbox;
          const size = ln.font?.size;
          // a font can claim boxes many lines tall (Cambria Math): the line is where its baseline says
          const r = size && !ln.wmode && b.w > b.h * 0.8 && Number.isFinite(ln.y) ? { x: b.x, y: ln.y - size * 0.75, w: b.w, h: size } : b;
          const [p, q] = [toView(r.x, r.y), toView(r.x + r.w, r.y + r.h)];
          lines.push({ u0: Math.min(p[0], q[0]), v0: Math.min(p[1], q[1]), u1: Math.max(p[0], q[0]), v1: Math.max(p[1], q[1]) });
        }
      }
      pages.set(pNum, { lines, picture: backdrop ? inkOfPicture(mupdf, page, toFrame) : null });
      page.destroy?.();
    } catch (err) {
      console.warn('[pdf-inplace] page could not be checked:', pNum, err?.message || err);
    }
  }
  doc.destroy?.();
  return pages;
}

/**
 * Generate a true in-place vector translated PDF (or bilingual side-by-side Dual PDF).
 *
 * @param {Uint8Array} originalPdfBytes - Raw original uploaded PDF bytes
 * @param {object} doc - Translated document object containing blocks[] & sourceMeta
 * @param {object} [options]
 * @param {boolean} [options.bilingual=false] - Export side-by-side Original | Translated Dual PDF
 * @param {string|null} [options.fontStyle=null] - 'serif' | 'sans' | null (auto from sourceMeta)
 * @returns {Promise<{ bytes: Uint8Array, filename: string, pageCount: number, blocksPlaced: number, usedMuPdf: boolean }>}
 */
/** Fits the paragraphs at exactly `size` (source line pitch first, then tighter ones); null when they do not fit `maxH`. */
function fitAtSize(styledParagraphs, baseFont, boxW, maxH, size, firstLineIndent, preferredLh, slotsAt = null) {
  const ladder = [];
  if (preferredLh >= 1.12) ladder.push(Math.min(2.2, preferredLh));
  ladder.push(1.2, 1.14, 1.09);
  for (const lh of ladder) {
    const step = size * lh;
    const slots = slotsAt ? slotsAt(size, step) : null;
    const wrapped = wrapStyledParagraphsToWidth(styledParagraphs, baseFont, size, slots ? { at: (i) => (slots[i] ? slots[i].w : boxW), full: boxW } : boxW, firstLineIndent > 0 ? Math.min(firstLineIndent, boxW * 0.12) : 0);
    const totalH = wrapped.length > 0 ? (wrapped.length - 1) * step + size * 1.05 : 0;
    if (slots ? wrapped.length <= slots.length : totalH <= maxH + 0.5) return { fontSize: size, lhRatio: lh, wrapped, step, totalH, slots };
  }
  return null;
}

/**
 * Every body paragraph is first shrunk on its own until its translation fits its box, so neighbouring paragraphs end up at 10.3 / 11.6 / 10.9 pt.
 * Paragraphs of one kind get one common size instead: the largest size that ~70 % of them reach on their own (the rest are real outliers).
 */
function unifyBodyFontSizes(plans) {
  const groups = new Map();
  for (const p of plans.values()) {
    if (!['paragraph', 'bullet', 'note-line'].includes(p.blk.type) || p.align === 'center' || p.idealSize < 7) continue;
    const chars = p.styledParagraphs.reduce((n, para) => n + para.length, 0);
    if (chars < 12) continue;
    const key = `${p.blk.type === 'bullet' ? 'paragraph' : p.blk.type}|${Math.round(p.idealSize * 2) / 2}|${p.inMultiCol ? 'm' : 's'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  for (const list of groups.values()) {
    if (list.length < 4) continue;
    // a one-line block is held by its width, so it never pulls the others down: the common size comes from the longer paragraphs
    const longer = list.filter((p) => p.rawH >= 18);
    const sizes = (longer.length ? longer : list).map((p) => p.fitted.fontSize).sort((a, b) => a - b);
    const ideal = Math.max(...list.map((p) => p.idealSize));
    const target = Math.min(ideal, sizes[Math.floor((sizes.length - 1) * 0.3)]);
    if (target < ideal * 0.8) continue; // the page is simply crowded: keep the individual fits
    for (const p of list) {
      if (p.fitted.fontSize <= target + 0.05) continue;
      const again = fitAtSize(p.styledParagraphs, p.font, p.w, p.allowedH, target, p.indentPx, p.idealSize === p.srcSize ? p.srcLh : 0, p.slotsAt);
      if (again) p.fitted = again;
    }
  }
}

const userError = (msg) => Object.assign(new Error(msg), { statusCode: 422 });

/** Per PDF 1.7 spec (§7.5.2) %PDF-1.x may appear anywhere within the first 1024 bytes (journal PDFs often start with a BOM or preamble): cut to it, decrypt if needed. */
async function prepareOriginal(data) {
  let bytes = toBytes(data);
  const pdfMagicIdx = latin1(bytes.subarray(0, Math.min(2048, bytes.length))).indexOf('%PDF-');
  if (pdfMagicIdx > 0) bytes = bytes.subarray(pdfMagicIdx);
  bytes = await prepareSourcePdf(bytes, pdfMagicIdx >= 0);
  if (pdfMagicIdx < 0 && !latin1(bytes.subarray(0, 16)).includes('%PDF-')) {
    throw userError('File PDF gốc bị hỏng hoặc không phải PDF. Hãy gắn lại file PDF gốc rồi xuất lại.');
  }
  return bytes;
}

/** Original page on the left, translated page on the right: one wide vector page per original page. */
async function makeBilingualSpread(originalData, translatedData) {
  const originalPdfBytes = await prepareOriginal(originalData);
  const dualDoc = await PDFDocument.create();
  const [origDoc, transDoc] = await Promise.all([
    PDFDocument.load(originalPdfBytes, { ignoreEncryption: true }),
    PDFDocument.load(toBytes(translatedData), { ignoreEncryption: true })
  ]);
  const n = Math.min(origDoc.getPageCount(), transDoc.getPageCount());
  // A blank page has no /Contents and pdf-lib refuses to embed it: give it an empty stream first
  for (const d of [origDoc, transDoc]) {
    for (const pg of d.getPages()) {
      if (!pg.node.get(PDFName.of('Contents'))) pg.node.set(PDFName.of('Contents'), d.context.register(d.context.stream('')));
    }
  }
  const [embOrigPages, embTransPages] = await Promise.all([
    dualDoc.embedPages(origDoc.getPages().slice(0, n)),
    dualDoc.embedPages(transDoc.getPages().slice(0, n))
  ]);

  for (let i = 0; i < n; i++) {
    const embOrig = embOrigPages[i];
    const embTrans = embTransPages[i];
    const pw = Math.max(embOrig.width, embTrans.width);
    const ph = Math.max(embOrig.height, embTrans.height);
    const spread = dualDoc.addPage([pw * 2, ph]);

    spread.drawPage(embOrig, { x: 0, y: 0, width: pw, height: ph });
    spread.drawPage(embTrans, { x: pw, y: 0, width: pw, height: ph });
    spread.drawLine({
      start: { x: pw, y: 0 },
      end: { x: pw, y: ph },
      thickness: 0.75,
      color: rgb(0.78, 0.82, 0.88)
    });
  }
  return new Uint8Array(await dualDoc.save({ useObjectStreams: true }));
}

/** Download name of the in-place export. */
function inPlaceFileName(doc, bilingual = false) {
  const safeBase =
    String(doc?.title || 'PPP_Translate_Paper')
      .replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF _-]+/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 64) || 'PPP_Translate_Paper';
  return bilingual ? `${safeBase}_song_ngu_goc.pdf` : `${safeBase}_inplace.pdf`;
}

async function generateInPlaceTranslatedPdf(originalPdfBytes, doc, options = {}) {
  if (!originalPdfBytes || originalPdfBytes.length < 100) {
    throw new Error('Không tìm thấy dữ liệu file PDF gốc để xuất in-place.');
  }

  const bilingual = Boolean(options.bilingual);
  const translatedFiguresMap = options.translatedFigures && typeof options.translatedFigures === 'object' ? options.translatedFigures : {};
  const blocks = Array.isArray(doc?.blocks) ? doc.blocks.filter((b) => b && typeof b === 'object') : [];
  doc = { ...(doc || {}), blocks }; // every later helper sees only real blocks (a null/odd entry used to crash pickCjkFont)
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  originalPdfBytes = await prepareOriginal(originalPdfBytes);
  if (!blocks.some((b) => b.pdfLayout?.page && String(typeof b.translated === 'string' ? b.translated : JSON.stringify(b.translated || '')).trim())) {
    throw userError('Tài liệu này chưa có tọa độ trang hoặc chưa có bản dịch nên không thể xuất in-place. Hãy mở lại file PDF để trích xuất bố cục và dịch xong rồi xuất lại.');
  }

  const blocksByPage = new Map();
  const tablesByPage = new Map();
  const figuresByPage = new Map();
  const allBoxesByPage = new Map();
  const protectedByPage = new Map();

  for (const blk of blocks) {
    const p = Number(blk?.pdfLayout?.page);
    if (!p) continue;
    if (!allBoxesByPage.has(p)) allBoxesByPage.set(p, []);
    allBoxesByPage.get(p).push(blk);

    if (isTranslatableInPlace(blk)) {
      if (!blocksByPage.has(p)) blocksByPage.set(p, []);
      blocksByPage.get(p).push(blk);
    } else if (isTranslatableTableInPlace(blk)) {
      if (!tablesByPage.has(p)) tablesByPage.set(p, []);
      tablesByPage.get(p).push(blk);
    } else if (blk.type === 'figure' && translatedFiguresMap[blk.id] && blk.pdfLayout?.wPct > 0.5 && blk.pdfLayout?.hPct > 0.5) {
      if (!figuresByPage.has(p)) figuresByPage.set(p, []);
      figuresByPage.get(p).push(blk);
    } else if (blk.pdfLayout?.wPct > 0 && blk.pdfLayout?.hPct > 0) {
      if (!protectedByPage.has(p)) protectedByPage.set(p, []);
      protectedByPage.get(p).push(blk);
    }
  }

  // Merge text blocks + translated native tables for MuPDF text-only redaction
  const redactByPage = new Map();
  for (const [p, list] of blocksByPage) redactByPage.set(p, [...list]);
  for (const [p, list] of tablesByPage) {
    if (!redactByPage.has(p)) redactByPage.set(p, []);
    redactByPage.get(p).push(...list);
  }

  // pages that were read from the side when the document was extracted (text printed sideways) carry that extra turn in sourceMeta.pagesMeta
  const extraViewRotation = (pageNum) => (Number((doc?.sourceMeta?.pagesMeta || []).find((m) => m.pageNum === pageNum)?.viewRotation) || 0) % 360;

  // Stage 1: Selective vector text-only redaction via MuPDF WASM
  onProgress(0.1, 'redact');
  let workingBytes = new Uint8Array(originalPdfBytes);
  let usedMuPdf = false;
  try {
    workingBytes = await redactSourceTextWithMuPdf(originalPdfBytes, redactByPage, protectedByPage, extraViewRotation);
    usedMuPdf = true;
  } catch (err) {
    console.warn('[pdf-inplace] MuPDF redaction fallback to white mask:', err?.message || err);
    workingBytes = new Uint8Array(originalPdfBytes);
  }

  // Stage 2: Concurrently embed Unicode TTF fonts + any composed translated figure/diagram images via pdf-lib
  onProgress(0.35, 'fonts');
  let pdfDoc;
  try {
    pdfDoc = await PDFDocument.load(workingBytes, { ignoreEncryption: true });
  } catch (err) {
    throw userError('Không đọc được file PDF gốc (có thể bị hỏng hoặc cắt dở). Hãy gắn lại file PDF gốc rồi xuất lại.');
  }
  pdfDoc.registerFontkit(fontkit);

  const detectedStyle = options.fontStyle ? null : await detectBodyFontStyle(originalPdfBytes);
  const useSans =
    options.fontStyle === 'sans' ||
    (!options.fontStyle && (detectedStyle ? detectedStyle === 'sans' : doc?.sourceMeta?.docFontStyle === 'sans'));
  const familyPrefix = useSans ? 'Arimo' : 'Tinos';
  const cjk = pickCjkFont(doc, options); // Tinos/Arimo have no Chinese/Japanese/Korean glyphs: they would print as empty boxes

  const figIdsToEmbed = Object.keys(translatedFiguresMap).filter((id) =>
    blocks.some((b) => b.id === id && b.type === 'figure' && b.pdfLayout?.page)
  );

  // NOTE: subset: false is essential because @pdf-lib/fontkit's TTF subsetter corrupts composite glyphs
  // (e.g. Vietnamese diacritics ệ, ộ, ư, ă, â) in FreeType/MuPDF/Acrobat. Full Tinos/Be Vietnam Pro compresses cleanly.
  const embedFace = async (weight) => pdfDoc.embedFont(await loadFontBytes(cjk ? `NotoSans${cjk}-Subset.ttf` : `${familyPrefix}-${weight}.ttf`), { subset: false });
  let [fontRegular, fontBold, fontItalic, embeddedFigEntries] = await Promise.all([
    embedFace('Regular'),
    // CJK: one upright face; bold is drawn twice with a hair offset (see drawStyledLine), italic stays upright
    cjk ? Promise.resolve(null) : embedFace('Bold'),
    cjk ? Promise.resolve(null) : embedFace('Italic'),
    Promise.all(
      figIdsToEmbed.map(async (id) => {
        const decoded = decodeDataUrlToBytes(translatedFiguresMap[id]);
        if (!decoded) return null;
        try {
          const img = decoded.kind === 'png' ? await pdfDoc.embedPng(decoded.bytes) : await pdfDoc.embedJpg(decoded.bytes);
          return [id, img];
        } catch {
          return null;
        }
      })
    )
  ]);
  if (cjk) {
    fontBold = Object.assign(Object.create(fontRegular), { fauxBold: true });
    fontItalic = fontRegular;
  }
  const embeddedFigures = new Map(embeddedFigEntries.filter(Boolean));

  // Scripts the base fonts cannot draw: look at what the translation really contains and embed only the faces it needs
  const faces = { scripts: [], uni: null, math: null, anyRe: /(?!)/ };
  {
    // (pictures are data URLs: megabytes of letters that would push the text out of the sample)
    const text = JSON.stringify(doc?.blocks || [], (k, v) => (['source', 'pdfLayout', 'tableGrid', 'imageUrl', 'logoUrl', 'mathHint'].includes(k) ? undefined : v)).slice(0, 800000);
    const res = [];
    for (const def of SCRIPT_DEFS) {
      if (!def.re.test(text)) continue;
      const [regular, bold] = await Promise.all(['Regular', 'Bold'].map(async (wt) => {
        const bytes = await loadFontBytes(`NotoSans${def.name}-${wt}.ttf`);
        return new ShapedFace(await pdfDoc.embedFont(bytes, { subset: false }), bytes, { rtl: Boolean(def.rtl), thai: Boolean(def.thai) });
      }));
      faces.scripts.push({ re: def.re, regular, bold });
      res.push(def.re.source.slice(1, -1));
    }
    // Arimo (sans) has no Cyrillic / Greek / arrows: Tinos fills those in (Tinos itself has them)
    if (!cjk && useSans) {
      const arimo = new Set(fontRegular.getCharacterSet());
      const need = [...new Set(text)].some((ch) => ch.codePointAt(0) > 0x24f && !arimo.has(ch.codePointAt(0)) && !SCRIPT_DEFS.some((d) => d.re.test(ch)) && !/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch));
      if (need) {
        const [regular, bold, italic] = await Promise.all(['Regular', 'Bold', 'Italic'].map(async (wt) => pdfDoc.embedFont(await loadFontBytes(`Tinos-${wt}.ttf`), { subset: false })));
        faces.uni = { regular, bold, italic };
      }
    }
    // ∈, ∇, ⊗ or a vector arrow in running text would otherwise print as empty boxes
    const own = new Set(fontRegular.getCharacterSet());
    if ([...new Set(text)].some((ch) => MATH_SYMBOL_RE.test(ch) && !own.has(ch.codePointAt(0)))) {
      faces.math = await pdfDoc.embedFont(await loadFontBytes('NotoSansMath-Subset.ttf'), { subset: false });
    }
    if (res.length) faces.anyRe = new RegExp(`[${res.join('')}]`);
  }

  let pages;
  try {
    pages = pdfDoc.getPages();
  } catch {
    throw userError('Không đọc được các trang của file PDF gốc (có thể bị hỏng hoặc cắt dở). Hãy gắn lại file PDF gốc rồi xuất lại.');
  }
  let blocksPlaced = 0;

  // Layout of one block (box, size, wrapping) without drawing, so that body text sizes can be unified over the whole document first
  const planBlock = (blk, geo, index) => {
    const { box, pageW, pageH, allPageBlocks, pNum } = geo;
    const l = blk.pdfLayout;
      const rawText = cleanTextForVectorPdf(blk);
      if (!rawText) return null;

      const isBold =
        blk.type === 'title' ||
        blk.type === 'section-tag' ||
        (blk.type === 'heading' && !l.isItalic) ||
        (blk.type === 'caption' && !/\*/.test(rawText)) ||
        (Boolean(l.isBold) && !/\*/.test(rawText));
      const isItalic =
        (blk.type === 'affiliation' && !l.isBold) ||
        (blk.type === 'heading' && Boolean(l.isItalic) && !l.isBold) ||
        (Boolean(l.isItalic) && !l.isBold && !/\*/.test(rawText));
      const baseStyle = isBold ? 'bold' : isItalic ? 'italic' : 'regular';
      const font = baseStyle === 'bold' ? fontBold : baseStyle === 'italic' ? fontItalic : fontRegular;
      const fontSet = { regular: fontRegular, bold: fontBold, italic: fontItalic, faces };
      const styledParagraphs = parseStyledParagraphs(rawText, baseStyle, fontSet);
      if (!styledParagraphs.length) return null;

      const x = box.x + (l.xPct / 100) * pageW;
      let w = Math.max(20, (l.wPct / 100) * pageW);
      const yTop = box.y + pageH - (l.yPct / 100) * pageH;
      const rawH = Math.max(9, (l.hPct / 100) * pageH);
      // a heading's box (or that of a short line such as "Accepted: 7 July 2024") only spans its source text: the
      // translation may run on to the column's right edge (as far as the next block on the same rows)
      const shortLine = (blk.type === 'paragraph' || blk.type === 'info-bar') && rawText.length <= 170 && l.fsPct > 0 && l.hPct <= l.fsPct * 1.6;
      // a line that starts where other paragraphs start is left-aligned, even when its middle happens to fall near the page's middle
      const sharesLeftEdge = () => allPageBlocks.some((o) => o !== blk && o.pdfLayout && ['paragraph', 'bullet'].includes(o.type) && Math.abs(o.pdfLayout.xPct - l.xPct) <= 0.6);
      const looksCentred = l.wPct < 74 && Math.abs(l.xPct + l.wPct * 0.5 - 50) <= 6.5 && !(shortLine && sharesLeftEdge());
      if ((blk.type === 'heading' || blk.type === 'section-tag' || shortLine) && !looksCentred) {
        let rightPct = 0;
        let nextLeft = Infinity;
        for (const o of allPageBlocks) {
          if (o === blk || !o.pdfLayout || !(o.pdfLayout.wPct > 0)) continue;
          const ol = o.pdfLayout;
          if (ol.xPct + ol.wPct > rightPct && ['paragraph', 'reference', 'bullet'].includes(o.type)) rightPct = Math.max(rightPct, ol.xPct + ol.wPct);
          const sameRows = ol.yPct < l.yPct + l.hPct - 0.3 && ol.yPct + ol.hPct > l.yPct + 0.3;
          if (sameRows && ol.xPct >= l.xPct + l.wPct - 0.5) nextLeft = Math.min(nextLeft, ol.xPct);
        }
        // the column's own right edge: the widest body block that overlaps this heading horizontally
        let colRight = l.xPct + l.wPct;
        for (const o of allPageBlocks) {
          if (o === blk || !o.pdfLayout || !['paragraph', 'reference', 'bullet'].includes(o.type)) continue;
          const ol = o.pdfLayout;
          if (ol.xPct <= l.xPct + 0.5 && ol.xPct + ol.wPct > l.xPct + l.wPct * 0.5) colRight = Math.max(colRight, ol.xPct + ol.wPct);
        }
        const limit = Math.min(colRight, nextLeft - 1.2);
        if (limit > l.xPct + l.wPct) w = Math.max(w, ((limit - l.xPct) / 100) * pageW);
      }

      // Compute safe downward slack into empty white space before the nearest block below in the same column
      let nearestBelowYPct = 91.5; // keep above running footer
      const blkBottomPct = l.yPct + l.hPct;
      for (const other of allPageBlocks) {
        if (other === blk || !other.pdfLayout) continue;
        const ol = other.pdfLayout;
        if (ol.yPct < blkBottomPct - 0.3) continue;
        const horizOverlap = ol.xPct < l.xPct + l.wPct - 0.8 && ol.xPct + ol.wPct > l.xPct + 0.8;
        if (horizOverlap && ol.yPct < nearestBelowYPct) {
          nearestBelowYPct = ol.yPct;
        }
      }
      const slackPts = Math.max(0, Math.min(18, ((nearestBelowYPct - blkBottomPct) / 100) * pageH - 2.5));
      let allowedH = rawH + slackPts;

      const inMultiCol = (l.colCount || 1) >= 2 && l.colIndex >= 0;
      let idealSize = inMultiCol ? 9.6 : 10.6;
      if (blk.type === 'title') idealSize = Math.min(18, Math.max(12.5, rawH * 0.55));
      else if (blk.type === 'heading') idealSize = inMultiCol ? 10.2 : 11.4;
      else if (blk.type === 'caption' || blk.type === 'affiliation' || blk.type === 'info-bar') idealSize = 8.8;
      else if (blk.type === 'reference') idealSize = inMultiCol ? 8.6 : 9.2;
      else if (blk.type === 'copyright' || blk.type === 'footnote') idealSize = 7.8;

      // keep the source's own type size (and below, its line pitch) so the translated page has the same rhythm
      const srcSize = l.fsPct > 0 ? (l.fsPct / 100) * pageH : 0;
      if (srcSize >= 5.5 && srcSize <= 20 && blk.type !== 'title') idealSize = srcSize;
      const srcLh = l.linePct > 0 && srcSize > 0 ? ((l.linePct / 100) * pageH) / srcSize : 0;

      // Clamp idealSize for single-line headings/labels to their original box height so headings never look oversized.
      // A one-line paragraph keeps the source's own size: clamped, the lines of a list came out smaller than the text around them
      const keepsSrcSize = srcSize > 0 && idealSize === srcSize && ['paragraph', 'bullet', 'note-line'].includes(blk.type);
      if (rawH < 18 && blk.type !== 'title' && !keepsSrcSize) {
        idealSize = Math.min(idealSize, Math.max(7.2, rawH * 0.78));
      }

      const minSize = Math.max(5.8, idealSize * 0.58);
      const isCentered =
        l.align === 'center' || // pieces of a side-by-side author block, centred in their own column
        blk.type === 'caption' ||
        // short lines centred on the page (article dates, DOI): stay centred
        (blk.type === 'paragraph' && l.wPct < 62 && !l.hasIndent && Math.abs(l.xPct + l.wPct * 0.5 - 50) <= 3.5) ||
        ((blk.type === 'title' || blk.type === 'heading' || blk.type === 'authors' || blk.type === 'affiliation') &&
          l.wPct < 74 &&
          Math.abs(l.xPct + l.wPct * 0.5 - 50) <= 6.5);
      const align = isCentered
        ? 'center'
        : blk.type === 'paragraph' || blk.type === 'note-line' || blk.type === 'bullet'
          ? 'justify'
          : 'left';
      const indentPx = blk.type === 'paragraph' && l.hasIndent ? Math.min(18, w * 0.08) : 0;

      // a scanned page shows its printed words in the picture: the box is painted over with the ground colour first, and the
      // translation reaches beyond the box only where the page is blank
      const own = rectOfLayout(l, pageW, pageH);
      const left = x - box.x;
      let cover = null;
      if (geo.picture) {
        const at = (r) => ({ u0: r.x0 / pageW, v0: r.y0 / pageH, u1: r.x1 / pageW, v1: r.y1 / pageH });
        const blank = (r) => areaOf(r) < 1 || geo.picture.inkIn(at(r)) <= 0.01;
        if (allowedH > rawH && !blank({ x0: left, y0: own.y1, x1: left + w, y1: own.y0 + allowedH })) allowedH = rawH;
        if (left + w > own.x1 + 1 && !blank({ x0: own.x1, y0: own.y0, x1: left + w, y1: own.y1 })) w = Math.max(20, own.x1 - left);
        if (geo.picture.inkIn(at(own)) > 0.008) {
          const pad = Math.max(1, 0.15 * (srcSize || idealSize));
          cover = { area: { x0: own.x0 - pad, y0: own.y0 - pad * 0.6, x1: own.x1 + pad, y1: own.y1 + pad }, ground: geo.picture.groundIn(at(own)) };
        }
      }

      // the lines go around what else is on the page: text that stays, formulas, tables, pictures beside the box, and the
      // paragraphs that keep their place where two boxes reach into each other
      const room = { x0: left, y0: own.y0, x1: left + w, y1: own.y0 + allowedH };
      const obstacles = [...geo.kept, ...geo.pictures.filter((f) => areaOf(common(own, f)) < areaOf(own) * 0.3)];
      geo.items.forEach((other, k) => {
        if (k === index) return;
        if (keepsPlace(other, own, k, index)) obstacles.push(other);
        else obstacles.push(...outsideOf(other, own));
      });
      const near = obstacles.filter((o) => areaOf(common(o, room)) > 0);
      const slotsAt = near.length ? (size, step) => lineSlots(room, size, step, near) : null;

      const fit = () => fitStyledTextInBox(styledParagraphs, font, w, allowedH, idealSize, minSize, indentPx, idealSize === srcSize ? srcLh : 0, slotsAt);
      let fitted = fit();
    if (['paragraph', 'bullet', 'note-line'].includes(blk.type) && align !== 'center') {
      styledParagraphs.hyphenate = true;
      // wrap again now that hyphenation is allowed (the first fit above ran without it)
      fitted = fit();
    }
    return { blk, l, x, w, yTop, rawH, allowedH, idealSize, minSize, srcSize, srcLh, align, indentPx, font, styledParagraphs, fitted, inMultiCol, own, cover, slotsAt };
  };
  // Normalize rotated / Landscape pages (/Rotate 90, 180, 270) so visual pdf.js coordinates (xPct, yPct, wPct, hPct)
  // map 1:1 upright onto the rotated page instead of drawing sideways or out-of-bounds.
  const getVisualPageGeo = (pg, extra = 0) => {
    const rawBox = pg.getCropBox() || pg.getMediaBox();
    const rot = ((((pg.getRotation && pg.getRotation().angle) || 0) + extra) % 360 + 360) % 360;
    if (rot === 90) {
      return {
        rot,
        box: { x: 0, y: 0, width: rawBox.height, height: rawBox.width },
        pageW: rawBox.height,
        pageH: rawBox.width,
        ctm: [0, 1, -1, 0, rawBox.x + rawBox.width, rawBox.y]
      };
    }
    if (rot === 270) {
      return {
        rot,
        box: { x: 0, y: 0, width: rawBox.height, height: rawBox.width },
        pageW: rawBox.height,
        pageH: rawBox.width,
        ctm: [0, -1, 1, 0, rawBox.x, rawBox.y + rawBox.height]
      };
    }
    if (rot === 180) {
      return {
        rot,
        box: { x: 0, y: 0, width: rawBox.width, height: rawBox.height },
        pageW: rawBox.width,
        pageH: rawBox.height,
        ctm: [-1, 0, 0, -1, rawBox.x + rawBox.width, rawBox.y + rawBox.height]
      };
    }
    return { rot: 0, box: rawBox, pageW: rawBox.width, pageH: rawBox.height, ctm: null };
  };

  // Removing a paragraph's glyphs also removes any glyph whose font box reaches into it, and Cambria Math (the equations Word
  // writes) has boxes many lines tall: the equations above and below vanished. Each equation area is painted again from the
  // untouched original page (vector content, clipped to the area). The same goes for whatever stays as printed inside a
  // translated box (a formula, the labels of a figure, a note mark), unless the box's own text already holds it.
  const percent = (l) => rectOfLayout(l, 100, 100);
  const wordsOf = (b) => (typeof b.source === 'string' ? b.source.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') : '');
  const inside = (b, hosts) => {
    const r = percent(b.pdfLayout);
    const words = ['figure', 'math', 'table'].includes(b.type) ? '' : wordsOf(b);
    return hosts.some((h) => {
      const hr = percent(h.pdfLayout);
      return areaOf(r) < areaOf(hr) * 0.5 && areaOf(common(r, hr)) >= areaOf(r) * 0.6 && !(words && wordsOf(h).includes(words));
    });
  };
  const equationAreas = [];
  for (let i = 0; usedMuPdf && i < pages.length; i++) {
    const hosts = blocksByPage.get(i + 1) || [];
    const list = (protectedByPage.get(i + 1) || []).filter((b) => b.isMathImage || inside(b, hosts));
    if (list.length && redactByPage.has(i + 1)) equationAreas.push({ index: i, list });
  }
  if (equationAreas.length) {
    try {
      const original = await PDFDocument.load(originalPdfBytes, { ignoreEncryption: true });
      const sources = equationAreas.map((a) => original.getPage(a.index));
      const boxes = sources.map((p) => {
        const m = p.getMediaBox();
        return { left: m.x, bottom: m.y, right: m.x + m.width, top: m.y + m.height };
      });
      const copies = await pdfDoc.embedPages(sources, boxes);
      equationAreas.forEach(({ index, list }, k) => {
        const page = pages[index];
        const geo = getVisualPageGeo(page, extraViewRotation(index + 1));
        for (const blk of list) {
          const l = blk.pdfLayout;
          const x0 = geo.box.x + (l.xPct / 100) * geo.pageW;
          const x1 = x0 + (l.wPct / 100) * geo.pageW;
          const y1 = geo.box.y + geo.pageH - (l.yPct / 100) * geo.pageH;
          const y0 = y1 - (l.hPct / 100) * geo.pageH;
          // a turned page: the area is given in the upright view, the content is painted in the page's own frame
          const at = ([u, v]) => (geo.ctm ? [geo.ctm[0] * u + geo.ctm[2] * v + geo.ctm[4], geo.ctm[1] * u + geo.ctm[3] * v + geo.ctm[5]] : [u, v]);
          const [a, b] = [at([x0, y0]), at([x1, y1])];
          const [rx, ry, rw, rh] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
          page.drawRectangle({ x: rx, y: ry, width: rw, height: rh, color: rgb(1, 1, 1) }); // whatever survived would print twice
          page.pushOperators(pushGraphicsState(), rectangle(rx, ry, rw, rh), clip(), endPath());
          page.drawPage(copies[k], { x: boxes[k].left, y: boxes[k].bottom });
          page.pushOperators(popGraphicsState());
        }
      });
    } catch (err) {
      console.warn('[pdf-inplace] equations could not be repainted:', err?.message || err);
    }
  }

  const ocrPages = new Set(blocks.filter((b) => b.ocrRecovered && b.pdfLayout?.page).map((b) => Number(b.pdfLayout.page)));
  // the pages as they stand after the redaction: what still shows there must not be written over
  const written = [...new Set([...blocksByPage.keys(), ...tablesByPage.keys()])].filter((p) => p >= 1 && p <= pages.length && !ocrPages.has(p)).sort((a, b) => a - b);
  let stays = new Map();
  if (usedMuPdf && written.length) {
    try {
      stays = await readWhatStays(workingBytes, written, extraViewRotation);
    } catch (err) {
      console.warn('[pdf-inplace] the redacted pages could not be checked:', err?.message || err);
    }
  }
  const repainted = new Map(equationAreas.map((a) => [a.index + 1, a.list]));
  // text printed twice is written once; paragraphs lying on each other are written one after the other
  const itemsByPage = new Map();
  for (const [p, list] of blocksByPage) {
    if (!pages[p - 1]) continue;
    const vg = getVisualPageGeo(pages[p - 1], extraViewRotation(p));
    itemsByPage.set(p, joinOverlapping(list, vg.pageW, vg.pageH, cleanTextForVectorPdf));
  }
  const plans = new Map();
  const hyphenator = options.hyphenate === false ? null : await makeHyphenator(doc?.targetLang);
  activeHyphenator = hyphenator; // planning below is synchronous, so no other export can swap it halfway
  try {
  for (let pi = 0; pi < pages.length; pi++) {
    onProgress(0.45 + 0.3 * (pi / pages.length), 'layout');
    const pg = pages[pi];
    const pNum = pi + 1;
    const vgeo = getVisualPageGeo(pg, extraViewRotation(pNum));
    const { pageW, pageH } = vgeo;
    const items = itemsByPage.get(pNum) || [];
    const stay = stays.get(pNum);
    const rect = (b) => rectOfLayout(b.pdfLayout, pageW, pageH);
    // what stays on the page or is painted there besides the translated paragraphs
    const kept = [
      ...(stay?.lines || []).map((r) => ({ x0: r.u0 * pageW, y0: r.v0 * pageH, x1: r.u1 * pageW, y1: r.v1 * pageH })),
      ...[...(repainted.get(pNum) || []), ...(tablesByPage.get(pNum) || []), ...(figuresByPage.get(pNum) || [])].map(rect)
    ];
    const pictures = (protectedByPage.get(pNum) || []).filter((b) => b.type === 'figure' || b.type === 'math').map(rect);
    const geo = { box: vgeo.box, pageW, pageH, allPageBlocks: allBoxesByPage.get(pNum) || [], pNum, kept, pictures, items: items.map(rect), picture: stay?.picture || null };
    items.forEach((b, k) => {
      const p = planBlock(b, geo, k);
      if (p) plans.set(b, p);
    });
  }
  unifyBodyFontSizes(plans);
  } finally {
    activeHyphenator = null;
  }

  for (let i = 0; i < pages.length; i++) {
    onProgress(0.75 + 0.1 * (i / pages.length), 'draw');
    const pNum = i + 1;
    const pBlocks = itemsByPage.get(pNum) || [];
    const pTables = tablesByPage.get(pNum) || [];
    const pFigures = figuresByPage.get(pNum) || [];
    if (pBlocks.length === 0 && pTables.length === 0 && pFigures.length === 0) continue;

    const page = pages[i];
    const vgeo = getVisualPageGeo(page, extraViewRotation(pNum));
    const box = vgeo.box;
    const pageW = vgeo.pageW;
    const pageH = vgeo.pageH;

    if (vgeo.ctm) {
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...vgeo.ctm));
    }
    // a page read by OCR has no positions to write over: its translation goes on clean paper (the scan is put back in front below)
    if (ocrPages.has(pNum)) page.drawRectangle({ x: box.x, y: box.y, width: pageW, height: pageH, color: rgb(1, 1, 1) });

    // all the paint that goes under the text is laid first, so that no box covers a neighbour's words
    const paint = (r, ground) => page.drawRectangle({ x: box.x + r.x0, y: box.y + pageH - r.y1, width: r.x1 - r.x0, height: r.y1 - r.y0, color: rgb(...ground) });
    const picture = stays.get(pNum)?.picture;
    const formulas = (repainted.get(pNum) || []).map((b) => rectOfLayout(b.pdfLayout, pageW, pageH));
    const paintAround = (area, ground) => formulas.reduce((parts, f) => parts.flatMap((part) => outsideOf(part, f)), [area]).forEach((part) => paint(part, ground));
    const coveredTables = new Set();
    for (const blk of pBlocks) {
      const plan = plans.get(blk);
      if (!plan) continue;
      // Fallback white mask ONLY if MuPDF redaction wasn't used
      if (!usedMuPdf) paint({ x0: plan.x - box.x - 1, y0: plan.own.y0 - 1, x1: plan.x - box.x + plan.w + 1, y1: plan.own.y0 + plan.rawH + 1 }, [1, 1, 1]);
      if (plan.cover) paintAround(plan.cover.area, plan.cover.ground);
    }
    for (const tBlk of picture ? pTables : []) {
      const r = rectOfLayout(tBlk.pdfLayout, pageW, pageH);
      const at = { u0: r.x0 / pageW, v0: r.y0 / pageH, u1: r.x1 / pageW, v1: r.y1 / pageH };
      if (picture.inkIn(at) <= 0.008) continue;
      paintAround(r, picture.groundIn(at));
      coveredTables.add(tBlk);
    }

    // 2a. Stamp translated diagrams / charts / shaded table-images right over their exact original figure coordinates
    for (const fBlk of pFigures) {
      const embImg = embeddedFigures.get(fBlk.id);
      if (!embImg) continue;
      const l = fBlk.pdfLayout;
      const fx = box.x + (l.xPct / 100) * pageW;
      const fw = Math.max(12, (l.wPct / 100) * pageW);
      const fyTop = box.y + pageH - (l.yPct / 100) * pageH;
      const fh = Math.max(12, (l.hPct / 100) * pageH);
      page.drawImage(embImg, { x: fx, y: fyTop - fh, width: fw, height: fh });
      blocksPlaced++;
    }

    // 2b. Render translated native tables directly inside the preserved vector table bounds
    for (const tBlk of pTables) {
      const l = tBlk.pdfLayout;
      const tx = box.x + (l.xPct / 100) * pageW;
      const tw = Math.max(40, (l.wPct / 100) * pageW);
      const tyTop = box.y + pageH - (l.yPct / 100) * pageH;
      const th = Math.max(18, (l.hPct / 100) * pageH);
      drawTranslatedTableInBox(page, tBlk, {
        pageW,
        pageH,
        x: tx,
        yTop: tyTop,
        w: tw,
        h: th,
        fontRegular,
        fontBold,
        faces,
        drawFallbackGrid: !usedMuPdf || coveredTables.has(tBlk)
      });
      blocksPlaced++;
    }

    for (const blk of pBlocks) {
      const plan = plans.get(blk);
      if (!plan) continue;
      const { x, w, yTop, align, indentPx, font, fitted, cover } = plan;

      // light text where the ground under it is dark
      const dark = cover && cover.ground[0] * 0.3 + cover.ground[1] * 0.6 + cover.ground[2] * 0.1 < 0.45;
      const color = dark
        ? rgb(0.96, 0.96, 0.96)
        : blk.type === 'title' || blk.type === 'heading'
          ? rgb(0.06, 0.09, 0.16)
          : blk.type === 'affiliation' || blk.type === 'copyright'
            ? rgb(0.22, 0.27, 0.35)
            : rgb(0.08, 0.09, 0.13);

      // Baseline starts cleanly inside the top of the original bounding box
      const ascenderOffset = fitted.fontSize * 0.86;
      for (let li = 0; li < fitted.wrapped.length; li++) {
        const slot = fitted.slots?.[li]; // where the line goes when something else reaches into the box
        const baselineY = yTop - ascenderOffset - (slot ? slot.i : li) * fitted.step;
        if (baselineY < box.y + 4) break;
        drawAlignedLine(page, fitted.wrapped[li], {
          x: slot ? box.x + slot.x : x,
          y: baselineY,
          boxW: slot ? slot.w : w,
          font,
          fontSize: fitted.fontSize,
          color,
          align,
          indentPx
        });
      }
      blocksPlaced++;
    }
    if (vgeo.ctm) {
      page.pushOperators(popGraphicsState());
    }
  }

  // nothing of a scanned page is lost: the page as printed stands before its translation (the bilingual spread has it on the left already)
  if (ocrPages.size && !bilingual) {
    const original = await PDFDocument.load(originalPdfBytes, { ignoreEncryption: true });
    for (const p of [...ocrPages].sort((a, b) => b - a)) {
      if (p > original.getPageCount()) continue;
      const [scan] = await pdfDoc.copyPages(original, [p - 1]);
      pdfDoc.insertPage(p - 1, scan);
    }
  }

  onProgress(0.86, 'save');
  let finalBytes = await pdfDoc.save({ useObjectStreams: true });

  // Stage 2b: Optional Bilingual Dual-Page Vector Spread (Original Left | Translated Right, batch-embedded in parallel)
  if (bilingual) finalBytes = await makeBilingualSpread(originalPdfBytes, finalBytes);
  onProgress(1, 'done');

  return {
    bytes: new Uint8Array(finalBytes),
    filename: inPlaceFileName(doc, bilingual),
    pageCount: pdfDoc.getPageCount(),
    blocksPlaced,
    usedMuPdf
  };
}

export { generateInPlaceTranslatedPdf, makeBilingualSpread, inPlaceFileName };
