'use strict';

/**
 * PPP Translate — True In-Place Vector PDF Translation Engine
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

const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');

const FONTS_DIR = path.join(__dirname, 'fonts');
const fontBytesCache = new Map();
let mupdfPromise = null;

async function getMuPdf() {
  if (!mupdfPromise) {
    mupdfPromise = import('mupdf').then((m) => m.default || m);
  }
  return mupdfPromise;
}

function loadFontBytes(filename) {
  if (!fontBytesCache.has(filename)) {
    const p = path.join(FONTS_DIR, filename);
    fontBytesCache.set(filename, fs.readFileSync(p));
  }
  return fontBytesCache.get(filename);
}

const SKIP_BLOCK_TYPES = new Set(['figure', 'math', 'masthead', 'authors', 'table']);

function isTranslatableInPlace(block) {
  if (!block || SKIP_BLOCK_TYPES.has(block.type)) return false;
  const l = block.pdfLayout;
  if (!l || !Number(l.page) || !(Number(l.wPct) > 0.5) || !(Number(l.hPct) > 0.3)) return false;
  const src = typeof block.source === 'string' ? block.source.trim() : '';
  const trg = typeof block.translated === 'string' ? block.translated.trim() : '';
  if (!trg || trg === src) return false;
  return true;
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
  // Strip internal markdown/format markers while keeping clean readable text
  s = s
    .replace(/\*\*([\s\S]+?)\*\*/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')
    .replace(/\$\$([\s\S]+?)\$\$/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^}]*)\}/g, '$1')
    .replace(/\\mathbf\{([^}]*)\}/g, '$1')
    .replace(/\\emph\{([^}]*)\}/g, '$1')
    .replace(/\\textit\{([^}]*)\}/g, '$1')
    .replace(/\\textbf\{([^}]*)\}/g, '$1');
  for (const [re, rep] of LATEX_MAP) s = s.replace(re, rep);
  s = s.replace(/\s+\n/g, '\n').replace(/\n\s+/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();

  if (block.type === 'bullet' && !/^[•\-–—*▪▫]/.test(s)) {
    s = `• ${s}`;
  } else if (block.type === 'reference' && block.refNumber) {
    const rn = String(block.refNumber).trim();
    if (!s.startsWith(rn)) s = `${rn} ${s}`;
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
 * Binary-search the largest clean font size & line-height ratio so wrapped text fits strictly inside (boxW, maxH).
 */
function fitTextInBox(text, font, boxW, maxH, idealSize, minSize, firstLineIndent = 0) {
  const measure = (size, lhRatio) => {
    const wrapped = wrapTextToWidth(text, font, size, boxW, firstLineIndent > 0 ? Math.min(firstLineIndent, boxW * 0.12) : 0);
    const step = size * lhRatio;
    const totalH = wrapped.length > 0 ? (wrapped.length - 1) * step + size * 1.05 : 0;
    return { wrapped, step, totalH };
  };

  // Try ideal size at comfortable line-height first
  const ideal = measure(idealSize, 1.2);
  if (ideal.totalH <= maxH + 0.5) {
    return { fontSize: idealSize, lhRatio: 1.2, ...ideal };
  }

  // Try slightly tighter line-height at ideal size before shrinking font
  const tightIdeal = measure(idealSize, 1.12);
  if (tightIdeal.totalH <= maxH + 0.5) {
    return { fontSize: idealSize, lhRatio: 1.12, ...tightIdeal };
  }

  // Binary-search fontSize in [minSize, idealSize] with adaptive line-height 1.10..1.16
  let lo = minSize;
  let hi = idealSize;
  let best = null;
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    const lh = mid >= idealSize * 0.85 ? 1.14 : 1.09;
    const res = measure(mid, lh);
    if (res.totalH <= maxH + 0.5) {
      best = { fontSize: mid, lhRatio: lh, ...res };
      lo = mid;
    } else {
      hi = mid;
    }
  }

  if (best) return best;

  // Ultra-packed box fallback: allow down to 4.8pt with tight 1.05 leading so zero text is ever lost
  const floorSize = Math.max(4.8, minSize * 0.72);
  const resFloor = measure(floorSize, 1.05);
  return { fontSize: floorSize, lhRatio: 1.05, ...resFloor };
}

/**
 * Draw a justified or aligned line cleanly in pdf-lib.
 */
function drawAlignedLine(page, lineObj, { x, y, boxW, font, fontSize, color, align, indentPx }) {
  const text = lineObj.text;
  if (!text) return;
  const xStart = x + (lineObj.indented ? indentPx : 0);
  const availW = boxW - (lineObj.indented ? indentPx : 0);

  if (align === 'center') {
    const tw = font.widthOfTextAtSize(text, fontSize);
    const cx = x + Math.max(0, (boxW - tw) / 2);
    page.drawText(text, { x: cx, y, size: fontSize, font, color });
    return;
  }

  if (align === 'justify' && !lineObj.isParaEnd) {
    const words = text.split(' ').filter(Boolean);
    if (words.length >= 3) {
      const wordsW = words.reduce((sum, w) => sum + font.widthOfTextAtSize(w, fontSize), 0);
      const extra = availW - wordsW;
      const baseSpace = font.widthOfTextAtSize(' ', fontSize);
      const gap = extra / (words.length - 1);
      // Only justify when word spacing looks natural (not stretched awkwardly wide)
      if (gap >= baseSpace * 0.65 && gap <= baseSpace * 2.6) {
        let curX = xStart;
        for (let i = 0; i < words.length; i++) {
          page.drawText(words[i], { x: curX, y, size: fontSize, font, color });
          curX += font.widthOfTextAtSize(words[i], fontSize) + gap;
        }
        return;
      }
    }
  }

  page.drawText(text, { x: xStart, y, size: fontSize, font, color });
}

/**
 * Stage 1: Use MuPDF WASM to perform true vector text-only redaction on the original PDF.
 * Removes ONLY the source text glyphs inside translatable block bboxes while leaving all
 * vector lines, table borders, shaded boxes, images, logos, and equations 100% intact.
 */
async function redactSourceTextWithMuPdf(pdfBytes, blocksByPage, protectedByPage) {
  const mupdf = await getMuPdf();
  const doc = mupdf.Document.openDocument(Buffer.from(pdfBytes), 'application/pdf').asPDF();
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

    const protectedRects = (protectedByPage.get(pNum) || []).map((b) => {
      const l = b.pdfLayout;
      const rx0 = bx0 + (l.xPct / 100) * pw;
      const ry0 = by0 + (l.yPct / 100) * ph;
      return [rx0, ry0, rx0 + (l.wPct / 100) * pw, ry0 + (l.hPct / 100) * ph];
    });

    let added = 0;
    for (const blk of blocks) {
      const l = blk.pdfLayout;
      let rx0 = bx0 + (l.xPct / 100) * pw - 0.8;
      let ry0 = by0 + (l.yPct / 100) * ph - 0.8;
      let rx1 = bx0 + ((l.xPct + l.wPct) / 100) * pw + 0.8;
      let ry1 = by0 + ((l.yPct + l.hPct) / 100) * ph + 0.8;

      rx0 = Math.max(bx0, rx0);
      ry0 = Math.max(by0, ry0);
      rx1 = Math.min(bounds[2], rx1);
      ry1 = Math.min(bounds[3], ry1);
      if (rx1 <= rx0 + 1 || ry1 <= ry0 + 1) continue;

      // Shrink edge slightly if it barely grazes a protected figure/equation/table rect
      for (const pr of protectedRects) {
        if (!rectsOverlap([rx0, ry0, rx1, ry1], pr)) continue;
        // Trim bottom if protected rect starts below our center
        const myMidY = (ry0 + ry1) * 0.5;
        if (pr[1] > myMidY && pr[1] < ry1) ry1 = Math.max(ry0 + 2, pr[1] - 0.5);
        else if (pr[3] < myMidY && pr[3] > ry0) ry0 = Math.min(ry1 - 2, pr[3] + 0.5);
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

/**
 * Generate a true in-place vector translated PDF (or bilingual side-by-side Dual PDF).
 *
 * @param {Buffer|Uint8Array} originalPdfBytes - Raw original uploaded PDF bytes
 * @param {object} doc - Translated document object containing blocks[] & sourceMeta
 * @param {object} [options]
 * @param {boolean} [options.bilingual=false] - Export side-by-side Original | Translated Dual PDF
 * @param {string|null} [options.fontStyle=null] - 'serif' | 'sans' | null (auto from sourceMeta)
 * @returns {Promise<{ bytes: Uint8Array, filename: string, pageCount: number, blocksPlaced: number, usedMuPdf: boolean }>}
 */
async function generateInPlaceTranslatedPdf(originalPdfBytes, doc, options = {}) {
  if (!originalPdfBytes || originalPdfBytes.length < 100) {
    throw new Error('Không tìm thấy dữ liệu file PDF gốc để xuất in-place.');
  }

  const bilingual = Boolean(options.bilingual);
  const blocks = Array.isArray(doc?.blocks) ? doc.blocks : [];

  const blocksByPage = new Map();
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
    } else if (blk.pdfLayout?.wPct > 0 && blk.pdfLayout?.hPct > 0) {
      if (!protectedByPage.has(p)) protectedByPage.set(p, []);
      protectedByPage.get(p).push(blk);
    }
  }

  // Stage 1: Selective vector text-only redaction via MuPDF WASM
  let workingBytes = new Uint8Array(originalPdfBytes);
  let usedMuPdf = false;
  try {
    workingBytes = await redactSourceTextWithMuPdf(originalPdfBytes, blocksByPage, protectedByPage);
    usedMuPdf = true;
  } catch (err) {
    console.warn('[pdf-inplace] MuPDF redaction fallback to white mask:', err?.message || err);
    workingBytes = new Uint8Array(originalPdfBytes);
  }

  // Stage 2: Embed Unicode TTF fonts & inject translated vector text into exact original boxes via pdf-lib
  const pdfDoc = await PDFDocument.load(workingBytes, { ignoreEncryption: true });
  pdfDoc.registerFontkit(fontkit);

  const useSans =
    options.fontStyle === 'sans' ||
    (!options.fontStyle && doc?.sourceMeta?.docFontStyle === 'sans');
  const familyPrefix = useSans ? 'Arimo' : 'Tinos';

  // NOTE: subset: false is essential because @pdf-lib/fontkit's TTF subsetter corrupts composite glyphs
  // (e.g. Vietnamese diacritics ệ, ộ, ư, ă, â) in FreeType/MuPDF/Acrobat. Full Tinos/Arimo compresses to ~180 KB.
  const [fontRegular, fontBold, fontItalic] = await Promise.all([
    pdfDoc.embedFont(loadFontBytes(`${familyPrefix}-Regular.ttf`), { subset: false }),
    pdfDoc.embedFont(loadFontBytes(`${familyPrefix}-Bold.ttf`), { subset: false }),
    pdfDoc.embedFont(loadFontBytes(`${familyPrefix}-Italic.ttf`), { subset: false })
  ]);

  const pages = pdfDoc.getPages();
  let blocksPlaced = 0;

  for (let i = 0; i < pages.length; i++) {
    const pNum = i + 1;
    const pBlocks = blocksByPage.get(pNum);
    if (!pBlocks || pBlocks.length === 0) continue;

    const page = pages[i];
    const box = page.getCropBox() || page.getMediaBox();
    const pageW = box.width;
    const pageH = box.height;
    const allPageBlocks = allBoxesByPage.get(pNum) || [];

    for (const blk of pBlocks) {
      const l = blk.pdfLayout;
      const rawText = cleanTextForVectorPdf(blk);
      if (!rawText) continue;

      const isBold = blk.type === 'title' || blk.type === 'heading' || blk.type === 'section-tag' || blk.type === 'caption';
      const isItalic = blk.type === 'affiliation';
      const font = isBold ? fontBold : isItalic ? fontItalic : fontRegular;
      const text = sanitizeForFont(rawText, font);
      if (!text.trim()) continue;

      const x = box.x + (l.xPct / 100) * pageW;
      const w = Math.max(20, (l.wPct / 100) * pageW);
      const yTop = box.y + pageH - (l.yPct / 100) * pageH;
      const rawH = Math.max(9, (l.hPct / 100) * pageH);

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
      const allowedH = rawH + slackPts;

      // Fallback white mask ONLY if MuPDF redaction wasn't used
      if (!usedMuPdf) {
        page.drawRectangle({
          x: x - 1,
          y: yTop - rawH - 1,
          width: w + 2,
          height: rawH + 2,
          color: rgb(1, 1, 1)
        });
      }

      const inMultiCol = (l.colCount || 1) >= 2 && l.colIndex >= 0;
      let idealSize = inMultiCol ? 9.6 : 10.6;
      if (blk.type === 'title') idealSize = Math.min(18, Math.max(12.5, rawH * 0.55));
      else if (blk.type === 'heading') idealSize = inMultiCol ? 10.2 : 11.4;
      else if (blk.type === 'caption' || blk.type === 'affiliation' || blk.type === 'info-bar') idealSize = 8.8;
      else if (blk.type === 'reference') idealSize = inMultiCol ? 8.6 : 9.2;
      else if (blk.type === 'copyright' || blk.type === 'footnote') idealSize = 7.8;

      // Clamp idealSize for single-line headings/labels to their original box height so headings never look oversized
      if (rawH < 18 && blk.type !== 'title') {
        idealSize = Math.min(idealSize, Math.max(7.2, rawH * 0.78));
      }

      const minSize = Math.max(5.8, idealSize * 0.58);
      const isCentered =
        blk.type === 'caption' ||
        ((blk.type === 'title' || blk.type === 'heading' || blk.type === 'authors' || blk.type === 'affiliation') &&
          l.wPct < 74 &&
          Math.abs(l.xPct + l.wPct * 0.5 - 50) <= 6.5);
      const align = isCentered
        ? 'center'
        : blk.type === 'paragraph' || blk.type === 'note-line' || blk.type === 'bullet'
          ? 'justify'
          : 'left';
      const indentPx = blk.type === 'paragraph' && l.hasIndent ? Math.min(18, w * 0.08) : 0;

      const fitted = fitTextInBox(text, font, w, allowedH, idealSize, minSize, indentPx);
      const color =
        blk.type === 'title' || blk.type === 'heading'
          ? rgb(0.06, 0.09, 0.16)
          : blk.type === 'affiliation' || blk.type === 'copyright'
            ? rgb(0.22, 0.27, 0.35)
            : rgb(0.08, 0.09, 0.13);

      // Baseline starts cleanly inside the top of the original bounding box
      const ascenderOffset = fitted.fontSize * 0.86;
      for (let li = 0; li < fitted.wrapped.length; li++) {
        const baselineY = yTop - ascenderOffset - li * fitted.step;
        if (baselineY < box.y + 4) break;
        drawAlignedLine(page, fitted.wrapped[li], {
          x,
          y: baselineY,
          boxW: w,
          font,
          fontSize: fitted.fontSize,
          color,
          align,
          indentPx
        });
      }
      blocksPlaced++;
    }
  }

  let finalBytes = await pdfDoc.save({ useObjectStreams: true });

  // Stage 2b: Optional Bilingual Dual-Page Vector Spread (Original Left | Translated Right)
  if (bilingual) {
    const dualDoc = await PDFDocument.create();
    const origDoc = await PDFDocument.load(originalPdfBytes, { ignoreEncryption: true });
    const transDoc = await PDFDocument.load(finalBytes, { ignoreEncryption: true });
    const n = Math.min(origDoc.getPageCount(), transDoc.getPageCount());

    for (let i = 0; i < n; i++) {
      const [embOrig] = await dualDoc.embedPages([origDoc.getPage(i)]);
      const [embTrans] = await dualDoc.embedPages([transDoc.getPage(i)]);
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
    finalBytes = await dualDoc.save({ useObjectStreams: true });
  }

  const safeBase =
    String(doc?.title || 'PPP_Translate_Paper')
      .replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF _-]+/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 64) || 'PPP_Translate_Paper';

  return {
    bytes: new Uint8Array(finalBytes),
    filename: bilingual ? `${safeBase}_song_ngu_goc.pdf` : `${safeBase}_inplace.pdf`,
    pageCount: pages.length,
    blocksPlaced,
    usedMuPdf
  };
}

module.exports = { generateInPlaceTranslatedPdf };
