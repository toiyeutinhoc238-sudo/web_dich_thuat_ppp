/**
 * Publication-Grade Reflowable PDF Mirror Engine v4
 * - Left pane renders pixel-faithful original PDF pages via PDF.js <canvas>
 * - Right pane reconstructs clean, 100% uniform-font, zero-clip, zero-overlap A4 academic sheets:
 *   * High-DPI cropped original Logos, Raster Charts (Figures 2-7) & Vector Flowcharts (Figure 1)
 *   * Native structured HTML Tables reconstructed directly from real PDF gridlines (Table 1, Table 2)
 *   * Authentic Journal Masthead, | ARTICLE / ABSTRACT accent bars, Bold Titles/Authors, Italic Affiliations
 *   * Properly separated Indented Paragraphs, Hanging-Indent Bullet Lists & Numbered/APA References ([1]..[19])
 *   * Exact spatial bounding boxes preserved on every block for Left <-> Right hover cross-highlighting!
 */
import { regroupTableTexts } from './table-ai.js';
import { doubledMathCount, repairMathTextMap } from './math-tounicode.mjs';
import { pickArticleTitle } from './article-title.mjs';
import { findAuthorGrid, runsOnInGrid, gridBlockType } from './author-grid.mjs';
import { clippedAwayItems } from './clipped-text.mjs';
import { repairLegacyPdfItems, normalizeDisguisedSpaces, repairShiftedCidItems, repairMathsGlyphs, computeGarbledScore, looksShiftGarbled, stitchMultipageTables, guardFragmentedMathBlocks } from './pdf-hard-shield.js';
import { drawAhead, withFontNames } from './page-pool.mjs';
import { pageWorkerCount } from './device-profile.mjs';

let pdfJsPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Không thể tải ${src}`));
    document.head.appendChild(s);
  });
}

export async function ensurePdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  if (!pdfJsPromise) {
    pdfJsPromise = loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js').then(() => {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }
      return window.pdfjsLib;
    });
  }
  return pdfJsPromise;
}

function makeBlockId(pageNum, idx, docTag = '') {
  return docTag ? `pdf-${docTag}-p${pageNum}-b${idx}` : `pdf-p${pageNum}-b${idx}`;
}

/**
 * Splits every assembled text line back into cell-sized segments (by horizontal gaps / vertical borders), so words
 * from neighbouring table columns or boxes that merely share a baseline are never fused into one label.
 */
function splitLinesIntoCellSegments(allLines, pagePixels = null, pageW = 0, pageH = 0) {
  const segments = [];
  for (const ln of allLines) {
    const its = (ln.items || []).filter((it) => it.str && it.str.trim()).sort((a, b) => a.x - b.x);
    if (its.length <= 1) {
      segments.push(ln);
      continue;
    }
    let cur = [its[0]];
    const flush = () => {
      const x = Math.min(...cur.map((i) => i.x));
      const right = Math.max(...cur.map((i) => i.right));
      const y = Math.min(...cur.map((i) => i.y));
      const bottom = Math.max(...cur.map((i) => i.bottom));
      segments.push({
        ...ln,
        origin: ln,
        x,
        right,
        y,
        bottom,
        width: right - x,
        height: bottom - y,
        text: cur.map((i) => i.str).join('').replace(/\s+/g, ' ').trim()
      });
    };
    for (let k = 1; k < its.length; k++) {
      const prev = cur[cur.length - 1];
      const it = its[k];
      const fsz = Math.max(it.fontSize || 10, prev.fontSize || 10);
      const gap = it.x - prev.right;
      const border =
        pagePixels && gap > 2 && hasVerticalBorderBetween(pagePixels, pageW, pageH, prev.right, it.x, Math.min(prev.y, it.y), Math.max(prev.bottom, it.bottom));
      const bothWords = /[A-Za-zÀ-ỹ]/.test(prev.str) && /[A-Za-zÀ-ỹ]/.test(it.str);
      const splitGap = bothWords ? fsz * 1.55 : fsz * 1.05;
      if (gap > splitGap || border) {
        flush();
        cur = [it];
      } else cur.push(it);
    }
    flush();
  }
  return segments;
}

/**
 * Collects the text labels that sit INSIDE a cropped figure/table image, merged into label groups
 * (multi-line labels become one phrase), with coordinates in the cropped image's pixel space.
 */
const wordCount = (t) => (String(t).match(/\S+/g) || []).length;

function collectFigureTexts(allLines, origin, imgW, imgH, pagePixels = null, pageW = 0, pageH = 0, maxLabels = 120, tableMode = false, segOut = null) {
  const segments = splitLinesIntoCellSegments(allLines, pagePixels, pageW, pageH);
  const inside = segments
    .filter((ln) => {
      const cx = ln.x + ln.width * 0.5;
      const cy = ln.y + ln.height * 0.5;
      return cx >= origin.x && cx <= origin.x + imgW && cy >= origin.y && cy <= origin.y + imgH && ln.text.trim();
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);

  // raw text-line pieces (image pixels): the Table AI regroups these by the table's real cells
  if (segOut) {
    for (const ln of inside) {
      segOut.push({ x: ln.x - origin.x, y: ln.y - origin.y, w: ln.width, h: ln.height, text: ln.text.trim(), fs: ln.fontSize || ln.height, bold: Boolean(ln.isBold), italic: Boolean(ln.isItalic) });
    }
  }

  const groups = [];
  for (const ln of inside) {
    const g = groups.find((gr) => {
      const last = gr.lines[gr.lines.length - 1];
      const gap = ln.y - last.bottom;
      const sameSize = Math.abs((ln.fontSize || 0) - (last.fontSize || 0)) <= 1.5;
      const fsz = ln.fontSize || 10;
      // Same cell/label only: shared left edge, or shared centre line (centred labels) — and a tight line gap.
      const leftAligned = Math.abs(ln.x - last.x) <= fsz * 0.45;
      const centred = Math.abs((ln.x + ln.right) / 2 - (last.x + last.right) / 2) <= fsz * 0.45 && Math.abs(ln.x - last.x) > fsz * 0.45;
      const hOverlap = Math.min(ln.right, last.right) - Math.max(ln.x, last.x) > Math.min(ln.width, last.width) * 0.5;
      // Table rows: short stacked labels that each have a neighbour cell on the same line are separate rows, never one multi-line label
      if (tableMode && wordCount(last.text) <= 3) {
        const rowMate = inside.some(
          (o) => o !== ln && o !== last && Math.abs(o.y + o.height / 2 - (ln.y + ln.height / 2)) <= Math.max(ln.height, 6) * 0.5 && (o.x >= ln.right - 2 || o.right <= ln.x + 2)
        );
        if (rowMate) return false;
      }
      return sameSize && (leftAligned || centred) && hOverlap && gap >= -3 && gap <= fsz * 0.38;
    });
    if (g) g.lines.push(ln);
    else groups.push({ lines: [ln] });
  }

  return groups.slice(0, maxLabels).map((g) => {
    const x = Math.min(...g.lines.map((l) => l.x));
    const right = Math.max(...g.lines.map((l) => l.right));
    const y = Math.min(...g.lines.map((l) => l.y));
    const bottom = Math.max(...g.lines.map((l) => l.bottom));
    const text = g.lines
      .map((l) => l.text.trim())
      .reduce((acc, cur) => (acc.endsWith('-') && /^[a-z]/.test(cur) ? acc.slice(0, -1) + cur : `${acc} ${cur}`.trim()), '')
      .replace(/\s+/g, ' ');
    const leftAligned = g.lines.length >= 2 && g.lines.every((l) => Math.abs(l.x - x) <= 2);
    return {
      x: Math.round(x - origin.x),
      y: Math.round(y - origin.y),
      w: Math.round(right - x),
      h: Math.round(bottom - y),
      text,
      fs: Math.round((g.lines[0].fontSize || (bottom - y)) * 10) / 10,
      bold: Boolean(g.lines[0].isBold),
      italic: Boolean(g.lines[0].isItalic),
      align: leftAligned ? 'left' : 'center'
    };
  });
}

/** The picture of an off-screen canvas; the canvas is freed right after (iOS caps the memory of all canvases together). */
function takeImage(canvas, type, quality) {
  const url = canvas.toDataURL(type, quality);
  canvas.width = canvas.height = 0;
  return url;
}

function cropCanvasRegion(sourceCanvas, x, y, w, h, pad = 4, asJpeg = false) {
  const sx = Math.max(0, Math.floor(x - pad));
  const sy = Math.max(0, Math.floor(y - pad));
  const sw = Math.min(sourceCanvas.width - sx, Math.ceil(w + pad * 2));
  const sh = Math.min(sourceCanvas.height - sy, Math.ceil(h + pad * 2));
  if (sw < 16 || sh < 16) return null;

  const off = document.createElement('canvas');
  off.width = sw;
  off.height = sh;
  const ctx = off.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sw, sh);
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  // Large (hi-res) figures: high-quality JPEG keeps stored documents small; small crops stay lossless PNG
  if (asJpeg) return takeImage(off, 'image/jpeg', 0.85);
  return sw * sh > 1300000 ? takeImage(off, 'image/jpeg', 0.92) : takeImage(off, 'image/png');
}

/* Figures are re-rendered straight from the PDF so their width reaches ~1080p (1920px): charts/diagrams stay crisp zoomed, printed, exported */
const FIG_TARGET_W = 1920;
const FIG_MAX_H = 2400;
const FIG_MAX_SCALE = 5;
/**
 * Render only the figure rectangle (base-pixel coords at baseScale, same rect the normal crop uses) at k× resolution.
 * Returns { url, ratio } or null when the figure is already big enough.
 */
async function renderFigureHiRes(page, baseScale, baseCanvasW, baseCanvasH, fx, fy, fw, fh, wantedK = 0, viewRotation = 0) {
  const ox = Math.max(0, Math.floor(fx - 1));
  const oy = Math.max(0, Math.floor(fy - 1));
  const ow = Math.min(baseCanvasW - ox, Math.ceil(fw + 2));
  const oh = Math.min(baseCanvasH - oy, Math.ceil(fh + 2));
  if (ow < 16 || oh < 16) return null;
  let k = wantedK || Math.min(FIG_MAX_SCALE, FIG_TARGET_W / ow, FIG_MAX_H / oh);
  if (k < 1.05) return null;
  const vp = page.getViewport({ scale: baseScale * k, rotation: ((page.rotate || 0) + viewRotation) % 360, offsetX: -ox * k, offsetY: -oy * k });
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(ow * k));
  cv.height = Math.max(1, Math.round(oh * k));
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ intent: 'print', canvasContext: ctx, viewport: vp }).promise;
  const url = cropCanvasRegion(cv, 0, 0, cv.width, cv.height, 0);
  const ratio = cv.width / ow;
  cv.width = cv.height = 0;
  return url ? { url, ratio } : null;
}

/**
 * A page whose text is mostly printed sideways (a landscape table set on a portrait page, text rotated 90 degrees): returns the extra clockwise
 * rotation (90 or 270) that makes its lines run left to right, or 0. Small rotated labels (chart axes, margin stamps) never reach the threshold.
 */
function detectSidewaysText(items, viewport) {
  const Util = window.pdfjsLib?.Util;
  if (!Util || !viewport) return 0;
  let up = 0;
  let down = 0;
  let flat = 0;
  for (const it of items || []) {
    const str = it.str ? it.str.trim() : '';
    if (!str) continue;
    const tx = Util.transform(viewport.transform, it.transform);
    if (Math.abs(tx[1]) > Math.abs(tx[0]) * 0.45) {
      if (tx[1] < 0) up += str.length;
      else down += str.length;
    } else {
      flat += str.length;
    }
  }
  const side = up + down;
  if (side < 120 || side < (side + flat) * 0.6) return 0;
  return up >= down ? 90 : 270; // text reading bottom-to-top turns upright when the page is turned 90 degrees clockwise
}

/* ==========================================================================
   1. RASTER IMAGE & FORM XOBJECT REGION EXTRACTION
   ========================================================================== */
/**
 * getOperatorList() makes pdf.js read the whole page a second time. The list it built to draw the page says the same about
 * images, unless that list was rewritten for drawing (a run of many small images joined into one operator) or annotations
 * are involved (what is drawn "for print" is not what is shown on screen).
 */
export function drawnListMatches(drawn, annotations, OPS) {
  if (!drawn?.lastChunk || !annotations || !OPS) return false;
  const differs = new Set([OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintImageMaskXObjectGroup, OPS.paintInlineImageXObjectGroup, OPS.beginAnnotation]);
  return !drawn.fnArray.some((fn) => differs.has(fn)) && annotations.every((a) => a.subtype === 'Link' && !a.hasAppearance);
}

/** Draws the page and hands back the operator list pdf.js drew from (null when its build does not keep it where 3.x does). */
async function drawPage(page, canvasContext, viewport) {
  const before = new Set(page._intentStates?.values());
  const task = page.render({ intent: 'print', canvasContext, viewport });
  // the list exists as soon as render() returns, and pdf.js lets go of it the moment the page is drawn
  const state = [...(page._intentStates?.values() || [])].find((st) => !before.has(st));
  await task.promise;
  return state?.operatorList || null;
}

async function extractImageRegions(page, viewport, drawn = null) {
  const raw = [];
  const thin = [];
  let fullPage = false; // one picture over the whole page: a scan, or a page that is a picture
  const OPS = window.pdfjsLib?.OPS;
  const Util = window.pdfjsLib?.Util;
  if (!OPS || !Util) return raw;

  try {
    const annotations = drawn ? await page.getAnnotations().catch(() => null) : null;
    const opList = drawnListMatches(drawn, annotations, OPS) ? drawn : await page.getOperatorList();
    let ctm = [...viewport.transform];
    const stack = [];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        if (stack.length > 0) ctm = stack.pop();
      } else if (fn === OPS.paintFormXObjectBegin) {
        stack.push([...ctm]);
        if (Array.isArray(args?.[0]) && args[0].length === 6) {
          ctm = Util.transform(ctm, args[0]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        if (stack.length > 0) ctm = stack.pop();
      } else if (fn === OPS.transform && Array.isArray(args)) {
        ctm = Util.transform(ctm, args);
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageXObjectRepeat
      ) {
        const pts = [
          Util.applyTransform([0, 0], ctm),
          Util.applyTransform([1, 0], ctm),
          Util.applyTransform([0, 1], ctm),
          Util.applyTransform([1, 1], ctm)
        ];
        const x = Math.max(0, Math.min(...pts.map((p) => p[0])));
        const right = Math.min(viewport.width, Math.max(...pts.map((p) => p[0])));
        const y = Math.max(0, Math.min(...pts.map((p) => p[1])));
        const bottom = Math.min(viewport.height, Math.max(...pts.map((p) => p[1])));
        const w = right - x;
        const h = bottom - y;

        const isFullPageBg = w > viewport.width * 0.88 && h > viewport.height * 0.88;
        if (isFullPageBg) fullPage = true;
        if (w >= 26 && h >= 22 && !isFullPageBg) {
          raw.push({ x, y, right, bottom, w, h });
        } else if (w >= 60 && h >= 6 && !isFullPageBg) {
          // thin raster strip (e.g. a caption baked into an image): kept only if it touches a real figure (see below)
          thin.push({ x, y, right, bottom, w, h });
        }
      } else if (fn === OPS.paintImageMaskXObject) {
        // black-and-white scans are often painted as a stencil: it only counts for telling a scanned page
        const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map((q) => Util.applyTransform(q, ctm));
        const w = Math.max(...pts.map((q) => q[0])) - Math.min(...pts.map((q) => q[0]));
        const h = Math.max(...pts.map((q) => q[1])) - Math.min(...pts.map((q) => q[1]));
        if (w > viewport.width * 0.88 && h > viewport.height * 0.88) fullPage = true;
      }
    }
  } catch {
    // ignore
  }

  // Thin strips glued to a figure (caption image under a chart) join that figure so it is cropped & OCR-translated with it
  for (const t of thin) {
    const host = raw.find(
      (r) => r.h >= 58 && t.x <= r.right + 6 && t.right >= r.x - 6 && t.y <= r.bottom + 24 && t.bottom >= r.y - 6
    );
    if (host) raw.push(t);
  }

  // Merge overlapping or tightly adjacent image tiles (common in exported charts/logos)
  const merged = [];
  for (const r of raw) {
    const hit = merged.find(
      (m) =>
        r.x <= m.right + 12 &&
        r.right >= m.x - 12 &&
        r.y <= m.bottom + 12 &&
        r.bottom >= m.y - 12
    );
    if (hit) {
      hit.x = Math.min(hit.x, r.x);
      hit.y = Math.min(hit.y, r.y);
      hit.right = Math.max(hit.right, r.right);
      hit.bottom = Math.max(hit.bottom, r.bottom);
      hit.w = hit.right - hit.x;
      hit.h = hit.bottom - hit.y;
    } else {
      merged.push({ ...r });
    }
  }
  // (a scan cut into strips merges into one region of the size of the page)
  merged.fullPage = fullPage || merged.some((m) => m.w > viewport.width * 0.88 && m.h > viewport.height * 0.88);
  return merged;
}

/** True when all of the page's text sits in its top and bottom margins: a stamp, a running head, a page number. */
function textOnlyInMargins(items, viewport) {
  const Util = window.pdfjsLib?.Util;
  if (!Util) return false;
  return (items || []).every((it) => {
    if (!(it.str || '').trim()) return true;
    const y = Util.transform(viewport.transform, it.transform)[5] / viewport.height;
    return y < 0.1 || y > 0.9;
  });
}

/** More text than this is a page with a text layer of its own, not a scan that only carries a stamp. */
const SCAN_STAMP_MAX_CHARS = 200;

/** The picture of a whole page whose words the text layer cannot give: they are read by OCR when the document is translated. */
function pageScanBlock(canvas, pageNum, docTag) {
  return {
    id: makeBlockId(pageNum, 'scan', docTag),
    type: 'figure',
    isPageScan: true,
    figOcr: true, // not a diagram: the reader of figure labels leaves it alone
    source: '',
    translated: '',
    edited: false,
    imageUrl: canvas.toDataURL('image/jpeg', 0.85),
    pdfLayout: { page: pageNum, xPct: 0, yPct: 0, wPct: 100, hPct: 100, isBold: false, isItalic: false, hasIndent: false, bandIndex: 0, colZone: 'full', colIndex: -1, colCount: 1 }
  };
}

function isPointInRegions(cx, cy, regions, pad = 4) {
  for (const r of regions) {
    if (cx >= r.x - pad && cx <= r.right + pad && cy >= r.y - pad && cy <= r.bottom + pad) return true;
  }
  return false;
}

/* ==========================================================================
   2. CANVAS PIXEL HELPERS (Table Gridlines & Vector Flowchart Bounding Box)
   ========================================================================== */
/**
 * A page printed on tinted paper (cream, light grey, light blue): the pixel analysis (shaded tables, figures, rules, scans) looks for ink on WHITE paper,
 * so every pixel of the page would count as "tinted" and the whole body of the page became one table picture. Bring the paper colour to white first
 * (the picture crops are cut from the canvas itself and keep their real colours). Returns true when the buffer was changed.
 */
function whitenPaperBackground(px, w, h) {
  if (!px || w < 40 || h < 40) return false;
  const bins = new Map();
  let total = 0;
  const take = (x, y) => {
    const i = (y * w + x) * 4;
    const key = ((px[i] >> 3) << 10) | ((px[i + 1] >> 3) << 5) | (px[i + 2] >> 3);
    let b = bins.get(key);
    if (!b) {
      b = { n: 0, r: 0, g: 0, b: 0 };
      bins.set(key, b);
    }
    b.n++;
    b.r += px[i];
    b.g += px[i + 1];
    b.b += px[i + 2];
    total++;
  };
  const mx = Math.max(2, Math.round(w * 0.012));
  const my = Math.max(2, Math.round(h * 0.01));
  for (let y = 0; y < h; y += 5) {
    for (let x = 0; x < mx; x += 2) {
      take(x, y);
      take(w - 1 - x, y);
    }
  }
  for (let x = 0; x < w; x += 5) {
    for (let y = 0; y < my; y += 2) {
      take(x, y);
      take(x, h - 1 - y);
    }
  }
  let best = null;
  for (const b of bins.values()) if (!best || b.n > best.n) best = b;
  if (!best || best.n < total * 0.6) return false; // no single paper colour along the margins (full-bleed picture, cover)
  const r0 = best.r / best.n;
  const g0 = best.g / best.n;
  const b0 = best.b / best.n;
  const lo = Math.min(r0, g0, b0);
  if (lo >= 246 || lo < 150) return false; // already white paper, or a dark page
  const kr = 255 / r0;
  const kg = 255 / g0;
  const kb = 255 / b0;
  for (let i = 0; i < px.length; i += 4) {
    px[i] = px[i] * kr; // Uint8ClampedArray: rounds and clamps at 255
    px[i + 1] = px[i + 1] * kg;
    px[i + 2] = px[i + 2] * kb;
  }
  return true;
}

function getPixelLuma(data, width, x, y) {
  const idx = (y * width + x) * 4;
  return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
}

function hasVerticalBorderBetween(pagePixels, canvasW, canvasH, x1, x2, yTop, yBot) {
  const startX = Math.max(0, Math.floor(x1) + 1);
  const endX = Math.min(canvasW - 1, Math.ceil(x2) - 1);
  if (endX < startX) return false;
  const startY = Math.max(0, Math.floor(yTop) - 2);
  const endY = Math.min(canvasH - 1, Math.ceil(yBot) + 2);
  const h = endY - startY + 1;
  if (h < 6) return false;

  for (let x = startX; x <= endX; x++) {
    let dark = 0;
    for (let y = startY; y <= endY; y++) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 165) dark++;
    }
    if (dark / h >= 0.7) return true;
  }
  return false;
}

function hasHorizontalBorderBetween(pagePixels, canvasW, canvasH, xLeft, xRight, y1, y2) {
  const startY = Math.max(0, Math.floor(y1));
  const endY = Math.min(canvasH - 1, Math.ceil(y2));
  if (endY < startY) return false;
  const startX = Math.max(0, Math.floor(xLeft));
  const endX = Math.min(canvasW - 1, Math.ceil(xRight));
  const w = endX - startX + 1;
  if (w < 12) return false;

  const stepX = w > 120 ? 2 : 1;
  const samples = Math.ceil(w / stepX);
  for (let y = startY; y <= endY; y++) {
    let dark = 0;
    let lightAboveOrBelow = 0;
    const yUp = Math.max(0, y - 4);
    const yDn = Math.min(canvasH - 1, y + 4);
    for (let x = startX; x <= endX; x += stepX) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 165) {
        dark++;
        if (getPixelLuma(pagePixels, canvasW, x, yUp) > 195 || getPixelLuma(pagePixels, canvasW, x, yDn) > 195) {
          lightAboveOrBelow++;
        }
      }
    }
    // Genuine horizontal divider rule contrasts against light paper above or below (not solid dark cover backgrounds!)
    if (dark / samples >= 0.5 && lightAboveOrBelow / Math.max(1, dark) >= 0.5) return true;
  }
  return false;
}

function sampleBgSaturation(pagePixels, canvasW, canvasH, x, y, w, h) {
  // Sample 5 points just above the glyph ascenders (never a single pixel on top of ClearType text!)
  const sampleY = Math.max(0, Math.min(canvasH - 1, Math.round(y - 2)));
  const sats = [];
  for (let i = 1; i <= 5; i++) {
    const sx = Math.max(0, Math.min(canvasW - 1, Math.round(x + (w * i) / 6)));
    const idx = (sampleY * canvasW + sx) * 4;
    const r = pagePixels[idx], g = pagePixels[idx + 1], b = pagePixels[idx + 2];
    sats.push(Math.max(r, g, b) - Math.min(r, g, b));
  }
  sats.sort((a, b) => a - b);
  return sats[2]; // median saturation across line width
}

/**
 * Finds exact gridline positions (row Y lines & column X lines) inside a bordered table bounding box
 * so we reconstruct a 100% REAL native HTML <table> instead of floating boxes!
 */
const SUB_MAP = Object.fromEntries(
  Object.entries({ '0': '\u2080', '1': '\u2081', '2': '\u2082', '3': '\u2083', '4': '\u2084', '5': '\u2085', '6': '\u2086', '7': '\u2087', '8': '\u2088', '9': '\u2089', '+': '\u208A', '\u2212': '\u208B', '-': '\u208B', '=': '\u208C', '(': '\u208D', ')': '\u208E', a: '\u2090', e: '\u2091', h: '\u2095', i: '\u1D62', j: '\u2C7C', k: '\u2096', l: '\u2097', m: '\u2098', n: '\u2099', o: '\u2092', p: '\u209A', r: '\u1D63', s: '\u209B', t: '\u209C', u: '\u1D64', v: '\u1D65', x: '\u2093', '\u03B2': '\u1D66', '\u03B3': '\u1D67', '\u03C1': '\u1D68', '\u03C6': '\u1D69', '\u03C7': '\u1D6A', ' ': ' ' })
);
const SUP_MAP = Object.fromEntries(
  Object.entries({ '0': '\u2070', '1': '\u00B9', '2': '\u00B2', '3': '\u00B3', '4': '\u2074', '5': '\u2075', '6': '\u2076', '7': '\u2077', '8': '\u2078', '9': '\u2079', '+': '\u207A', '\u2212': '\u207B', '-': '\u207B', '=': '\u207C', '(': '\u207D', ')': '\u207E', ',': ',', a: '\u1D43', b: '\u1D47', c: '\u1D9C', d: '\u1D48', e: '\u1D49', f: '\u1DA0', g: '\u1D4D', h: '\u02B0', i: '\u2071', j: '\u02B2', k: '\u1D4F', l: '\u02E1', m: '\u1D50', n: '\u207F', o: '\u1D52', p: '\u1D56', r: '\u02B3', s: '\u02E2', t: '\u1D57', u: '\u1D58', v: '\u1D5B', w: '\u02B7', x: '\u02E3', y: '\u02B8', z: '\u1DBB', ' ': ' ', A: '\u1D2C', B: '\u1D2E', D: '\u1D30', E: '\u1D31', G: '\u1D33', H: '\u1D34', I: '\u1D35', J: '\u1D36', K: '\u1D37', L: '\u1D38', M: '\u1D39', N: '\u1D3A', O: '\u1D3C', P: '\u1D3E', R: '\u1D3F', T: '\u1D40', U: '\u1D41', V: '\u2C7D', W: '\u1D42' })
);
/** Inline sub/superscript text (e.g. the k in s_k) as Unicode sub/superscript characters; unchanged when a character has no such form. */
function toScriptText(str, role) {
  const map = role === 'sub' ? SUB_MAP : SUP_MAP;
  const base = String(str).normalize('NFKC');
  let out = '';
  for (const ch of base) {
    const m = map[ch];
    if (!m) return str;
    out += m;
  }
  return out;
}

/**
 * A sub/superscript letter with no Unicode script form (D_R must not turn into "DR") ends up as _{R} / ^{T}. While the page
 * is analysed it is held as ONE letter, so that every width and length rule reads the same text as without the mark.
 */
const HELD_BASE = 0xa500; // Vai syllables: letters of one UTF-16 unit that no paper here is written in
const heldCodes = new Map();
const heldMarks = []; // placeholder number -> [sign, letter]
function holdMark(sign, ch) {
  let n = heldCodes.get(sign + ch);
  if (n === undefined) {
    if (heldMarks.length >= 0x140) return ch;
    n = heldMarks.push([sign, ch]) - 1;
    heldCodes.set(sign + ch, n);
  }
  return String.fromCharCode(HELD_BASE + n);
}
function toScriptMark(str, role) {
  const conv = toScriptText(str, role);
  if (conv !== str) return conv;
  const map = role === 'sub' ? SUB_MAP : SUP_MAP;
  const run = str.trim();
  const letters = run.normalize('NFKC');
  if (!/^\p{L}{1,4}$/u.test(letters) || ![...letters].every((c) => map[c.toLowerCase()])) return str;
  const held = [...run].map((c) => holdMark(role === 'sub' ? '_' : '^', c)).join('');
  return `${held}${/\s$/.test(str) ? ' ' : ''}`;
}
/** Held letters -> _{..} / ^{..}; neighbours of the same kind share one mark. */
function spellMarks(text) {
  return text.replace(/[\ua500-\ua63f]+/g, (run) => {
    let out = '';
    let open = '';
    for (const ch of run) {
      const held = heldMarks[ch.charCodeAt(0) - HELD_BASE];
      const sign = held ? held[0] : '';
      if (sign !== open) {
        if (open) out += '}';
        if (sign) out += `${sign}{`;
        open = sign;
      }
      out += held ? held[1] : ch;
    }
    return open ? `${out}}` : out;
  });
}
/** spellMarks over every string held by the blocks and pages, in place (canvases and binary data are left alone). */
function spellAllMarks(value) {
  if (typeof value === 'string') return spellMarks(value);
  if (Array.isArray(value)) for (let i = 0; i < value.length; i++) value[i] = spellAllMarks(value[i]);
  else if (value && Object.getPrototypeOf(value) === Object.prototype) for (const k of Object.keys(value)) value[k] = spellAllMarks(value[k]);
  return value;
}

// a stretched vector arrow arrives as several copies, sometimes ahead of its letters: one arrow, after them
function tidyArrows(text) {
  return text.replace(/([\u20D0-\u20F0])\1+/g, '$1').replace(/(^|\s)([\u20D0-\u20F0])\s?(\p{L}{1,4})/gu, '$1$3$2');
}

// letters of a maths font (F, RGB, alpha as U+1D400...): two UTF-16 units each, so their length is counted in characters
const MATH_RUN_RE = /^[\u{1D400}-\u{1D7FF}\u210E]+$/u;

/**
 * Finds thin horizontal rules (table borders / booktabs lines) between y0 and y1.
 * Returns [{x0,x1,y0,y1}] sorted by y. Several rules can share a row (two tables side by side).
 */
function findHorizontalRules(pagePixels, pageW, pageH, y0, y1, minLen) {
  const out = [];
  const ya = Math.max(0, Math.floor(y0));
  const yb = Math.min(pageH - 1, Math.ceil(y1));
  let active = [];
  const closeRule = (r) => {
    if (r.y1 - r.y0 <= 5) out.push({ x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1 });
  };
  for (let y = ya; y <= yb + 1; y++) {
    const runs = [];
    if (y <= yb) {
      let curL = -1;
      let lastDark = -1;
      let gap = 0;
      for (let x = 8; x < pageW - 8; x++) {
        if (getPixelLuma(pagePixels, pageW, x, y) < 178) {
          if (curL < 0) curL = x;
          lastDark = x;
          gap = 0;
        } else if (curL >= 0 && ++gap > 2) {
          if (lastDark - curL + 1 >= minLen) runs.push([curL, lastDark]);
          curL = -1;
          gap = 0;
        }
      }
      if (curL >= 0 && lastDark - curL + 1 >= minLen) runs.push([curL, lastDark]);
    }
    const next = [];
    for (const run of runs) {
      const hit = active.find((r) => Math.min(r.x1, run[1]) - Math.max(r.x0, run[0]) >= 0.8 * Math.min(r.x1 - r.x0, run[1] - run[0]));
      if (hit) {
        hit.y1 = y;
        hit.x0 = Math.min(hit.x0, run[0]);
        hit.x1 = Math.max(hit.x1, run[1]);
        hit.seen = true;
        next.push(hit);
      } else {
        next.push({ x0: run[0], x1: run[1], y0: y, y1: y, seen: true });
      }
    }
    for (const r of active) if (!next.includes(r)) closeRule(r);
    active = next;
  }
  return out.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

/** A reconstructed table is only trusted when no cell looks like several rows fused together. */
function isTableTrustworthy(src) {
  if (!src || !Array.isArray(src.headers)) return false;
  // Merged rows show up as cells holding a whole run of numbers (several table rows fused into one cell)
  const numTok = /^[+\u2212\-\u2013]?\d[\d.,]*[%\u2020\u2217*]?$|^\[[^\]]*\]$/;
  const cells = [...src.headers, ...(src.rows || []).flat()].map((c) => String(c == null ? '' : c).replace(/\s+/g, ' ').trim());
  if (!cells.length) return false;
  for (const c of cells) {
    if (c.length > 900) return false;
    const toks = c.split(' ');
    if (toks.filter((t) => numTok.test(t)).length > 9 || toks.filter((t) => /\d/.test(t)).length > 8) return false;
  }
  if (src.headers.some((h) => String(h).length > 900)) return false;
  // Broken CMap glyphs (� / cid:) or mass empty cells (>= 42% blank body cells) prove a missing numeric font
  // or complex multi-span structure: reject native HTML table so it stays a pixel-exact table image preserving 100% of numbers!
  if (cells.some((c) => c.includes('�') || /\(cid:\d+\)/i.test(c))) return false;
  const bodyRows = Array.isArray(src.rows) ? src.rows : [];
  if (bodyRows.length >= 2) {
    const bodyCells = bodyRows.flat().map((c) => String(c == null ? '' : c).replace(/\s+/g, ' ').trim());
    const emptyBody = bodyCells.filter((c) => !c).length;
    if (bodyCells.length >= 6 && emptyBody / bodyCells.length >= 0.42) return false;
  }
  const shiftedHdrHits = src.headers.filter((h) => /(?:\.7&|\b25\b.*\.7&|\b(?:Có|Không)\s+Q\b)/.test(String(h || ''))).length;
  if (shiftedHdrHits >= 2) return false;
  return true;
}

function detectTableGrid(pagePixels, canvasW, canvasH, region, extraTop = 26) {
  // Scan full page width horizontally so short rightmost cells never miss the table's right border
  const scanX0 = 14;
  const scanX1 = canvasW - 15;
  const y0 = Math.max(0, Math.floor(region.y - extraTop));
  const y1 = Math.min(canvasH - 1, Math.ceil(region.bottom + 28));
  const minLineSpan = Math.max(160, canvasW * 0.38);

  // Detect all horizontal gridlines by finding contiguous dark runs spanning >= minLineSpan
  const rawRows = [];
  for (let y = y0; y <= y1; y++) {
    let bestLen = 0, bestL = 0, bestR = 0;
    let curL = -1, lastDark = -1, gap = 0;
    for (let x = scanX0; x <= scanX1; x++) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 178) {
        if (curL < 0) curL = x;
        lastDark = x;
        gap = 0;
      } else if (curL >= 0) {
        gap++;
        if (gap > 3) {
          const len = lastDark - curL + 1;
          if (len > bestLen) { bestLen = len; bestL = curL; bestR = lastDark; }
          curL = -1;
          gap = 0;
        }
      }
    }
    if (curL >= 0) {
      const len = lastDark - curL + 1;
      if (len > bestLen) { bestLen = len; bestL = curL; bestR = lastDark; }
    }
    if (bestLen >= minLineSpan && bestR >= region.x && bestL <= region.right) {
      rawRows.push({ y, left: bestL, right: bestR });
    }
  }

  const rowLines = clusterCoords(rawRows.map((r) => r.y), 6);
  const tLeftBound = rawRows.length
    ? Math.max(8, Math.min(...rawRows.map((r) => r.left)) - 4)
    : Math.max(8, Math.floor(region.x - 28));
  const tRightBound = rawRows.length
    ? Math.min(canvasW - 9, Math.max(...rawRows.map((r) => r.right)) + 4)
    : Math.min(canvasW - 9, Math.ceil(region.right + 80));

  const tTop = rowLines.length >= 2 ? rowLines[0] : y0;
  const tBot = rowLines.length >= 2 ? rowLines[rowLines.length - 1] : y1;
  const tH = Math.max(12, tBot - tTop + 1);

  const rawColXs = [];
  for (let x = tLeftBound; x <= tRightBound; x++) {
    let dark = 0;
    for (let y = tTop; y <= tBot; y += 2) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 178) dark++;
    }
    if (dark / Math.ceil(tH / 2) >= 0.48) rawColXs.push(x);
  }
  const colLines = clusterCoords(rawColXs, 8);

  return { rowLines, colLines };
}

function clusterCoords(arr, tol = 6) {
  if (!arr.length) return [];
  const out = [];
  let sum = arr[0], count = 1, prev = arr[0];
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] - prev <= tol) {
      sum += arr[i];
      count++;
    } else {
      out.push(Math.round(sum / count));
      sum = arr[i];
      count = 1;
    }
    prev = arr[i];
  }
  out.push(Math.round(sum / count));
  return out;
}

/**
 * Detects a pure vector diagram/flowchart bounding box between `yTop` and `yBottom`
 * (e.g. Page 3's blue Figure 1 flowchart) by scanning non-white pixels on the canvas.
 */
function findVectorArtworkBounds(pagePixels, canvasW, canvasH, yTop, yBottom, xMin = 20, xMax = canvasW - 20) {
  const sY = Math.max(0, Math.floor(yTop));
  const eY = Math.min(canvasH - 1, Math.ceil(yBottom));
  const sX = Math.max(0, Math.floor(xMin));
  const eX = Math.min(canvasW - 1, Math.ceil(xMax));
  if (eY - sY < 24 || eX - sX < 30) return null;

  let minX = eX, maxX = sX, minY = eY, maxY = sY;
  let nonWhiteCount = 0;

  for (let y = sY; y <= eY; y += 2) {
    for (let x = sX; x <= eX; x += 2) {
      const idx = (y * canvasW + x) * 4;
      const r = pagePixels[idx], g = pagePixels[idx + 1], b = pagePixels[idx + 2];
      if (r < 242 || g < 242 || b < 242) {
        nonWhiteCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const w = maxX - minX;
  const h = maxY - minY;
  if (nonWhiteCount < 90 || w < 40 || h < 24) return null;
  return { x: minX, y: minY, right: maxX, bottom: maxY, w, h };
}

/**
 * Detects a publisher/journal logo in Page 1's top-right header (works for both
 * raster logos AND pure vector wordmarks like "Hans 汉斯", "JWEEP", "MDPI", "IEEE"),
 * while stripping out full-width horizontal header divider lines so the logo stays crisp.
 */
function findHeaderLogoBounds(pagePixels, canvasW, canvasH, yTop, yBottom, xMin, xMax) {
  const sY = Math.max(0, Math.floor(yTop));
  const eY = Math.min(canvasH - 1, Math.ceil(yBottom));
  const sX = Math.max(0, Math.floor(xMin));
  const eX = Math.min(canvasW - 1, Math.ceil(xMax));
  const scanW = eX - sX + 1;
  if (eY - sY < 14 || scanW < 30) return null;

  // Step 1: Identify & ignore horizontal rule rows (thin lines spanning >= 72% of right header width)
  const isRuleRow = new Uint8Array(eY - sY + 1);
  for (let y = sY; y <= eY; y++) {
    let dark = 0;
    for (let x = sX; x <= eX; x += 2) {
      const idx = (y * canvasW + x) * 4;
      if (pagePixels[idx] < 232 || pagePixels[idx + 1] < 232 || pagePixels[idx + 2] < 232) {
        dark++;
      }
    }
    if (dark / Math.ceil(scanW / 2) >= 0.72) {
      isRuleRow[y - sY] = 1;
    }
  }

  // Step 2: Scan pixel-by-pixel (step=1) for tight non-rule logo ink bounds
  let minX = eX, maxX = sX, minY = eY, maxY = sY;
  let inkPixels = 0;
  for (let y = sY; y <= eY; y++) {
    if (isRuleRow[y - sY]) continue;
    // Also skip 1px anti-aliased fringe immediately touching a horizontal rule
    if ((y > sY && isRuleRow[y - sY - 1]) || (y < eY && isRuleRow[y - sY + 1])) continue;
    for (let x = sX; x <= eX; x++) {
      const idx = (y * canvasW + x) * 4;
      const r = pagePixels[idx], g = pagePixels[idx + 1], b = pagePixels[idx + 2];
      if (r < 238 || g < 238 || b < 238) {
        inkPixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  if (inkPixels < 40 || w < 24 || h < 11 || w > canvasW * 0.36 || h > canvasH * 0.13) {
    return null;
  }
  return { x: minX, y: minY, right: maxX, bottom: maxY, w, h };
}

/**
 * Rebuilds a shaded/colored vector table as a NATIVE translatable grid (headers + rows)
 * purely from text-line geometry (x/y white-channel projection), so every cell gets translated
 * instead of the table being frozen into an untranslatable image. Returns null if unreliable.
 */
const USE_NATIVE_SHADED_TABLES = false;

function buildNativeTableFromRegion(region, rawLines, pagePixels = null, pageW = 0, pageH = 0) {
  const lines = splitLinesIntoCellSegments(rawLines, pagePixels, pageW, pageH);
  const inside = lines.filter((ln) => {
    const cx = ln.x + ln.width * 0.5;
    const cy = ln.y + ln.height * 0.5;
    return cx >= region.x - 2 && cx <= region.right + 2 && cy >= region.y - 2 && cy <= region.bottom + 2;
  });
  // Full-width lines (captions / titles / footnotes) stay as prose, they are not grid cells
  const grid = inside.filter(
    (ln) => ln.width < region.w * 0.8 && ln.text.trim().length > 0 && !/^(Table|Bảng)\s+\d+[.:]/i.test(ln.text.trim())
  );
  if (grid.length < 4) return null;

  const mergeIntervals = (ivs, minGap) => {
    const sorted = ivs.slice().sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const iv of sorted) {
      const last = out[out.length - 1];
      if (last && iv[0] - last[1] < minGap) last[1] = Math.max(last[1], iv[1]);
      else out.push([iv[0], iv[1]]);
    }
    return out;
  };

  const heights = grid.map((g) => g.height).sort((a, b) => a - b);
  const medH = heights[Math.floor(heights.length / 2)] || 12;

  const cols = mergeIntervals(grid.map((g) => [g.x, g.right]), 10);
  const rows = mergeIntervals(grid.map((g) => [g.y, g.bottom]), Math.max(2, medH * 0.3));
  if (cols.length < 2 || cols.length > 8 || rows.length < 2) return null;

  const cells = Array.from({ length: rows.length }, () => Array.from({ length: cols.length }, () => []));
  for (const ln of grid) {
    const cx = ln.x + ln.width * 0.5;
    const cy = ln.y + ln.height * 0.5;
    const c = cols.findIndex((iv) => cx >= iv[0] - 1 && cx <= iv[1] + 1);
    const r = rows.findIndex((iv) => cy >= iv[0] - 1 && cy <= iv[1] + 1);
    if (c < 0 || r < 0) return null;
    cells[r][c].push(ln);
  }
  const joinCell = (arr) =>
    arr
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .reduce((acc, cur) => {
        if (!acc) return cur.text;
        if (acc.endsWith('-') && /^[a-z]/.test(cur.text)) return acc.slice(0, -1) + cur.text;
        return `${acc} ${cur.text}`;
      }, '')
      .replace(/\s+/g, ' ')
      .trim();
  const matrix = cells.map((row) => row.map(joinCell)).filter((row) => row.some((c) => c.length > 0));
  if (matrix.length < 2) return null;
  const multiCellRows = matrix.filter((row) => row.filter((c) => c.length > 0).length >= 2).length;
  if (multiCellRows < Math.max(2, Math.ceil(matrix.length * 0.6))) return null;

  return {
    grid: new Set(grid.map((g) => g.origin || g)),
    block: {
      x: Math.min(...grid.map((g) => g.x)) - 2,
      right: Math.max(...grid.map((g) => g.right)) + 2,
      y: Math.min(...grid.map((g) => g.y)) - 2,
      bottom: Math.max(...grid.map((g) => g.bottom)) + 2,
      type: 'table',
      source: { headers: matrix[0], rows: matrix.slice(1) }
    }
  };
}

/**
 * Detects full-width shaded/colored vector tables (e.g. UNESCO green Tables 1-7)
 * directly from canvas pixels while ignoring narrow 1-col callout boxes and
 * neon-yellow user text highlighters.
 */
function detectShadedTableRegions(pagePixels, canvasW, canvasH, lines) {
  const minW = Math.floor(canvasW * 0.56);
  const startY = Math.floor(canvasH * 0.072);
  const endY = Math.floor(canvasH * 0.928);
  const scanX0 = Math.floor(canvasW * 0.04);
  const scanX1 = Math.floor(canvasW * 0.96);

  const rowBounds = [];
  for (let y = startY; y <= endY; y += 1) {
    let runStart = -1;
    let runRealTint = 0;
    let runSteps = 0;
    let bestStart = -1;
    let bestEnd = -1;
    let bestRealTint = 0;
    let bestSteps = 0;
    let gapAllowance = 0;

    for (let x = scanX0; x <= scanX1; x += 2) {
      const idx = (y * canvasW + x) * 4;
      const r = pagePixels[idx], g = pagePixels[idx + 1], b = pagePixels[idx + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC - minC;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;

      const isPaperWhite = r > 246 && g > 246 && b > 246;
      const isHighlighterYellow = r > 224 && g > 212 && b < 148;
      // Real chromatic table fill/border (green/blue/teal/amber tint) — rejects grayscale anti-aliased text & TOC dots!
      const isRealTint = !isPaperWhite && !isHighlighterYellow && sat >= 10 && luma < 248;
      // Black/dark text ink or yellow highlighter sitting INSIDE a tinted table must NOT punch holes in the scanline!
      const isInkOrHighlight = !isPaperWhite && (luma < 120 || isHighlighterYellow);

      if (isRealTint || (runStart >= 0 && isInkOrHighlight)) {
        if (runStart < 0) {
          runStart = x;
          runRealTint = 0;
          runSteps = 0;
        }
        gapAllowance = 0;
        runSteps++;
        if (isRealTint) runRealTint++;
        if (x - runStart > bestEnd - bestStart) {
          bestStart = runStart;
          bestEnd = x;
          bestRealTint = runRealTint;
          bestSteps = runSteps;
        }
      } else if (runStart >= 0) {
        gapAllowance += 2;
        if (gapAllowance > 14) {
          runStart = -1;
          runRealTint = 0;
          runSteps = 0;
          gapAllowance = 0;
        }
      }
    }

    // Require genuine non-yellow table tint (>= 14% of width) so yellow-highlighted prose on white paper NEVER triggers!
    if (bestEnd - bestStart >= minW && bestSteps > 0 && bestRealTint / bestSteps >= 0.14) {
      rowBounds.push({ y, x0: bestStart, x1: bestEnd });
    }
  }

  // Group vertically adjacent tinted wide rows into raw bands using horizontal overlap >= 65%
  const rawBands = [];
  for (const rb of rowBounds) {
    const prev = rawBands[rawBands.length - 1];
    const overlap = prev ? Math.min(rb.x1, prev.x1) - Math.max(rb.x0, prev.x0) : 0;
    const maxSpan = prev ? Math.max(rb.x1 - rb.x0, prev.x1 - prev.x0) : 1;
    if (prev && rb.y - prev.bottom <= 26 && overlap / maxSpan >= 0.65) {
      prev.bottom = rb.y + 1;
      prev.x0 = Math.min(prev.x0, rb.x0);
      prev.x1 = Math.max(prev.x1, rb.x1);
    } else {
      rawBands.push({ y: rb.y, bottom: rb.y + 1, x0: rb.x0, x1: rb.x1 });
    }
  }

  // Drop tiny < 4px isolated hairline slivers before merging multi-row table bands
  const solidBands = rawBands.filter((b) => b.bottom - b.y >= 4);

  // Merge multi-row table bands sharing similar left/right bounds separated only by white/unshaded rows
  const mergedBands = [];
  for (const b of solidBands) {
    const prev = mergedBands[mergedBands.length - 1];
    const overlap = prev ? Math.min(b.x1, prev.x1) - Math.max(b.x0, prev.x0) : 0;
    const maxSpan = prev ? Math.max(b.x1 - b.x0, prev.x1 - prev.x0) : 1;
    if (
      prev &&
      overlap / maxSpan >= 0.72 &&
      b.y - prev.bottom <= canvasH * 0.28
    ) {
      const hasHeadingInGap = lines.some(
        (ln) =>
          ln.y > prev.bottom + 4 &&
          ln.bottom < b.y - 4 &&
          ln.isBold &&
          /^\d+\.\d+/.test(ln.text)
      );
      if (!hasHeadingInGap) {
        prev.bottom = b.bottom;
        prev.x0 = Math.min(prev.x0, b.x0);
        prev.x1 = Math.max(prev.x1, b.x1);
        continue;
      }
    }
    mergedBands.push({ ...b });
  }

  const tables = [];
  for (const b of mergedBands) {
    // Expand top slightly if a "Table N. ..." caption bar sits directly atop this shaded table (even if yellow-highlighted!)
    const capAbove = lines.find(
      (ln) =>
        /^Table\s+\d+\./i.test(ln.text) &&
        ln.bottom >= b.y - 44 &&
        ln.y <= b.y + 8 &&
        ln.x >= b.x0 - 20 &&
        ln.right <= b.x1 + 20
    );
    if (capAbove && capAbove.y < b.y) {
      b.y = Math.max(startY, Math.floor(capAbove.y - 8));
    }

    const w = b.x1 - b.x0;
    const h = b.bottom - b.y;
    // Reject thin chapter bars (< 52px tall) or full-page colored covers (> 89% page height)
    if (w < minW || h < 52 || h > canvasH * 0.89) continue;

    // Verify genuine multi-column table content inside this shaded rectangle
    const inside = lines.filter((ln) => {
      const cx = ln.x + ln.width * 0.5;
      const cy = ln.y + ln.height * 0.5;
      return cx >= b.x0 - 8 && cx <= b.x1 + 8 && cy >= b.y - 6 && cy <= b.bottom + 6;
    });
    if (inside.length < 4) continue;

    // Require >= 3 DISTINCT vertical rows that each have >= 2 non-overlapping cells (rejects single spaced-letter banners & TOC pages!)
    const multiColYs = [];
    for (let i = 0; i < inside.length; i++) {
      if (inside[i].text.length <= 1) continue;
      for (let j = i + 1; j < inside.length; j++) {
        if (inside[j].text.length <= 1) continue;
        if (Math.abs(inside[i].y - inside[j].y) <= 10 && (inside[j].x > inside[i].right + 8 || inside[i].x > inside[j].right + 8)) {
          if (!multiColYs.some((my) => Math.abs(my - inside[i].y) <= 10)) {
            multiColYs.push(inside[i].y);
          }
          break;
        }
      }
    }
    const dotLinesInside = inside.filter((ln) => /\.{4,}/.test(ln.text)).length;
    const hasTableCaption = inside.some((ln) => /^Table\s+\d+\./i.test(ln.text)) || Boolean(capAbove);

    if (dotLinesInside < 2 && (multiColYs.length >= 3 || (hasTableCaption && multiColYs.length >= 1 && inside.length >= 6))) {
      tables.push({
        x: Math.max(0, b.x0 - 4),
        y: Math.max(0, b.y - 4),
        right: Math.min(canvasW, b.x1 + 4),
        bottom: Math.min(canvasH, b.bottom + 4),
        w: Math.min(canvasW, b.x1 + 4) - Math.max(0, b.x0 - 4),
        h: Math.min(canvasH, b.bottom + 4) - Math.max(0, b.y - 4),
        isShadedTable: true
      });
    }
  }
  return tables;
}

/**
 * A narrow margin column beside the article on the first page (MDPI "Citation / Received / Copyright", Cambridge
 * "Cite this article / Keywords", Frontiers "Edited by"). Without its own column its lines are read between the article's
 * lines and joined to them, so sentences arrive cut in pieces. Returns the gutter { x, xMin, xMax, yStart, yEnd } or null.
 */
function detectMarginSidebar(rawItems, pageW, pageH) {
  const body = rawItems.filter((it) => it.str.trim() && it.y > pageH * 0.03 && it.bottom < pageH * 0.97);
  // the article's own left margin: where many lines start, between a fifth and 42% of the page
  const starts = new Map();
  for (const it of body) {
    if (it.x > pageW * 0.22 && it.x < pageW * 0.42) starts.set(Math.round(it.x), (starts.get(Math.round(it.x)) || 0) + 1);
  }
  let margin = 0;
  let votes = 0;
  for (const x of starts.keys()) {
    const n = (starts.get(x - 1) || 0) + starts.get(x) + (starts.get(x + 1) || 0);
    if (n > votes || (n === votes && x < margin)) { votes = n; margin = x; }
  }
  if (votes < 8) return null;
  const lineCount = (list) => new Set(list.map((it) => Math.round(it.y / 5))).size;
  const crossing = body.filter((it) => it.x < margin - 6 && it.right > margin - 1);
  const side = body.filter((it) => it.x < pageW * 0.2 && it.right <= margin - 4);
  if (lineCount(side) < 8) return null;
  // the region runs from under the last full-width line above the sidebar (title, authors) to the next one below it
  const ys = side.map((it) => it.y).sort((a, b) => a - b);
  const mid = ys[ys.length >> 1];
  let yStart = Math.max(0, ...crossing.filter((it) => it.y < mid).map((it) => it.bottom));
  // a header line that runs on below the last full-width one (a second line of authors) belongs to the header
  const last = crossing.find((it) => it.bottom === yStart);
  if (last) {
    const h0 = last.bottom - last.y;
    for (const it of side.filter((s) => s.y >= last.y && s.y < mid).sort((a, b) => a.y - b.y)) {
      if (it.y - yStart < h0 * 0.6 && Math.abs(it.bottom - it.y - h0) < h0 * 0.12) yStart = Math.max(yStart, it.bottom);
    }
  }
  const yEnd = Math.min(pageH, ...crossing.filter((it) => it.y >= mid).map((it) => it.y));
  const inside = side.filter((it) => it.y >= yStart - 1 && it.bottom <= yEnd + 1);
  const beside = body.filter((it) => it.x >= margin - 2 && it.y >= yStart - 1 && it.bottom <= yEnd + 1);
  if (lineCount(inside) < 8 || lineCount(beside) < 12) return null;
  if (Math.max(...inside.map((it) => it.bottom)) - Math.min(...inside.map((it) => it.y)) < pageH * 0.15) return null;
  const sideRight = Math.max(...inside.map((it) => it.right));
  // the article column must be the wide one (two equal columns are handled elsewhere)
  if (Math.max(...beside.map((it) => it.right)) - margin < pageW * 0.45) return null;
  return { x: (sideRight + margin) / 2, xMin: sideRight, xMax: margin, yStart, yEnd };
}

/**
 * Pre-Step-1 vertically-scoped raw white-gutter detector:
 * Scans raw PDF text items row-by-row BEFORE horizontal line assembly to find
 * vertical white-space channels `{ x, yStart, yEnd }` separating 2, 3, 4, 5, or 6+ columns
 * — EVEN ON MIXED-COLUMN PAGES (e.g. 2 columns on top + 3 columns on bottom of the same page!).
 */
function detectPreLineGutters(rawItems, pageW, pageH) {
  const bodyItems = rawItems.filter(
    (it) => it.y > pageH * 0.05 && it.bottom < pageH * 0.93 && it.width < pageW * 0.52 && !it.isBulletGlyph
  );
  if (bodyItems.length < 14) return [];

  // Bucket raw items into visual rows as tall as the page's REAL line pitch. A fixed ~10px bucket splits the left/right column
  // lines of a page whose two columns have baselines offset by a few px (very common), so no gutter was ever "seen" there and
  // the two columns were read as one wide row. A pitch-tall bucket always holds exactly one line of each column.
  const ys = bodyItems.map((it) => it.y).sort((p, q) => p - q);
  const pitchVotes = new Map();
  for (let i = 1; i < ys.length; i++) {
    const d = Math.round(ys[i] - ys[i - 1]);
    if (d >= 8 && d <= 60) pitchVotes.set(d, (pitchVotes.get(d) || 0) + 1);
  }
  let pitch = 10;
  let bestVotes = 0;
  for (const [d, v] of pitchVotes) {
    if (v > bestVotes || (v === bestVotes && d < pitch)) {
      bestVotes = v;
      pitch = d;
    }
  }
  const bucketH = Math.max(10, Math.min(40, Math.round(pitch * 0.95)));
  const rowsMap = new Map();
  for (const it of bodyItems) {
    const rk = Math.floor(it.y / bucketH);
    if (!rowsMap.has(rk)) rowsMap.set(rk, []);
    rowsMap.get(rk).push(it);
  }
  const sortedRows = [...rowsMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, items]) => {
      items.sort((a, b) => a.x - b.x);
      const yMin = Math.min(...items.map((it) => it.y));
      const yMax = Math.max(...items.map((it) => it.bottom));
      return { items, yMin, yMax };
    });

  const STEP = 2;
  const bins = Math.ceil(pageW / STEP) + 1;
  const minBin = Math.floor((pageW * 0.14) / STEP);
  const maxBin = Math.ceil((pageW * 0.86) / STEP);
  const minGapPx = Math.max(6, pageW * 0.008);
  const maxGapPx = pageW * 0.16;

  // Track active consecutive vertical white-channel streaks per X bin (resets only on real ink crossing or huge vertical jump!)
  const activeCount = new Int32Array(bins);
  const activeYStart = new Float32Array(bins);
  const activeYEnd = new Float32Array(bins);
  const rawBinStreaks = [];

  const flushBin = (b) => {
    if (activeCount[b] >= 3) {
      rawBinStreaks.push({
        bin: b,
        count: activeCount[b],
        yStart: activeYStart[b],
        yEnd: activeYEnd[b]
      });
    }
    activeCount[b] = 0;
  };

  for (const row of sortedRows) {
    const items = row.items;
    const seenInk = new Uint8Array(bins);
    const seenGap = new Uint8Array(bins);

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const b0 = Math.max(minBin, Math.floor((it.x + 2) / STEP));
      const b1 = Math.min(maxBin, Math.floor((it.right - 2) / STEP));
      for (let b = b0; b <= b1; b++) seenInk[b] = 1;
      if (i < items.length - 1) {
        const g = items[i + 1].x - it.right;
        // Skip tiny bullet/number markers (e.g. "•" or "1." width < 26px) so bullet hanging indents NEVER look like column gutters!
        const leftIsSubstantial = it.width >= 26 && it.str.trim().length >= 3;
        let rightIsSubstantial = items[i + 1].width >= 20 && items[i + 1].str.trim().length >= 2;
        if (!rightIsSubstantial && /^\d{1,2}(?:\.\d{1,2})*\.?$/.test(items[i + 1].str.trim())) {
          // a section number ("3", "2.1") opening a heading in the next column: judge it together with the words that follow it
          let run = items[i + 1].right;
          for (let k = i + 2; k < items.length && items[k].x - run <= Math.max(4, items[k].fontSize * 0.9); k++) run = items[k].right;
          rightIsSubstantial = run - items[i + 1].x >= 26;
        }
        if (leftIsSubstantial && rightIsSubstantial && g >= minGapPx && g <= maxGapPx) {
          const g0 = Math.max(minBin, Math.floor((it.right + 1) / STEP));
          const g1 = Math.min(maxBin, Math.floor((items[i + 1].x - 1) / STEP));
          for (let b = g0; b <= g1; b++) seenGap[b] = 1;
        }
      }
    }

    for (let b = minBin; b <= maxBin; b++) {
      if (seenInk[b]) {
        if (activeCount[b] > 0) flushBin(b);
      } else if (seenGap[b]) {
        if (activeCount[b] > 0 && row.yMin - activeYEnd[b] > pageH * 0.14) {
          flushBin(b);
        }
        if (activeCount[b] === 0) activeYStart[b] = row.yMin;
        activeYEnd[b] = row.yMax;
        activeCount[b]++;
      }
    }
  }
  for (let b = minBin; b <= maxBin; b++) flushBin(b);

  // Merge horizontally adjacent bins with overlapping vertical intervals into clean gutter strips `{ x, yStart, yEnd, votes }`
  rawBinStreaks.sort((a, b) => a.bin - b.bin || a.yStart - b.yStart);
  const clusters = [];
  for (const s of rawBinStreaks) {
    const match = clusters.find(
      (c) =>
        s.bin <= c.maxBin + 2 &&
        Math.min(s.yEnd, c.yEnd) - Math.max(s.yStart, c.yStart) >= 20
    );
    if (match) {
      match.maxBin = Math.max(match.maxBin, s.bin);
      match.yStart = Math.min(match.yStart, s.yStart);
      match.yEnd = Math.max(match.yEnd, s.yEnd);
      match.votes = Math.max(match.votes, s.count);
    } else {
      clusters.push({ minBin: s.bin, maxBin: s.bin, yStart: s.yStart, yEnd: s.yEnd, votes: s.count });
    }
  }

  const valleys = clusters
    .filter((c) => (c.maxBin - c.minBin + 1) * STEP >= 6)
    .map((c) => ({
      x: ((c.minBin + c.maxBin) * 0.5) * STEP,
      xMin: c.minBin * STEP,
      xMax: (c.maxBin + 1) * STEP,
      yStart: c.yStart,
      yEnd: c.yEnd,
      votes: c.votes
    }));

  // Justified text can line its word spaces up over a few rows (a river): that is not a column gap, and taking it for one
  // cuts sentences apart. A short channel narrower than about one letter counts only when a proper column stands on both
  // sides of it and one of them is flush against it.
  const sizes = bodyItems.map((it) => it.fontSize || 0).filter(Boolean).sort((p, q) => p - q);
  const bodyFs = sizes.length ? sizes[sizes.length >> 1] : 0;
  const median = (a) => [...a].sort((p, q) => p - q)[a.length >> 1];
  const flush = (a) => a.length >= 2 && a.some((v) => a.filter((w) => Math.abs(w - v) <= 2.5).length >= Math.max(2, Math.ceil(a.length * 0.6)));
  const isRiver = (v) => {
    if (v.votes >= 8 || !bodyFs) return false;
    const ends = [], starts = [], leftW = [], rightW = [];
    for (const row of sortedRows) {
      if (row.yMin < v.yStart - 1 || row.yMin > v.yEnd + 1) continue;
      const left = row.items.filter((it) => it.right <= v.x + 1), right = row.items.filter((it) => it.x >= v.x - 1);
      if (!left.length || !right.length || left.length + right.length !== row.items.length) continue;
      const end = Math.max(...left.map((it) => it.right)), start = Math.min(...right.map((it) => it.x));
      if (start - end < minGapPx) continue;
      ends.push(end);
      starts.push(start);
      leftW.push(end - Math.min(...left.map((it) => it.x)));
      rightW.push(Math.max(...right.map((it) => it.right)) - start);
    }
    if (!starts.length) return false;
    const width = Math.min(...starts) - Math.max(...ends);
    if (width >= bodyFs * 1.2) return false;
    // no printed page sets its columns closer than about three quarters of a letter height
    if (width < bodyFs * 0.75) return true;
    return median(leftW) < pageW * 0.15 || median(rightW) < pageW * 0.15 || !(flush(starts) || flush(ends));
  };

  // Deduplicate overlapping gutters at the same vertical band within 10% of pageW (compare flush-right xMax!)
  valleys.sort((a, b) => b.votes - a.votes);
  const chosen = [];
  for (const v of valleys.filter((c) => !isRiver(c))) {
    const overlapsSameBand = chosen.some(
      (c) =>
        Math.abs(c.xMax - v.xMax) < pageW * 0.1 &&
        Math.min(c.yEnd, v.yEnd) - Math.max(c.yStart, v.yStart) > 20
    );
    if (!overlapsSameBand) chosen.push(v);
  }
  return chosen.sort((a, b) => a.xMax - b.xMax);
}

/**
 * General N-Column Vertical Gutter Detector (supports 1, 2, 3, 4, 5, 6+ columns of equal OR unequal widths!).
 * Deduplicates Y-rows and penalizes any unsplit internal side-by-side pairs inside a bucket so
 * 4-col, 5-col, and 6-col layouts ALWAYS beat under-split 2-col or 3-col subsets!
 */
/**
 * A short two-column band (3-8 lines per column, e.g. the few body lines left under a figure at the bottom of a page): too few lines for
 * detectPageColumns, but unmistakable all the same: one clean vertical gap, no line crossing it, both sides flush-left, prose-wide, and
 * several lines that sit side by side. Returns a 2-column description, or null.
 */
function detectTinyTwoColumn(lines, pageW) {
  if (!Array.isArray(lines) || lines.length < 6 || lines.length > 16) return null;
  const minX = Math.min(...lines.map((l) => l.x));
  const maxR = Math.max(...lines.map((l) => l.right));
  if (maxR - minX < pageW * 0.55) return null;
  // widest empty vertical gap in the middle part of the band
  const spans = lines.map((l) => [l.x, l.right]).sort((a, b) => a[0] - b[0]);
  let gapL = 0;
  let gapR = 0;
  let reach = spans[0][1];
  for (let i = 1; i < spans.length; i++) {
    if (spans[i][0] - reach > gapR - gapL && reach > minX + (maxR - minX) * 0.3 && spans[i][0] < maxR - (maxR - minX) * 0.3) {
      gapL = reach;
      gapR = spans[i][0];
    }
    reach = Math.max(reach, spans[i][1]);
  }
  if (gapR - gapL < pageW * 0.012) return null;
  const gx = (gapL + gapR) / 2;
  const left = lines.filter((l) => l.right <= gx);
  const right = lines.filter((l) => l.x >= gx);
  if (left.length + right.length !== lines.length || left.length < 3 || right.length < 3) return null;
  for (const side of [left, right]) {
    const widths = side.map((l) => l.width).sort((a, b) => a - b);
    if (widths[Math.min(widths.length - 1, Math.floor(widths.length * 0.75))] < pageW * 0.28) return null;
    const avgWords = side.reduce((s, l) => s + l.text.trim().split(/\s+/).length, 0) / side.length;
    if (avgWords < 4) return null;
    // flush-left: all lines but (at most) the first one, which may be indented
    const xs = side.map((l) => l.x).sort((a, b) => a - b);
    const flush = xs.filter((x) => x - xs[0] <= 12).length;
    if (flush < side.length - 1) return null;
  }
  const pairs = left.filter((l) => right.some((r) => Math.abs(l.y - r.y) <= 14)).length;
  if (pairs < 3) return null;
  const span = Math.max(100, maxR - minX);
  const lp = Math.round(((gx - minX) / span) * 1000) / 10;
  return { colCount: 2, isTwoCol: true, gutters: [gx], colWidthsPct: Math.abs(lp - 50) <= 5.5 ? [50, 50] : [lp, Math.round((100 - lp) * 10) / 10] };
}

function detectPageColumns(bodyLines, pageW) {
  const single = { colCount: 1, isTwoCol: false, gutters: [], colWidthsPct: [100] };
  if (bodyLines.length < 8) return single;

  // Evaluate a candidate sorted gutter array `gutters` (length k-1 -> k columns)
  const evaluateGutterSet = (gutters) => {
    const k = gutters.length + 1;
    const buckets = Array.from({ length: k }, () => []);
    let crossCount = 0;

    for (const ln of bodyLines) {
      let colIdx = -1;
      for (let c = 0; c < k; c++) {
        const leftBound = c === 0 ? -Infinity : gutters[c - 1] - 4;
        const rightBound = c === k - 1 ? Infinity : gutters[c] + 4;
        if (ln.x >= leftBound && ln.right <= rightBound) {
          colIdx = c;
          break;
        }
      }
      if (colIdx < 0) crossCount++;
      else buckets[colIdx].push(ln);
    }

    // Validate every column has enough genuine prose lines (reject 1-word acronym/number columns!)
    const minLinesPerCol = k === 2 ? 4 : 3;
    let minColCount = Infinity;
    for (let c = 0; c < k; c++) {
      const col = buckets[c];
      if (col.length < minLinesPerCol) return null;
      minColCount = Math.min(minColCount, col.length);

      const widths = col.map((l) => l.width).sort((a, b) => a - b);
      const p75W = widths[Math.min(widths.length - 1, Math.floor(widths.length * 0.75))];
      const avgWords = col.reduce((s, l) => s + l.text.trim().split(/\s+/).length, 0) / col.length;
      if (p75W < pageW * 0.082 || avgWords < 1.55) return null;
    }

    // Verify EVERY adjacent column pair shares real deduplicated side-by-side visual Y rows
    let totalAdjPairs = 0;
    let minAdjPairs = Infinity;
    for (let c = 0; c < k - 1; c++) {
      const leftCol = buckets[c];
      const rightCol = buckets[c + 1];
      const matchedRows = new Set();
      for (const l of leftCol) {
        if (rightCol.some((r) => Math.abs(l.y - r.y) <= 14 && r.x - l.right >= 4)) {
          matchedRows.add(Math.round(l.y / 12));
        }
      }
      const pairs = matchedRows.size;
      totalAdjPairs += pairs;
      minAdjPairs = Math.min(minAdjPairs, pairs);
    }

    // Count unsplit internal side-by-side pairs INSIDE each bucket (proof a column gutter was missed!)
    let internalColPairs = 0;
    for (const col of buckets) {
      const seenInternalRows = new Set();
      for (let i = 0; i < col.length; i++) {
        for (let j = i + 1; j < col.length; j++) {
          if (Math.abs(col[i].y - col[j].y) <= 12 && (col[j].x > col[i].right + 8 || col[i].x > col[j].right + 8)) {
            seenInternalRows.add(Math.round(col[i].y / 12));
            break;
          }
        }
      }
      internalColPairs += seenInternalRows.size;
    }

    if (k === 2) {
      const valid2 =
        (minAdjPairs >= 4 && minColCount >= 4) ||
        (minColCount >= 6 && crossCount <= Math.max(2, Math.floor(minColCount * 0.35)));
      if (!valid2) return null;
    } else {
      if (minAdjPairs < 3) return null;
      if (crossCount > Math.max(4, Math.floor(totalAdjPairs * 0.85))) return null;
    }

    const totalPlaced = buckets.reduce((s, b) => s + b.length, 0);
    const score =
      totalAdjPairs * 5.0 +
      totalPlaced * 0.9 -
      crossCount * 1.6 -
      internalColPairs * 14.0 +
      (k > 2 ? minAdjPairs * 2.0 : 0);
    return { colCount: k, gutters, score, buckets, totalAdjPairs, minAdjPairs, internalColPairs };
  };

  // Scan candidate gutter X positions across [15%..85%] of page width
  const startX = Math.floor(pageW * 0.15);
  const endX = Math.ceil(pageW * 0.85);
  const profile = [];

  for (let gx = startX; gx <= endX; gx += 3) {
    let pairs = 0;
    let cross = 0;
    const leftNear = [];
    const rightNear = [];
    for (const ln of bodyLines) {
      if (ln.right <= gx + 4) leftNear.push(ln);
      else if (ln.x >= gx - 4) rightNear.push(ln);
      else cross++;
    }
    for (const l of leftNear) {
      if (rightNear.some((r) => Math.abs(l.y - r.y) <= 14 && r.x - l.right >= 5)) pairs++;
    }
    const localScore = pairs >= 3 ? pairs * 4 + Math.min(leftNear.length, rightNear.length) - cross * 1.5 : -Infinity;
    profile.push({ gx, pairs, cross, localScore });
  }

  // Extract separated local peak gutters (minimum column span >= 11.5% of pageW -> supports up to 6-7 columns)
  const minPeakSep = pageW * 0.115;
  const candidatePeaks = [];
  for (let i = 0; i < profile.length; i++) {
    const p = profile[i];
    if (p.localScore <= 0) continue;
    let isLocalMax = true;
    for (let j = Math.max(0, i - 6); j <= Math.min(profile.length - 1, i + 6); j++) {
      if (profile[j].localScore > p.localScore) {
        isLocalMax = false;
        break;
      }
    }
    if (isLocalMax) candidatePeaks.push(p);
  }

  // Non-maximum suppression within minPeakSep
  candidatePeaks.sort((a, b) => b.localScore - a.localScore);
  const topPeaks = [];
  for (const pk of candidatePeaks) {
    if (topPeaks.some((t) => Math.abs(t.gx - pk.gx) < minPeakSep)) continue;
    topPeaks.push(pk);
    if (topPeaks.length >= 6) break;
  }

  // Also ensure the classic centered 2-column gutter [42%..58%] is always tested cleanly
  let bestCenter2 = null;
  for (const p of profile) {
    if (p.gx >= pageW * 0.42 && p.gx <= pageW * 0.58 && p.localScore > (bestCenter2?.localScore ?? -Infinity)) {
      bestCenter2 = p;
    }
  }

  let bestEval = null;
  const trySet = (gArr) => {
    const sortedG = [...gArr].sort((a, b) => a - b);
    for (let i = 1; i < sortedG.length; i++) {
      if (sortedG[i] - sortedG[i - 1] < minPeakSep) return;
    }
    const ev = evaluateGutterSet(sortedG);
    if (ev && (!bestEval || ev.score > bestEval.score)) {
      bestEval = ev;
    }
  };

  if (bestCenter2) trySet([bestCenter2.gx]);

  // Evaluate subsets of topPeaks (size 1 up to min(5, topPeaks.length) => 2..6 columns!)
  const peakXs = topPeaks.map((p) => p.gx);
  const maxK = Math.min(5, peakXs.length);
  const buildSubsets = (startIdx, chosen) => {
    if (chosen.length >= 1) trySet(chosen);
    if (chosen.length >= maxK) return;
    for (let i = startIdx; i < peakXs.length; i++) {
      chosen.push(peakXs[i]);
      buildSubsets(i + 1, chosen);
      chosen.pop();
    }
  };
  buildSubsets(0, []);

  if (!bestEval) return single;

  // Compute clean proportional column widths (snap near-uniform columns within +-5.5% to exact equal shares)
  const contentLeft = Math.min(...bodyLines.map((l) => l.x));
  const contentRight = Math.max(...bodyLines.map((l) => l.right));
  const span = Math.max(100, contentRight - contentLeft);
  const edges = [contentLeft, ...bestEval.gutters, contentRight];
  const rawPcts = [];
  for (let i = 0; i < edges.length - 1; i++) {
    rawPcts.push(((edges[i + 1] - edges[i]) / span) * 100);
  }
  const equalPct = 100 / bestEval.colCount;
  const isNearEqual = rawPcts.every((pct) => Math.abs(pct - equalPct) <= 5.5);
  const colWidthsPct = isNearEqual
    ? Array.from({ length: bestEval.colCount }, () => Math.round(equalPct * 10) / 10)
    : rawPcts.map((pct) => Math.max(12, Math.round(pct * 10) / 10));

  return {
    colCount: bestEval.colCount,
    isTwoCol: bestEval.colCount >= 2,
    gutters: bestEval.gutters,
    colWidthsPct
  };
}

/* ==========================================================================
   3. EMBEDDED FONT DESCRIPTOR EXTRACTION
   ========================================================================== */
/**
 * Fonts whose names are scrambled ("FEFF1407CDC") carry no serif flag. Serif letters need many more outline points than sans ones
 * (a plain "l" or "I" is a 4-point rectangle in a sans font, 20+ points with its feet in a serif font), so the median point count of the
 * single-contour glyphs of the embedded TrueType program tells them apart (Times ~24-35, Segoe/Arial ~16).
 */
const serifGuessCache = new WeakMap();
function guessSerifFromGlyphs(fontObj) {
  if (!fontObj || !fontObj.data || !fontObj.data.length) return null;
  if (serifGuessCache.has(fontObj)) return serifGuessCache.get(fontObj);
  let res = null;
  try {
    const d = fontObj.data;
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const tag = dv.getUint32(0);
    if (tag === 0x00010000 || tag === 0x74727565) {
      const n = dv.getUint16(4);
      const T = {};
      for (let i = 0; i < n; i++) {
        const o = 12 + i * 16;
        T[String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3))] = { off: dv.getUint32(o + 8) };
      }
      if (T.glyf && T.loca && T.head && T.maxp) {
        const longLoca = dv.getInt16(T.head.off + 50);
        const ng = dv.getUint16(T.maxp.off + 4);
        const loca = (i) => (longLoca ? dv.getUint32(T.loca.off + i * 4) : dv.getUint16(T.loca.off + i * 2) * 2);
        const pts = [];
        for (let g = 0; g < ng; g++) {
          const a = loca(g);
          if (loca(g + 1) <= a) continue;
          const o = T.glyf.off + a;
          if (dv.getInt16(o) !== 1) continue;
          pts.push(dv.getUint16(o + 10) + 1);
        }
        if (pts.length >= 12) {
          pts.sort((x, y) => x - y);
          res = pts[Math.floor(pts.length / 2)] >= 21;
        }
      }
    }
  } catch {
    res = null;
  }
  serifGuessCache.set(fontObj, res);
  return res;
}

function resolveRealFontMeta(page, item, styleObj = {}) {
  let fontObj = null;
  try {
    if (page?.commonObjs?.has(item.fontName)) {
      fontObj = page.commonObjs.get(item.fontName);
    }
  } catch {
    fontObj = null;
  }

  const realName = String(fontObj?.name || item.fontName || '').replace(/^[A-Z]{6}\+/, '');
  const styleFamily = String(styleObj?.fontFamily || '');
  const isSkewed = Array.isArray(item.transform) && Math.abs(item.transform[2]) > 0.08;

  const isBold = Boolean(
    fontObj?.bold ||
      fontObj?.black ||
      /bold|black|heavy|demi|semibold|medium|bx\d|bd\b|[-_,]b\b|[-_,]bd\b|700|800|simhei|sthei|heiti|fzht|fzhei|hyqihei|sourcehan.*(bold|heavy)|notosans.*bold|yahei.*bold/i.test(realName)
  );
  const isItalic = Boolean(
    fontObj?.italic ||
      isSkewed ||
      /italic|oblique|slant|ti\d|sl\d|[-_,]i\b|[-_,]it\b|[-_,]bi\b|bolditalic|boldit\b|semiboldit\b|mediumit\b/i.test(realName)
  );
  const isMono = /courier|mono|consolas|cmtt|code|inconsolata/i.test(`${realName} ${styleFamily}`);
  const explicitlySans =
    /sans-serif/i.test(styleFamily) ||
    /calibri|arial|helvetica|segoe|tahoma|verdana|roboto|inter|carlito|open\s?sans|lato|cmss|aptos|candara|corbel|trebuchet|dejavu\s?sans|liberation\s?sans|noto\s?sans|myriad|frutiger/i.test(realName);
  const explicitlySerif =
    /\bserif\b/i.test(styleFamily) && !/sans-serif/i.test(styleFamily) ||
    /times|cambria|georgia|garamond|palatino|charter|cmr|computer\s?modern|nimbus\s?rom|mincho|baskerville|book\s?antiqua/i.test(realName);

  const scrambledName = /^[0-9A-F]{7,}$/i.test(realName);
  const serifGuess = !explicitlySerif && (scrambledName || !explicitlySans) && !isMono ? guessSerifFromGlyphs(fontObj) : null;
  const isSerif = !isMono && ((explicitlySerif && !explicitlySans) || serifGuess === true);
  return { isBold, isItalic, isMono, isSerif, realName, family: mapToSafeFontFamily(realName, styleFamily) };
}

/**
 * Maps a PDF-embedded font name (e.g. "ABCDEF+TimesNewRomanPS-BoldMT") to a real font family that
 * exists on Windows/macOS/Office with full Vietnamese coverage. Returns null if unrecognised.
 */
function mapToSafeFontFamily(realName, styleFamily = '') {
  const n = `${realName} ${styleFamily}`.toLowerCase().replace(/[\s_-]+/g, '');
  const table = [
    [/times|liberationserif|nimbusrom|tinos|cmr|stix/, 'Times New Roman'],
    [/arial|liberationsans|arimo|helvetica|nimbussans/, 'Arial'],
    [/calibri|carlito/, 'Calibri'],
    [/cambria|caladea/, 'Cambria'],
    [/georgia/, 'Georgia'],
    [/garamond/, 'Garamond'],
    [/palatino|bookantiqua|pagella/, 'Palatino Linotype'],
    [/verdana/, 'Verdana'],
    [/tahoma/, 'Tahoma'],
    [/trebuchet/, 'Trebuchet MS'],
    [/segoeui/, 'Segoe UI'],
    [/couriernew|courier|liberationmono/, 'Courier New'],
    [/centuryschoolbook|newcenturyschlbk|schoolbook/, 'Century Schoolbook'],
    [/cambriamath/, 'Cambria']
  ];
  for (const [re, fam] of table) if (re.test(n)) return fam;
  return null;
}

/* ==========================================================================
   4. SEMANTIC + VISUAL PAGE EXTRACTION (Publication Mirror)
   ========================================================================== */
const BULLET_GLYPH_RE = /^[•●▪▫◦‣⁃■□▸▹►◆◇➢➤➔»¾]$/;
const BULLET_LINE_RE = /^([•●▪▫◦‣⁃■□▸▹►◆◇➢➤➔»¾]\s*|[-–—*]\s+|[-–—](?=[A-ZÀ-Ỹ][a-zà-ỹ])|\([a-z0-9]+\)\s+|\u00B7\s+(?=[A-Z]))/;
const NUMBERED_STEP_RE = /^\d{1,2}\.\s+[A-ZÀ-Ỹ]/;
// "a) …", "(b) …", "iv) …", "2) …": the items of a lettered or numbered list
const LIST_MARK_RE = /^\(?(?:[A-Za-zđĐ]|i{1,3}|iv|vi{1,3}|ix|\d{1,2})\)(?:\s+\S|\p{Lu})/u;
// the first item of a sequence: it may open a list after any sentence, a later one only inside a list or after a ":"
const FIRST_MARK_RE = /^\(?(?:1|a|A|i|I)\)/;
// a line that plainly runs on into the next one (a connector at its end)
const RUNS_ON_RE = /(?:[,\-–(\[]|(?:^|\s)(?:and|or|of|the|to|in|with|for|by|và|hoặc|hay|của|là|trong|với|cho))$/i;
const REF_TAG_ONLY_RE = /^(?:\[\d{1,3}\]\.?|\d{1,3}\.)$/;
const REF_HEADING_RE = /^(\d+(\.\d+)*\.?\s*)?(References|Bibliography|Works\s+Cited|Reference\s+List|Tài\s+liệu\s+tham\s+khảo|参\s*考\s*文\s*献)\s*[:：]?\s*$/i;
const ENDNOTES_HEADING_RE = /^(Endnotes|Notes|Footnotes|Appendix|Appendices|Phụ\s+lục|Chú\s+thích)\b/i;
const REF_START_RE = /^(\[\d{1,3}\]\.?\s+|\d{1,3}\.\s+[A-ZÀ-Ỹ]|[A-ZÀ-Ỹ][A-Za-zÀ-ỹ'’\-]+,\s+[A-Z]\.|[-—–]{2,}\.\s*\d{4})/;
const FIG_CAPTION_RE = /^(?:(?:Figure|Fig\.?|Chart|Diagram|Hình)\s+\d+(?:\.\d+)*|图\s*\d+)(?:\s*[.:：\-–—]|\s+(?=[A-ZÀ-Ỹ0-9“"(\u3400-\u9fff])|$)/;
const TABLE_CAPTION_RE = /^(?:(?:Table|Bảng)\s+\d+(?:\.\d+)*|表\s*\d+)(?:\s*[.:：\-–—]|\s+(?=[A-ZÀ-Ỹ0-9“"(\u3400-\u9fff])|$)/;

/**
 * Some producers (Word -> PDF with font fallback) emit an accented glyph as a zero-width item followed by a
 * whitespace-only item that actually carries the glyph's advance ("ph" + "á"[w=0] + " "[w=4.8] + "p"). Merge them so the
 * word is not split ("phá p") and the glyph keeps its real width.
 */
function fixZeroWidthGlyphs(items) {
  const src = items || [];
  const out = [];
  for (let i = 0; i < src.length; i++) {
    const it = src[i];
    if (typeof it?.str === 'string' && it.str.trim() && (it.width || 0) < 0.5 && it.transform) {
      let j = i + 1;
      while (j < src.length && src[j].str === '') j++;
      const nx = src[j];
      if (
        nx &&
        typeof nx.str === 'string' &&
        nx.str.length > 0 &&
        nx.str.trim() === '' &&
        nx.transform &&
        Math.abs(nx.transform[4] - it.transform[4]) < 1.5 &&
        Math.abs(nx.transform[5] - it.transform[5]) < 1.5 &&
        (nx.width || 0) > 0.5
      ) {
        // the blank item carries the glyph's advance; when it is clearly wider than a lowercase letter (> 0.62 em; capitals > 1 em) it also holds
        // the real word space after the letter ("Qu� c� m�o"), otherwise the words run together
        const em = Math.hypot(it.transform[0], it.transform[1]) || 0;
        const lone = it.str.trim().normalize('NFC');
        const isCap = lone === lone.toUpperCase() && lone !== lone.toLowerCase();
        const wide = em > 0 && lone.length === 1 && nx.width > em * (isCap ? 1.0 : 0.62);
        out.push({ ...it, str: wide && !/\s$/.test(it.str) ? it.str + ' ' : it.str, width: nx.width });
        i = j;
        continue;
      }
    }
    out.push(it);
  }
  // A narrow whitespace-only item sitting right after a text item is a real inter-word space: keep it on that item,
  // otherwise the line assembler (which skips blank items) glues words together ("cụGenAI").
  const merged = [];
  for (let i = 0; i < out.length; i++) {
    const it = out[i];
    const prev = merged[merged.length - 1];
    if (
      prev &&
      typeof it?.str === 'string' &&
      it.str.length > 0 &&
      it.str.trim() === '' &&
      prev.str.trim() &&
      !/\s$/.test(prev.str) &&
      prev.transform &&
      it.transform &&
      Math.abs(it.transform[5] - prev.transform[5]) < 1.5 &&
      Math.abs(it.transform[4] - (prev.transform[4] + (prev.width || 0))) < 1.2 &&
      !(() => {
        // never put a space before closing punctuation or a superscript marker / footnote number that follows
        const nx = out[i + 1];
        if (!nx || typeof nx.str !== 'string') return false;
        const t = nx.str.trim();
        if (/^[.,;:!?)\]’”%]/.test(t)) return true;
        const fsOf = (x) => Math.hypot(x.transform?.[0] || 0, x.transform?.[1] || 0);
        return /^[\d,*†‡]+$/.test(t) && fsOf(nx) < fsOf(prev) * 0.9;
      })()
    ) {
      // a space stretched by justification (last words of a justified line can sit 3-4 em apart) belongs to the line: count its width in the word's
      // box, otherwise the line assembler sees a "column gap" and cuts the line in two pieces
      const emP = Math.hypot(prev.transform[0], prev.transform[1]) || 0;
      const stretched = emP > 0 && (it.width || 0) > emP * 0.6 && (it.width || 0) <= emP * 4.5;
      merged[merged.length - 1] = { ...prev, str: prev.str + ' ', ...(stretched ? { width: (prev.width || 0) + it.width } : {}) };
      continue;
    }
    merged.push(it);
  }
  return merged;
}

// Word-made PDFs often leave Symbol/Wingdings glyphs in the Private Use Area (U+F0xx): map the common ones to real Unicode
const PUA_SYMBOLS = {
  '\uF0B7': '•', '\uF0A7': '▪', '\uF0D8': '➢', '\uF0FC': '✓', '\uF0A8': '❑', '\uF076': '❖', '\uF0E8': '→', '\uF0AE': '→',
  '\uF0B1': '±', '\uF0B3': '≥', '\uF0A3': '≤', '\uF0B4': '×', '\uF0B8': '÷', '\uF0B9': '≠', '\uF0BB': '≈', '\uF0A5': '∞',
  '\uF0B0': '°', '\uF0D6': '√', '\uF0E5': '∑', '\uF0D5': '∏', '\uF0F2': '∫', '\uF0B6': '∂', '\uF0D1': '∇', '\uF0CE': '∈', '\uF0C7': '∩', '\uF0C8': '∪'
};
// Elsevier / Computer-Modern calligraphic capitals (\mathcal{A}..\mathcal{Z}) arrive as private-use U+E22D.. in A..Z order
const SCRIPT_CAPS = Array.from('𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵');
SCRIPT_CAPS.forEach((c, i) => { PUA_SYMBOLS[String.fromCharCode(0xe22d + i)] = c; });
const PUA_RE = /[\uE22D-\uE246\uF000-\uF0FF]/g;
/** A URL/DOI wrapped across lines picks up a stray space ("doi.org/ 10.1119/..", "10.1016/ j.caeai.."): glue it back */
function fixUrlBreaks(t) {
  if (typeof t !== 'string' || !/https?:\/\//.test(t)) return t;
  return t
    .replace(/(https?:\/\/[^\s]*[\/_=?&-])\s+(?=[a-z0-9])/g, '$1')
    .replace(/(https?:\/\/\S*-)\s+(?=\S)/g, '$1')
    .replace(/(doi\.org\/10\.)\s+(?=\d)/g, '$1')
    .replace(/(doi\.org\/\S*?[A-Za-z])\.\s+(?=[a-z]+\.\d)/g, '$1.');
}
function nfcDeep(v) {
  if (typeof v === 'string') return v.replace(PUA_RE, (c) => PUA_SYMBOLS[c] ?? c).normalize('NFC');
  if (Array.isArray(v)) return v.map(nfcDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = nfcDeep(v[k]);
    return o;
  }
  return v;
}

/**
 * Text laid over a scan by OCR gives every word a baseline and a type size of its own, so the words of one printed line come
 * apart and small ones read as subscripts: words that stand on about the same baseline get the line's baseline and size.
 */
function evenOcrLines(items) {
  const flat = (it) => it.str && it.str.trim() && it.transform && Math.abs(it.transform[1]) < 0.01 && Math.abs(it.transform[2]) < 0.01 && it.transform[3] > 0;
  const words = (items || []).filter(flat).sort((a, b) => a.transform[4] - b.transform[4]);
  const head = new Map(words.map((w) => [w, w]));
  const root = (w) => { while (head.get(w) !== w) { head.set(w, head.get(head.get(w))); w = head.get(w); } return w; };
  const rows = new Map(); // words by height, to look only at the near ones
  for (const w of words) { const k = Math.round(w.transform[5] / 4); if (!rows.has(k)) rows.set(k, []); rows.get(k).push(w); }
  for (const w of words) {
    const size = w.transform[3], y = w.transform[5], right = w.transform[4] + (w.width || 0);
    let next = null, best = Infinity;
    const reach = Math.ceil(size / 4) + 1;
    for (let k = Math.round(y / 4) - reach; k <= Math.round(y / 4) + reach; k++) {
      for (const o of rows.get(k) || []) {
        const other = o.transform[3], gap = o.transform[4] - right, dy = Math.abs(o.transform[5] - y), ratio = other / size;
        const overlap = Math.min(y + size, o.transform[5] + other) - Math.max(y, o.transform[5]);
        // the word that follows on the same printed line: at most a wide word space away, so never across a column gap
        if (o === w || gap < -size * 0.5 || gap > Math.max(size, other) * 1.2 || overlap < Math.min(size, other) * 0.55 || ratio < 0.5 || ratio > 2) continue;
        if (gap + dy * 3 < best) { best = gap + dy * 3; next = o; }
      }
    }
    if (next) head.set(root(next), root(w));
  }
  const lines = new Map();
  for (const w of words) { const r = root(w); if (!lines.has(r)) lines.set(r, { words: [] }); lines.get(r).words.push(w); }
  const even = new Map();
  const middle = (a) => [...a].sort((p, q) => p - q)[a.length >> 1];
  for (const l of lines.values()) {
    if (l.words.length < 2) continue;
    const y = middle(l.words.map((w) => w.transform[5])), size = middle(l.words.map((w) => w.transform[3]));
    // a small raised or lowered number is a real footnote mark or index: it keeps its place
    for (const w of l.words) if (/\p{L}/u.test(w.str) || w.transform[3] > size * 0.8) even.set(w, [size, w.transform[1], w.transform[2], size, w.transform[4], y]);
  }
  // the rest keep their place, but the size is read the same way for every word (a fitted width scale is not a type size)
  for (const w of words) if (!even.has(w)) even.set(w, [w.transform[3], w.transform[1], w.transform[2], w.transform[3], w.transform[4], w.transform[5]]);
  return items.map((it) => (even.has(it) ? { ...it, transform: even.get(it), height: even.get(it)[3] } : it));
}

function extractPageSemanticMirror(page, textContent, viewport, pageNum, canvas, pagePixels, imageRegions, initialInRefs, docTag = '', totalPages = 1, aiLayout = null) {
  textContent = { ...textContent, items: fixZeroWidthGlyphs(textContent.items) };
  // text laid over a scan by OCR: each word has a type size and a baseline of its own, so a smaller word is not a subscript
  const ocrLayer = Boolean(imageRegions?.fullPage);
  const unevenWord = (str) => ocrLayer && /\p{L}{2}/u.test(str);
  if (ocrLayer) textContent.items = evenOcrLines(textContent.items);
  const pageW = Math.round(viewport.width);
  const pageH = Math.round(viewport.height);
  const styles = textContent.styles || {};

  // Filter out InDesign drop-shadow / shaded-callout background raster XObjects that have
  // real selectable prose text rendered ON TOP of them (e.g. UNESCO Page 20 callout boxes!)
  const realImageRegions = [];
  for (const reg of imageRegions) {
    let overlaidWordCount = 0;
    const overlaidRows = new Map();
    for (const item of textContent.items || []) {
      if (!item.str || !item.str.trim()) continue;
      const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
      const fs = Math.max(7, Math.hypot(tx[0], tx[1]));
      const ix = tx[4];
      const iy = tx[5] - fs * 0.88;
      const iw = Math.max(2, (item.width || 0) * viewport.scale);
      const ih = Math.max(fs * 1.15, (item.height || 0) * viewport.scale);
      const cx = ix + iw * 0.5;
      const cy = iy + ih * 0.5;
      if (cx >= reg.x - 2 && cx <= reg.right + 2 && cy >= reg.y - 2 && cy <= reg.bottom + 2) {
        const wc = item.str.trim().split(/\s+/).filter(Boolean).length;
        overlaidWordCount += wc;
        const rowKey = Math.round(cy / Math.max(4, fs * 0.7));
        overlaidRows.set(rowKey, (overlaidRows.get(rowKey) || 0) + wc);
      }
    }
    // Real charts/logos have 0 (or few) PDF text spans inside; drop-shadow callout boxes carry prose.
    // Prose = many words OR several sentence-like rows (>= 4 words each) even in short callouts.
    const proseRows = [...overlaidRows.values()].filter((n) => n >= 4).length;
    if (overlaidWordCount >= 18 || (overlaidWordCount >= 8 && proseRows >= 2)) continue;
    realImageRegions.push(reg);
  }

  // Separate Page 1 header logo (top 16%, e.g. JWEEP, Hans 汉斯, IEEE, MDPI) from body figures/charts
  // Skip tiny decorative icons (< 58x58, e.g. callout magnifying glass icons) so they never pollute figure stream
  let headerLogoUrl = null;
  let headerLogoBox = null;
  const bodyFigureRegions = [];
  for (const reg of realImageRegions) {
    if (pageNum === 1 && reg.y < pageH * 0.16 && reg.bottom < pageH * 0.22 && reg.w < pageW * 0.45 && reg.x > pageW * 0.48) {
      headerLogoUrl = cropCanvasRegion(canvas, reg.x, reg.y, reg.w, reg.h, 4);
      headerLogoBox = { x: reg.x, y: reg.y, w: reg.w, h: reg.h };
    } else if (reg.w >= 58 || reg.h >= 58) {
      bodyFigureRegions.push(reg);
    }
  }

  // Compute raw Page 1 first-title Y BEFORE scanning for a publisher top-right header logo,
  // so tight-margin papers whose title starts near the top NEVER get body text mistaken for a publisher logo!
  let rawPage1TitleY = pageH;
  if (pageNum === 1) {
    const rawSizes = [];
    for (const item of textContent.items || []) {
      if (!item.str || item.str.trim().length < 8) continue;
      const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
      rawSizes.push(Math.max(7, Math.hypot(tx[0], tx[1])));
    }
    rawSizes.sort((a, b) => a - b);
    const rawMedianFs = rawSizes.length ? rawSizes[Math.floor(rawSizes.length / 2)] : Math.max(12, viewport.scale * 10);
    // Accent-split producers emit short fragments per glyph: judge by the total text of the whole baseline instead
    const baselineLen = new Map();
    const baselineText = new Map();
    for (const item of textContent.items || []) {
      const k = Math.round(item.transform?.[5] || 0);
      baselineLen.set(k, (baselineLen.get(k) || 0) + (item.str || '').trim().length);
      baselineText.set(k, (baselineText.get(k) || '') + (item.str || ''));
    }
    // A mostly-UPPERCASE line only slightly larger than body text (ALL-CAPS journal titles) is still the title
    const isCapsTitleLine = (k) => {
      const t = (baselineText.get(k) || '').replace(/[^\p{L}]/gu, '');
      if (t.length < 14) return false;
      const up = (t.match(/\p{Lu}/gu) || []).length;
      return up / t.length > 0.85;
    };
    for (const item of textContent.items || []) {
      const trimmedIt = (item.str || '').trim();
      if (trimmedIt.length < 1 || (trimmedIt.length < 10 && (baselineLen.get(Math.round(item.transform?.[5] || 0)) || 0) < 14)) continue;
      const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
      const fs = Math.max(7, Math.hypot(tx[0], tx[1]));
      const ix = tx[4];
      const iy = tx[5] - fs * 0.88;
      // Ignore right-side journal logo wordmarks (e.g. "JWEEP", "Hans 汉斯" at x > 55%) when locating main title Y!
      const bk = Math.round(item.transform?.[5] || 0);
      if (ix < pageW * 0.55 && iy >= 0 && iy < pageH * 0.36 && (fs >= rawMedianFs * 1.32 || (fs >= rawMedianFs * 1.15 && isCapsTitleLine(bk)))) {
        rawPage1TitleY = Math.min(rawPage1TitleY, iy);
      }
    }
  }
  const page1HeaderMaxY = Math.min(pageH * 0.145, rawPage1TitleY - 6);

  // Unconditionally detect pure vector publisher logos in Page 1 top-right header (strictly ABOVE Page 1 title!)
  if (pageNum === 1 && !headerLogoUrl && page1HeaderMaxY >= 36) {
    // Find rightmost edge of left-side masthead text so we never accidentally clip masthead text into the logo
    let leftMastheadRight = pageW * 0.58;
    for (const item of textContent.items || []) {
      if (!item.str || !item.str.trim()) continue;
      const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
      const fs = Math.max(7, Math.hypot(tx[0], tx[1]));
      const ix = tx[4];
      const iy = tx[5] - fs * 0.88;
      const iw = Math.max(2, (item.width || 0) * viewport.scale);
      if (iy >= 8 && iy < page1HeaderMaxY && ix < pageW * 0.56) {
        leftMastheadRight = Math.max(leftMastheadRight, Math.min(pageW * 0.68, ix + iw));
      }
    }
    const logoBox = findHeaderLogoBounds(
      pagePixels,
      pageW,
      pageH,
      14,
      page1HeaderMaxY,
      Math.max(pageW * 0.62, leftMastheadRight + 12),
      pageW - 14
    );
    // ink that a line of text runs into is the rest of that line (a title set at the size of the text), not a logo
    const cutsALine = () => {
      const spans = (textContent.items || []).filter((it) => it.str && it.str.trim()).map((it) => {
        const t = window.pdfjsLib.Util.transform(viewport.transform, it.transform);
        const size = Math.max(7, Math.hypot(t[0], t[1]));
        return { x: t[4], right: t[4] + (it.width || 0) * viewport.scale, y: t[5], size };
      });
      const level = (p) => p.y - p.size * 0.4 >= logoBox.y - 6 && p.y - p.size * 0.4 <= logoBox.y + logoBox.h + 6;
      // a line printed as one piece that starts left of the box: the top of a right-hand column, dropped whole if taken for a logo
      if (spans.some((p) => level(p) && p.x < logoBox.x - 6 && p.right > logoBox.x + p.size)) return true;
      const inBox = (p) => p.x >= logoBox.x - 6 && p.x <= logoBox.x + logoBox.w && level(p);
      return spans.some((p) => inBox(p) && spans.some((o) => o.x < logoBox.x - 6 && Math.abs(o.y - p.y) <= 2 && p.x - o.right <= p.size * 2 && p.x - o.right >= -p.size));
    };
    if (logoBox && !cutsALine()) {
      headerLogoUrl = cropCanvasRegion(canvas, logoBox.x, logoBox.y, logoBox.w, logoBox.h, 5);
      headerLogoBox = { x: logoBox.x, y: logoBox.y, w: logoBox.w, h: logoBox.h };
    }
  }

  // Invisible junk (a 1 pt run of stray marks left behind by a word processor) is far smaller than the page's usual type: nobody
  // reads it, and it would cut a list in two. Measured against the page, because some papers are set entirely in 4 pt.
  const typeHeights = (textContent.items || [])
    .filter((it) => it.str && it.str.trim())
    .map((it) => { const t = window.pdfjsLib.Util.transform(viewport.transform, it.transform); return Math.hypot(t[2], t[3]); })
    .sort((a, b) => a - b);
  const junkHeight = Math.min(viewport.scale * 2.6, (typeHeights[Math.floor(typeHeights.length / 2)] || 0) * 0.3);

  // a page with this many upright pieces is read upright (a page printed upside down as a whole has next to none)
  const uprightPage = (textContent.items || []).filter((it) => it.str && it.str.trim() && window.pdfjsLib.Util.transform(viewport.transform, it.transform)[0] > 0).length >= 10;
  // Extract raw text spans, excluding spans inside embedded raster images/logos and rotated Y-axis chart labels
  const rawItems = [];
  for (const item of textContent.items || []) {
    if (!item.str || !item.str.trim()) continue;
    const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
    // Skip vertically rotated text (e.g., 90° Y-axis plot labels "Intensity (a. u.)" / margin watermarks):
    // keeping them inside the cropped vector/raster figure prevents them from producing bogus horizontal boxes across plots!
    if (Math.abs(tx[1]) > Math.abs(tx[0]) * 0.45) continue;
    // mirrored: a hidden layer (some PDFs carry another article's page that way), and its box would lie off the paper.
    // Text turned half round (quiz answers at the foot of a page) is really printed and is left alone.
    if (uprightPage && tx[0] < 0 && tx[3] < 0) continue;
    // a real font with a tiny nominal size (some Type3 fonts) still has normal glyph widths
    if (Math.hypot(tx[2], tx[3]) < junkHeight && (item.width || 0) < item.str.length * 2) continue;
    const fontSize = Math.max(7, Math.hypot(tx[0], tx[1]));
    const width = Math.max(2, (item.width || 0) * viewport.scale);
    const height = Math.max(fontSize * 1.18, (item.height || 0) * viewport.scale);
    const x = tx[4];
    const y = tx[5] - fontSize * 0.88;
    if (y < -10 || y > pageH + 10 || x < -10 || x > pageW + 10) continue;

    const cx = x + width * 0.5;
    const cy = y + height * 0.5;
    if (isPointInRegions(cx, cy, realImageRegions, 4)) continue;

    // Skip any text spans already captured inside the cropped Page 1 header logo
    if (
      pageNum === 1 &&
      headerLogoBox &&
      cx >= headerLogoBox.x - 6 &&
      cx <= headerLogoBox.x + headerLogoBox.w + 6 &&
      cy >= headerLogoBox.y - 6 &&
      cy <= headerLogoBox.y + headerLogoBox.h + 6
    ) {
      continue;
    }
    if (pageNum === 1 && headerLogoBox && x > pageW * 0.66 && y < Math.min(page1HeaderMaxY, headerLogoBox.y + headerLogoBox.h + 8)) {
      continue;
    }

    const sanitizedStr = item.str.replace(/[\u00AD\u200B\uFEFF]/g, '').replace(/\uFFFD/g, '-');
    const trimmed = sanitizedStr.trim();
    if (!trimmed) continue;

    // Deduplicate exact InDesign overprint/shadow duplicate text spans at identical (x, y) coordinates (e.g. Page 8 header)
    const normalizedStr = BULLET_GLYPH_RE.test(trimmed) ? '•' : sanitizedStr;
    if (rawItems.some((prev) => prev.str === normalizedStr && Math.abs(prev.x - x) <= 2.5 && Math.abs(prev.y - y) <= 2.5)) {
      continue;
    }

    const fontMeta = resolveRealFontMeta(page, item, styles[item.fontName] || {});
    rawItems.push({
      str: BULLET_GLYPH_RE.test(trimmed) ? '•' : sanitizedStr,
      isBulletGlyph: BULLET_GLYPH_RE.test(trimmed),
      isRefTagOnly: REF_TAG_ONLY_RE.test(trimmed),
      x,
      y,
      right: x + width,
      bottom: y + height,
      width,
      height,
      fontSize,
      fontName: item.fontName,
      ...fontMeta
    });
  }

  // Fonts with scrambled names ("FEFF1407CDC") carry no bold flag: a heavier font prints visibly more ink than the body font of the same page
  {
    const scrambled = (n) => /^[0-9A-F]{7,}$/i.test(String(n || '').replace(/^[A-Z]{6}\+/, '')) ||
      /^(?:CIDFont\+)?(?:F|Font|TT|T|C\d_|R)\d{1,3}$/i.test(String(n || '').replace(/^[A-Z]{6}\+/, '')); // opaque names ("CIDFont+F3") carry no weight either
    const byFont = new Map();
    for (const it of rawItems) {
      if (!it.fontName || it.isBulletGlyph || it.str.trim().length < 3) continue;
      const x0 = Math.max(0, Math.floor(it.x)), x1 = Math.min(pageW, Math.ceil(it.right));
      const y0 = Math.max(0, Math.floor(it.y + it.fontSize * 0.15)), y1 = Math.min(pageH, Math.ceil(it.y + it.fontSize * 1.0));
      if (x1 - x0 < 6 || y1 - y0 < 4) continue;
      let dark = 0, tot = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const p = (yy * pageW + xx) * 4;
          if ((pagePixels[p] + pagePixels[p + 1] + pagePixels[p + 2]) / 3 < 150) dark++;
          tot++;
        }
      }
      // slant: do strokes line up better when the row k lines higher is moved to the right? (italic leans right going up)
      const k = Math.max(3, Math.round(it.fontSize * 0.22)), sh = Math.max(1, Math.round(k * 0.21));
      let a0 = 0, a1 = 0;
      for (let yy = y0; yy + k < y1; yy += 1) {
        for (let xx = x0 + sh; xx < x1 - sh; xx++) {
          const p = ((yy + k) * pageW + xx) * 4;
          if ((pagePixels[p] + pagePixels[p + 1] + pagePixels[p + 2]) / 3 >= 150) continue;
          const q0 = (yy * pageW + xx) * 4, q1 = (yy * pageW + xx + sh) * 4;
          if ((pagePixels[q0] + pagePixels[q0 + 1] + pagePixels[q0 + 2]) / 3 < 150) a0++;
          if ((pagePixels[q1] + pagePixels[q1 + 1] + pagePixels[q1 + 2]) / 3 < 150) a1++;
        }
      }
      const g = byFont.get(it.fontName) || { dark: 0, tot: 0, chars: 0, a0: 0, a1: 0, scr: scrambled(it.realName), bold: it.isBold, italic: it.isItalic };
      g.dark += dark; g.tot += tot; g.chars += it.str.trim().length; g.a0 += a0; g.a1 += a1;
      byFont.set(it.fontName, g);
    }
    let body = null;
    for (const g of byFont.values()) if (!body || g.chars > body.chars) body = g;
    if (body && body.chars >= 120 && body.tot > 0) {
      const bodyDensity = body.dark / body.tot;
      const bodySlant = body.a1 / Math.max(1, body.a0);
      for (const [fn, g] of byFont) {
        if (!g.scr || g.bold || g === body || g.chars < 6 || !g.tot) continue;
        const slant = g.a1 / Math.max(1, g.a0);
        const isB = g.dark / g.tot >= bodyDensity * INK_BOLD_RATIO;
        const isI = !g.italic && slant >= 1.0 && slant >= bodySlant * 1.6;
        if (isB || isI) for (const it of rawItems) if (it.fontName === fn) { if (isB) it.isBold = true; if (isI) it.isItalic = true; }
      }
    }
  }

  // Pre-scan vertically-scoped white-space channels across arbitrary N columns so Step 1 NEVER merges text across ANY column gutter!
  // Uses exact [xMin, xMax] interval (including the flush-left edge `xMax` of the next column!) so even the longest line of a ragged-right column is 100% blocked!
  const preLineGutters = detectPreLineGutters(rawItems, pageW, pageH);
  const marginSidebar = pageNum === 1 ? detectMarginSidebar(rawItems, pageW, pageH) : null;
  if (marginSidebar) preLineGutters.push(marginSidebar);
  // Is the page around this height one wide column? Justified text puts a wide word space at the page centre now and then,
  // and the fallback below would cut the sentence there. Printed lines around it that run on through the centre rule that out.
  let centreRows = null;
  const oneColumnAround = (cy, fontSize) => {
    if (!centreRows) {
      centreRows = [];
      for (const it of rawItems.filter((i) => i.str && i.str.trim()).sort((a, b) => a.y - b.y)) {
        let row = centreRows[centreRows.length - 1];
        if (!row || it.y - row.y > (it.fontSize || 10) * 0.5) centreRows.push((row = { y: it.y, items: [] }));
        row.items.push(it);
      }
      const mid = pageW * 0.502;
      for (const row of centreRows) {
        const left = row.items.filter((i) => i.x < mid), right = row.items.filter((i) => i.right > mid);
        if (!left.length || !right.length) continue;
        const gap = Math.min(...right.map((i) => i.x)) - Math.max(...left.map((i) => i.right));
        row.apart = gap >= Math.max(9, (right[0].fontSize || 10) * 0.78);
        row.across = !row.apart;
      }
    }
    const near = centreRows.filter((r) => Math.abs(r.y - cy) <= fontSize * 8);
    const across = near.filter((r) => r.across).length;
    return across >= 3 && across >= near.filter((r) => r.apart).length * 2;
  };
  const spansCrossAnyGutter = (leftBox, rightBox, horizGap, minFs) => {
    const cy = ((leftBox.y + leftBox.bottom) + (rightBox.y + rightBox.bottom)) * 0.25;
    if (
      horizGap > Math.min(8, minFs * 0.65) &&
      preLineGutters.some(
        (g) =>
          cy >= g.yStart - 24 &&
          cy <= g.yEnd + 24 &&
          leftBox.right <= g.xMax + 3 &&
          rightBox.x >= Math.max(g.xMin - 2, g.xMax - 10)
      )
    ) {
      return true;
    }
    // fallback for a gutter the scan did not see: a gap that straddles the page centre (covers tight 10pt 2-col journals like 49.75% | 51.4%)
    return leftBox.right <= pageW * 0.506 && rightBox.x >= pageW * 0.498 && horizGap >= Math.max(9, minFs * 0.78) && !oneColumnAround(cy, minFs);
  };

  // Step 1: Assemble horizontal line segments (symmetric left+right matching so inline superscripts & ZapfDingbats bullets NEVER detach!)
  const SUP_TOKEN_RE = /^[\d,\s✉*†‡]+$/;
  // Body font size of the page: short script-size items (the "-3" of 10^-3) must join their base line, so they are placed
  // after the text of their own baseline (a raised exponent sorts before its base line otherwise and drags the previous word away)
  const bodyFs = (() => {
    const w = new Map();
    for (const it of rawItems) { const k = Math.round((it.fontSize || 0) * 2) / 2; w.set(k, (w.get(k) || 0) + (it.str || '').length); }
    let best = 0, bk = 0;
    for (const [k, v] of w) if (v > best) { best = v; bk = k; }
    return bk;
  })();
  const isScriptItem = (it) => bodyFs > 0 && it.fontSize <= bodyFs * 0.84 && it.fontSize >= bodyFs * 0.4 && it.str.trim().length > 0 && !it.isBulletGlyph && !unevenWord(it.str) &&
    (it.str.trim().length <= 4 || (MATH_RUN_RE.test(it.str.trim()) && [...it.str.trim()].length <= 24));
  const sorted = [...rawItems].sort((a, b) => {
    const aSpecial = (SUP_TOKEN_RE.test(a.str.trim()) && a.fontSize < 13.5) || a.isBulletGlyph || isScriptItem(a) ? 1 : 0;
    const bSpecial = (SUP_TOKEN_RE.test(b.str.trim()) && b.fontSize < 13.5) || b.isBulletGlyph || isScriptItem(b) ? 1 : 0;
    if (Math.abs(a.y - b.y) <= 10 && aSpecial !== bSpecial) return aSpecial - bSpecial;
    // the scripts of one line go left to right: a nested script sits higher than its base and would otherwise be placed before it
    if (aSpecial && bSpecial && Math.abs(a.y - b.y) <= 10) return a.x - b.x;
    // Same baseline (sub-pixel jitter between fonts, e.g. math glyph runs): left-to-right, otherwise top-to-bottom
    if (Math.abs(a.y - b.y) < 1.6) return a.x - b.x;
    return a.y - b.y || a.x - b.x;
  });
  const lines = [];
  // Scripts are attached after the text of their line, so a long one (a_{1+(i-1)p^{n-1}}, ...) looks like a wide gap while the line is
  // being built and cut it in two. A stretch that small scripts fill from end to end is not a gap.
  const scriptRuns = rawItems.filter((it) => isScriptItem(it)).sort((a, b) => a.x - b.x);
  const filledByScripts = (from, to, ln) => {
    const size = ln.fontSizeSum / Math.max(1, ln.totalChars) || ln.fontSize;
    let end = from;
    let used = 0;
    for (const run of scriptRuns) {
      if (run.x < from - size * 0.3 || run.right > to + size * 0.3 || run.y > ln.bottom + size * 0.35 || run.bottom < ln.y - size * 0.35) continue;
      if (run.x - end > size * 1.2) return false;
      end = Math.max(end, run.right);
      used++;
    }
    return used > 1 && to - end <= size * 1.2;
  };

  for (const item of sorted) {
    const isTinySup = SUP_TOKEN_RE.test(item.str.trim()) && item.width < 46;
    let matchedLine = null;
    // a digit / marker set small right behind a glyph (the 2 of "NiFe2") belongs to the line that holds that glyph, even when the
    // line below overlaps it vertically (tight caption leading) and would otherwise be picked first
    if (isTinySup) {
      for (let i = lines.length - 1; i >= Math.max(0, lines.length - 36) && !matchedLine; i--) {
        const ln = lines[i];
        if (!(ln.totalChars > 0) || item.fontSize >= ln.fontSize * 0.88) continue;
        const cy = (item.y + item.bottom) / 2;
        if (cy < ln.y - ln.fontSize * 0.35 || cy > ln.bottom + ln.fontSize * 0.35) continue;
        const base = ln.items.find(
          (it) => it.fontSize >= item.fontSize * 1.15 && item.x - it.right >= -1 && item.x - it.right <= 1.2 && Math.abs(it.y - item.y) <= ln.fontSize * 0.9
        );
        if (base) matchedLine = ln;
      }
    }
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 36) && !matchedLine; i--) {
      const ln = lines[i];
      // Math sub/superscripts (the k in s_k, "retro" in tau_retro): small, right behind a larger glyph, vertically inside the line box
      if (!isTinySup && !item.isBulletGlyph && !ln.startsWithBulletGlyphOnly && ln.totalChars > 0) {
        const lnFs = ln.fontSizeSum / Math.max(1, ln.totalChars);
        if (lnFs > 0 && item.fontSize <= lnFs * 0.84 && item.fontSize >= lnFs * 0.4) {
          const cy = (item.y + item.bottom) / 2;
          if (cy >= ln.y - lnFs * 0.35 && cy <= ln.bottom + lnFs * 0.35) {
            const base = ln.items.find(
              (it) => (it.fontSize >= item.fontSize * 1.15 || (it.fontSize <= lnFs * 0.86 && it.fontSize >= item.fontSize * 0.85) || (it.fontSize <= lnFs * 0.66 && it.fontSize >= item.fontSize * 0.6)) && item.x - it.right >= -(MATH_RUN_RE.test(item.str.trim()) ? Math.max(2, it.fontSize * 0.25) : 2) && item.x - it.right <= Math.max(2.5, lnFs * 0.5) && Math.abs(it.y - item.y) <= lnFs * 0.9
            );
            if (base) {
              matchedLine = ln;
              break;
            }
          }
        }
      }
      const isBulletAttach = item.isBulletGlyph || ln.startsWithBulletGlyphOnly;
      const yTol =
        (isTinySup && item.fontSize < ln.fontSize * 0.88) || isBulletAttach
          ? Math.max(8.5, Math.max(item.fontSize, ln.fontSize) * 0.72)
          : Math.max(4.8, Math.min(item.fontSize, ln.fontSize) * 0.54);
      if (Math.abs(item.y - ln.y) > yTol) continue;

      if (isTinySup && item.fontSize < ln.fontSize * 0.88) {
        if (item.x >= ln.x - 6 && item.x <= ln.right + 22) {
          matchedLine = ln;
          break;
        }
        continue;
      }

      // Symmetric horizontal gap (handles BOTH left-to-right AND right-to-left spans on the exact same baseline!)
      const leftBox = item.x < ln.x ? item : ln;
      const rightBox = item.x < ln.x ? ln : item;
      const horizGap = rightBox.x - leftBox.right;
      const maxGap = ln.startsWithRefTagOnly || item.isRefTagOnly
        ? Math.max(Math.max(item.fontSize, ln.fontSize) * 4.5, 56)
        : isBulletAttach
          ? Math.max(Math.max(item.fontSize, ln.fontSize) * 3.4, 44)
          : Math.max(Math.max(item.fontSize, ln.fontSize) * 2.45, 32);

      // a "[4]" or "26." tag that opens a reference in the next column must not hang on the end of this column's text line
      if (
        item.isRefTagOnly && !ln.startsWithRefTagOnly && !item.isBulletGlyph && item.x >= ln.right &&
        (horizGap > Math.max(item.fontSize, ln.fontSize) * 1.4 ||
          // tight 10pt gutter (gap about one em): the tag still opens the other column's entry when it sits across a column gutter
          spansCrossAnyGutter(leftBox, rightBox, horizGap, Math.min(item.fontSize, ln.fontSize)))
      ) continue;
      // Conversely, a standalone ref-tag line ("26.") in the left column must not swallow text across the main column gutter into the right column
      const refTagBridgesMainCol =
        (ln.startsWithRefTagOnly || item.isRefTagOnly) &&
        horizGap > Math.max(Math.max(item.fontSize, ln.fontSize) * 3.8, 44);

      // Guard against bridging across ANY multi-column gutter (2, 3, 4, 5, 6+ columns!) — never block bullet/ref-tag attachments within the same column!
      const crossesColumnGutter =
        refTagBridgesMainCol ||
        (!isBulletAttach &&
          !item.isRefTagOnly &&
          !ln.startsWithRefTagOnly &&
          spansCrossAnyGutter(leftBox, rightBox, horizGap, Math.min(item.fontSize, ln.fontSize)));
      if (!crossesColumnGutter && horizGap >= -Math.min(item.fontSize, ln.fontSize) * 0.65 && (horizGap <= maxGap || filledByScripts(leftBox.right, rightBox.x, ln))) {
        if (
          horizGap > Math.max(2, Math.min(item.fontSize, ln.fontSize) * 0.45) && // a bracket's own stem right behind the previous word is not a table rule
          hasVerticalBorderBetween(pagePixels, pageW, pageH, leftBox.right, rightBox.x, Math.min(ln.y, item.y), Math.max(ln.bottom, item.bottom))
        ) {
          continue;
        }
        matchedLine = ln;
        break;
      }
    }

    if (matchedLine) {
      if (item.isBulletGlyph && item.x < matchedLine.x) {
        matchedLine.bulletTextStartX = Math.min(matchedLine.bulletTextStartX || Infinity, matchedLine.x);
      }
      matchedLine.items.push(item);
      if (matchedLine.startsWithBulletGlyphOnly && !isTinySup && !item.isBulletGlyph) {
        matchedLine.bulletTextStartX = item.x;
        matchedLine.startsWithBulletGlyphOnly = false;
      }
      if (matchedLine.startsWithRefTagOnly && !isTinySup) {
        matchedLine.refTextStartX = item.x;
        matchedLine.startsWithRefTagOnly = false;
      }
      matchedLine.x = Math.min(matchedLine.x, item.x);
      matchedLine.right = Math.max(matchedLine.right, item.right);
      matchedLine.bottom = Math.max(matchedLine.bottom, item.bottom);
      if (!isTinySup && !item.isBulletGlyph) {
        // a written-out maths script (F_RGB, F_skeletons) does not count towards the line's type size: it would pull the
        // average down until the next script on the same line no longer looked smaller than the line and split off
        const smallMath = matchedLine.totalChars > 0 && MATH_RUN_RE.test(item.str.trim()) && item.fontSize <= (matchedLine.fontSizeSum / matchedLine.totalChars) * 0.84;
        matchedLine.y = Math.min(matchedLine.y, item.y);
        if (!smallMath) {
          matchedLine.fontSizeSum += item.fontSize * item.str.length;
          matchedLine.boldChars += item.isBold ? item.str.length : 0;
          matchedLine.italicChars += item.isItalic ? item.str.length : 0;
          matchedLine.totalChars += item.str.length;
        }
      }
    } else {
      lines.push({
        items: [item],
        text: item.str,
        startsWithBulletGlyphOnly: item.isBulletGlyph,
        startsWithRefTagOnly: item.isRefTagOnly,
        bulletTextStartX: null,
        refTextStartX: null,
        x: item.x,
        y: item.y,
        right: item.right,
        bottom: item.bottom,
        fontSize: item.fontSize,
        fontSizeSum: item.isBulletGlyph ? 0 : item.fontSize * item.str.length,
        isSerif: item.isSerif,
        isMono: item.isMono,
        boldChars: item.isBold && !item.isBulletGlyph ? item.str.length : 0,
        italicChars: item.isItalic && !item.isBulletGlyph ? item.str.length : 0,
        totalChars: item.isBulletGlyph ? 0 : item.str.length
      });
    }
  }

  // Second pass: consolidate any remaining same-baseline same-column fragments split by inline superscripts/subscripts!
  lines.sort((a, b) => a.y - b.y || a.x - b.x);
  let interleaveRedo = 0;
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    if (!a) continue;
    let mergedInterleaved = false;
    let mergedAny = false;
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j];
      if (!b) continue;
      if (b.y - a.y > Math.max(9, a.fontSize * 0.65)) break;
      const yTol = Math.max(4.8, Math.min(a.fontSize, b.fontSize) * 0.54);
      if (Math.abs(a.y - b.y) > yTol) continue;
      const leftBox = a.x < b.x ? a : b;
      const rightBox = a.x < b.x ? b : a;
      const gap = rightBox.x - leftBox.right;
      const containedInside =
        (b.x >= a.x - 4 && b.right <= a.right + 4) ||
        (a.x >= b.x - 4 && a.right <= b.right + 4);
      const isLeftRefTag = leftBox.startsWithRefTagOnly && gap >= -4 && gap <= Math.max(Math.max(a.fontSize, b.fontSize) * 3.8, 44);
      // pieces of ONE line that were dealt to different lines (accented glyphs from a second font sit a pixel higher, so the first pass put them
      // on their own line): their x ranges overlap but no single item overlaps another -> they interleave, so they are the same line
      const interleaved =
        !containedInside &&
        gap < 0 &&
        Math.abs(a.fontSize - b.fontSize) <= Math.min(a.fontSize, b.fontSize) * 0.2 &&
        a.items.every((p) => b.items.every((q) => p.right <= q.x + 1.2 || q.right <= p.x + 1.2));
      const crossesMid = !containedInside && !interleaved && !isLeftRefTag && spansCrossAnyGutter(leftBox, rightBox, gap, Math.min(a.fontSize, b.fontSize));
      const maxGap = isLeftRefTag ? Math.max(Math.max(a.fontSize, b.fontSize) * 3.8, 44) : Math.max(Math.max(a.fontSize, b.fontSize) * 2.45, 32);
      if (containedInside || interleaved || (!crossesMid && gap >= -Math.min(a.fontSize, b.fontSize) * 0.65 && gap <= maxGap)) {
        if (!containedInside && !interleaved && gap > Math.max(2, Math.min(a.fontSize, b.fontSize) * 0.45) && hasVerticalBorderBetween(pagePixels, pageW, pageH, leftBox.right, rightBox.x, Math.min(a.y, b.y), Math.max(a.bottom, b.bottom))) {
          continue;
        }
        if (interleaved) mergedInterleaved = true;
        mergedAny = true;
        a.items.push(...b.items);
        a.x = Math.min(a.x, b.x);
        a.y = Math.min(a.y, b.y);
        a.right = Math.max(a.right, b.right);
        a.bottom = Math.max(a.bottom, b.bottom);
        a.fontSizeSum += b.fontSizeSum;
        a.boldChars += b.boldChars;
        a.italicChars += b.italicChars;
        a.totalChars += b.totalChars;
        a.bulletTextStartX = a.bulletTextStartX || b.bulletTextStartX;
        lines[j] = null;
      }
    }
    // the merged line now spans more: look at the lines before it again (pieces that only touch the whole)
    // (a piece that abuts the longer line, such as the second half of a raised "128×128", belongs to it as well)
    const abuts = mergedAny && lines.some((b, k) => b && k > i && Math.abs(a.y - b.y) <= Math.max(4.8, Math.min(a.fontSize, b.fontSize) * 0.54) && Math.max(a.x, b.x) - Math.min(a.right, b.right) <= 1.5);
    if ((mergedInterleaved || abuts) && interleaveRedo++ < 200) i--;
  }
  const compactLines = lines.filter(Boolean);
  lines.length = 0;
  lines.push(...compactLines);

  // Assemble each line's items strictly left-to-right (so inline superscripts land right beside each author name!)
  for (const ln of lines) {
    ln.items.sort((a, b) => a.x - b.x);
    {
      const fsMain = Math.max(...ln.items.map((it) => it.fontSize || 0));
      for (let k = 1; k < ln.items.length; k++) {
        const p = ln.items[k - 1];
        const q = ln.items[k];
        if (p.fontSize > fsMain * 0.86 || Math.abs(p.fontSize - q.fontSize) > 0.5 || Math.abs(p.y - q.y) > 1.6 || q.x - p.right > 1 || /\s$/.test(p.str) || !MATH_RUN_RE.test(p.str.trim()) || !MATH_RUN_RE.test(q.str.trim())) continue;
        ln.items.splice(k - 1, 2, { ...p, str: p.str + q.str, right: q.right, width: q.right - p.x, bottom: Math.max(p.bottom, q.bottom) });
        k--;
      }
      const mains = ln.items.filter((it) => it.fontSize >= fsMain * 0.9 && it.str.trim());
      if (mains.length && ln.items.length > 1) {
        const cs = mains.map((it) => (it.y + it.bottom) / 2).sort((a, b) => a - b);
        const cyMain = cs[Math.floor(cs.length / 2)];
        ln.items = ln.items.map((it, idx) => {
          if (it.fontSize > fsMain * 0.86 || it.isBulletGlyph || !it.str.trim() || unevenWord(it.str)) return it;
          if (idx === 0) return it;
          const prev = ln.items[idx - 1];
          if (it.x - prev.right > Math.max(3.5, fsMain * 0.55)) return it; // not glued to a base glyph
          const cy = (it.y + it.bottom) / 2;
          const role = cy > cyMain + fsMain * 0.12 ? 'sub' : cy < cyMain - fsMain * 0.16 ? 'sup' : null;
          if (!role) return it;
          // a written-out maths word (F_RGB, F_skeletons, x^max) is marked with _ or ^, so it does not read as more letters of the base
          // (the Unicode small letters exist for only part of the alphabet and sit unevenly)
          const run = it.str.trim();
          if (MATH_RUN_RE.test(run) && [...run].length >= 2) return { ...it, str: (role === 'sub' ? '_' : '^') + run + (/\s$/.test(it.str) ? ' ' : ''), _scriptRole: role };
          return { ...it, str: toScriptMark(it.str, role), _scriptRole: role };
        });
      }
    }
    let built = '';
    let prevIt = null;
    // Also build inline-styled text (**bold**, *italic*, ***bold italic***) preserving per-word emphasis!
    const styledRuns = [];
    const pushStyledPiece = (piece, isBold, isItalic) => {
      if (!piece) return;
      const style = isBold && isItalic ? 'bi' : isBold ? 'b' : isItalic ? 'i' : 'n';
      const last = styledRuns[styledRuns.length - 1];
      if (last && last.style === style) last.text += piece;
      else styledRuns.push({ style, text: piece });
    };
    for (const it of ln.items) {
      const itBold = Boolean(it.isBold) && !it.isBulletGlyph;
      const itItalic = Boolean(it.isItalic) && !it.isBulletGlyph;
      if (!prevIt) {
        built = it.str;
        pushStyledPiece(it.str, itBold, itItalic);
      } else {
        const prevIsBullet = prevIt.isBulletGlyph;
        const prevIsRef = prevIt.isRefTagOnly;
        const curIsScript = Boolean(it._scriptRole) || (SUP_TOKEN_RE.test(it.str.trim()) && it.fontSize < ln.fontSize * 0.88);
        const prevIsSub = prevIt._scriptRole === 'sub';
        const prevIsSup = prevIt._scriptRole === 'sup' || (!prevIsSub && SUP_TOKEN_RE.test(prevIt.str.trim()) && prevIt.fontSize < ln.fontSize * 0.88);
        const gap = it.x - prevIt.right;
        const minFs = Math.min(it.fontSize, prevIt.fontSize);
        const startsPunct = /^[\s,.;:)\]·•]/.test(it.str);
        const needSpace =
          prevIsBullet ||
          prevIsRef ||
          (!curIsScript &&
            !built.endsWith(' ') &&
            !built.endsWith('-') &&
            !startsPunct &&
            (prevIsSub
              ? gap > minFs * 0.28
              : prevIsSup
                ? gap > minFs * 0.16
                : gap > minFs * 0.14));
        if (needSpace) {
          built += ' ';
          // Keep separator space in same style only when both sides share that style; otherwise plain space
          const prevStyle = styledRuns.length ? styledRuns[styledRuns.length - 1].style : 'n';
          const curStyle = itBold && itItalic ? 'bi' : itBold ? 'b' : itItalic ? 'i' : 'n';
          pushStyledPiece(' ', prevStyle === curStyle && itBold, prevStyle === curStyle && itItalic);
        }
        built += it.str;
        pushStyledPiece(it.str, itBold, itItalic);
      }
      prevIt = it;
    }
    ln.text = tidyArrows(built.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim());
    ln.richText = styledRuns
      .map((r) => {
        const cleanSeg = r.text.replace(/\s+/g, ' ');
        if (r.style === 'n' || !/[A-Za-zÀ-ỹ0-9\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\ua500-\ua63f]/.test(cleanSeg)) {
          return cleanSeg;
        }
        const mLead = cleanSeg.match(/^(\s*)/)[1];
        const mTrail = cleanSeg.match(/(\s*)$/)[1];
        const core = cleanSeg.slice(mLead.length, cleanSeg.length - mTrail.length);
        if (!core || /^\*+$/.test(core)) return cleanSeg;
        const wrap = r.style === 'bi' ? '***' : r.style === 'b' ? '**' : '*';
        return `${mLead}${wrap}${core}${wrap}${mTrail}`;
      })
      .join('')
      .replace(/\s+/g, ' ')
      .replace(/\s+,/g, ',')
      .trim();
    ln.richText = tidyArrows(ln.richText);
    ln.fontSize = ln.fontSizeSum / Math.max(1, ln.totalChars);
    ln.width = Math.max(4, ln.right - ln.x);
    ln.height = Math.max(ln.fontSize * 1.15, ln.bottom - ln.y);
    ln.isBold = ln.boldChars / Math.max(1, ln.totalChars) > 0.55;
    ln.isItalic = ln.italicChars / Math.max(1, ln.totalChars) > 0.58;
    ln.isBulletStart = BULLET_LINE_RE.test(ln.text);
    ln.listMark = ln.isBulletStart || LIST_MARK_RE.test(ln.text) || NUMBERED_STEP_RE.test(ln.text);
    ln.hasLeftBorder = hasVerticalBorderBetween(pagePixels, pageW, pageH, ln.x - 18, ln.x - 1, ln.y, ln.bottom);
    ln.hasRightBorder = hasVerticalBorderBetween(pagePixels, pageW, pageH, ln.right + 1, ln.right + 28, ln.y, ln.bottom);
    ln.isTableCellLine = ln.hasLeftBorder || ln.hasRightBorder;
    ln.bgSat = sampleBgSaturation(pagePixels, pageW, pageH, ln.x, ln.y, ln.width, ln.height);
  }

  // Drop any stray micro-fragment superscript lines that couldn't attach (e.g. isolated "2," on author affiliations)
  // NEVER drop right-aligned Table of Contents page numbers (x > 75% or normal body font size!)
  for (let i = lines.length - 1; i >= 0; i--) {
    const ln = lines[i];
    if (
      SUP_TOKEN_RE.test(ln.text) &&
      ln.text.length <= 5 &&
      !ln.isTableCellLine &&
      ln.y < pageH * 0.45 &&
      ln.x < pageW * 0.72 &&
      ln.fontSize < 12.5
    ) {
      lines.splice(i, 1);
    }
  }

  // Helper: find maximum right edge across a left-margin side caption and its wrapped continuation lines
  const getSideCaptionMaxRight = (cap) => {
    let maxR = cap.right;
    let lastBot = cap.bottom;
    const cands = lines
      .filter((ln) => ln !== cap && ln.y >= cap.y - 2 && ln.y <= cap.y + pageH * 0.14 && Math.abs(ln.x - cap.x) <= 6 && ln.right < pageW * 0.36)
      .sort((a, b) => a.y - b.y);
    for (const ln of cands) {
      if (TABLE_CAPTION_RE.test(ln.text) || FIG_CAPTION_RE.test(ln.text)) break;
      if (ln.y - lastBot > Math.max(12, cap.fontSize * 1.6)) break;
      maxR = Math.max(maxR, ln.right);
      lastBot = Math.max(lastBot, ln.bottom);
    }
    return maxR;
  };

  // Step 1.9: Detect SIDE-MARGIN BOOKTABS TABLES (Springer / Nature / Elsevier style: narrow "Table N" caption in left margin,
  // horizontal-rule table sitting immediately to its RIGHT at the same vertical band — e.g. Page 2 Table 1, Page 8 Table 3!).
  // Must run BEFORE Step 2 (figCaptions) so a figure caption below never steals the table above it, and BEFORE Step 3b so
  // caption continuation lines on the left never get merged into table cells!
  {
    const sideTableCaps = lines.filter(
      (ln) => TABLE_CAPTION_RE.test(ln.text) && ln.x < pageW * 0.22 && ln.right < pageW * 0.36
    );
    for (const cap of sideTableCaps) {
      const capMaxRight = getSideCaptionMaxRight(cap);
      const sideXMin = Math.max(capMaxRight + 4, pageW * 0.25);
      const yTopSearch = Math.max(pageH * 0.055, cap.y - 18);
      const yBotSearch = Math.min(pageH * 0.94, cap.y + pageH * 0.65);
      const rules = findHorizontalRules(pagePixels, pageW, pageH, yTopSearch, yBotSearch, pageW * 0.30).filter(
        (r) => r.x0 >= sideXMin - 18 && r.x1 - r.x0 >= pageW * 0.34
      );
      if (rules.length < 2) continue;
      const anchor = rules.find((r) => r.y0 >= cap.y - 16 && r.y0 <= cap.y + pageH * 0.09);
      if (!anchor) continue;

      const kept = [anchor];
      let ux0 = anchor.x0;
      let ux1 = anchor.x1;
      for (const r of rules) {
        if (r === anchor || r.y0 < anchor.y0) continue;
        if (Math.abs(r.x0 - anchor.x0) > pageW * 0.06 || Math.abs(r.x1 - anchor.x1) > pageW * 0.06) continue;
        const prev = kept[kept.length - 1];
        if (r.y0 - prev.y1 > pageH * 0.35) break;
        const capBetween = lines.some(
          (ln) =>
            ln !== cap &&
            ln.y >= prev.y1 - 1 &&
            ln.bottom <= r.y0 + 1 &&
            (TABLE_CAPTION_RE.test(ln.text) || FIG_CAPTION_RE.test(ln.text))
        );
        if (capBetween) break;
        kept.push(r);
        ux0 = Math.min(ux0, r.x0);
        ux1 = Math.max(ux1, r.x1);
      }
      if (kept.length < 2) continue;

      const region = {
        x: Math.max(sideXMin - 4, ux0 - 3),
        right: Math.min(pageW - 4, ux1 + 3),
        y: Math.max(0, kept[0].y0 - 3),
        bottom: Math.min(pageH, kept[kept.length - 1].y1 + 3)
      };
      region.w = region.right - region.x;
      region.h = region.bottom - region.y;
      if (region.w < pageW * 0.32 || region.h < 28) continue;

      // Split any line that accidentally fused left-margin caption text with the table's first cell at region.x
      for (let i = lines.length - 1; i >= 0; i--) {
        const ln = lines[i];
        if (ln.x >= region.x - 3 || ln.right <= region.x + 8 || ln.bottom <= region.y || ln.y >= region.bottom) continue;
        const segs = splitLinesIntoCellSegments([ln], pagePixels, pageW, pageH);
        if (segs.length >= 2) lines.splice(i, 1, ...segs);
      }

      const already = bodyFigureRegions.some(
        (r) => Math.min(r.bottom, region.bottom) - Math.max(r.y, region.y) > region.h * 0.4 && Math.min(r.right, region.right) - Math.max(r.x, region.x) > region.w * 0.4
      );
      if (!already) {
        bodyFigureRegions.push({ ...region, isShadedTable: true, isRuleTable: true, isSideCaptionTable: true });
      }
    }
  }

  // Step 2: Detect pure vector figures above OR beside `Figure X.` / `Fig. X` captions (column-aware & side-margin-aware!)
  const figCaptions = lines.filter((ln) => FIG_CAPTION_RE.test(ln.text));
  for (const cap of figCaptions) {
    // 2a. SIDE-MARGIN FIGURE CHECK (Springer / Nature style: narrow "Fig. N" caption in left margin, artwork to its RIGHT starting at cap.y — e.g. Fig. 4, Fig. 6!)
    const isLeftMarginSideCap = cap.x < pageW * 0.22 && cap.right < pageW * 0.36;
    if (isLeftMarginSideCap) {
      const capMaxRight = getSideCaptionMaxRight(cap);
      const sideXMin = Math.max(capMaxRight + 4, pageW * 0.25);
      const sideXMax = pageW - 12;
      // Check if an embedded raster figure ALREADY sits to the right of this side caption (e.g. Fig. 4 SEM/EDX maps)
      const hasSideRaster = bodyFigureRegions.some(
        (r) =>
          !r.isRuleTable &&
          !r.isMath &&
          r.x >= sideXMin - 24 &&
          r.y <= cap.y + pageH * 0.14 &&
          r.bottom > cap.y + 24
      );
      if (hasSideRaster) continue;

      // Determine safe vertical bottom bound below cap.y (stop before next caption, wide body prose, or running footer)
      let sideBottomY = pageH * 0.92;
      for (const ln of lines) {
        if (ln === cap || ln.y <= cap.y + 24) continue;
        if (ln.y >= sideBottomY) continue;
        // Another caption below this side caption ends the artwork band
        if ((FIG_CAPTION_RE.test(ln.text) || TABLE_CAPTION_RE.test(ln.text)) && ln.y > cap.y + pageH * 0.08) {
          sideBottomY = Math.min(sideBottomY, ln.y - 4);
          continue;
        }
        // Body prose starting below the figure (wide paragraph line across left or right column)
        const isBodyProse =
          ln.y > cap.y + pageH * 0.12 &&
          ln.width > pageW * 0.34 &&
          ln.text.length >= 34 &&
          (ln.text.match(/\p{L}{2,}/gu) || []).length >= 5;
        if (isBodyProse) {
          sideBottomY = Math.min(sideBottomY, ln.y - 4);
        }
      }
      // Also stop before any already-detected table sitting below cap.y
      for (const r of bodyFigureRegions) {
        if (r.isRuleTable && r.y > cap.y + pageH * 0.08 && r.y < sideBottomY) {
          sideBottomY = Math.min(sideBottomY, r.y - 4);
        }
      }

      const sideBox = findVectorArtworkBounds(
        pagePixels,
        pageW,
        pageH,
        Math.max(pageH * 0.055, cap.y - 12),
        sideBottomY,
        sideXMin,
        sideXMax
      );
      if (sideBox && sideBox.w >= pageW * 0.32 && sideBox.h >= pageH * 0.10) {
        const clashesTable = bodyFigureRegions.some(
          (r) =>
            r.isRuleTable &&
            Math.min(r.bottom, sideBox.bottom) - Math.max(r.y, sideBox.y) > sideBox.h * 0.25 &&
            Math.min(r.right, sideBox.right) - Math.max(r.x, sideBox.x) > sideBox.w * 0.25
        );
        if (!clashesTable) {
          bodyFigureRegions.push(sideBox);
          continue;
        }
      }
    }

    // Determine whether this figure caption belongs to one column (e.g. Fig. 1 left col, Fig. 2 right col) or full width
    const hasRowSiblingCap = figCaptions.some((c2) => c2 !== cap && Math.abs(c2.y - cap.y) <= Math.max(36, cap.fontSize * 3.5));
    const isNarrowCap = cap.width < pageW * 0.52;
    let figXMin = 14;
    let figXMax = pageW - 14;
    if (hasRowSiblingCap || (isNarrowCap && preLineGutters.length > 0)) {
      const capCx = (cap.x + cap.right) / 2;
      // Find nearest vertical gutter splitting the page near this caption's vertical band
      const midGutters = preLineGutters
        .filter((g) => g.xMin > pageW * 0.25 && g.xMax < pageW * 0.75)
        .sort((a, b) => Math.abs((a.xMin + a.xMax) / 2 - pageW * 0.5) - Math.abs((b.xMin + b.xMax) / 2 - pageW * 0.5));
      const splitX = midGutters.length ? (midGutters[0].xMin + midGutters[0].xMax) / 2 : pageW * 0.5;
      if (capCx < splitX) {
        figXMin = 12;
        figXMax = Math.max(cap.right + 8, splitX - 3);
      } else {
        figXMin = Math.min(cap.x - 8, splitX + 3);
        figXMax = pageW - 12;
      }
    }

    const overlapsFigCol = (box) => {
      const ov = Math.min(box.right, figXMax) - Math.max(box.x, figXMin);
      return ov > Math.min(box.right - box.x, figXMax - figXMin) * 0.35;
    };

    const rasterParts = bodyFigureRegions.filter(
      (r) =>
        !r.isRuleTable &&
        overlapsFigCol(r) &&
        r.bottom <= cap.y + 12 &&
        cap.y - r.bottom < pageH * 0.28 &&
        // a region that already belongs to an earlier figure caption (one sits between it and this caption) does not count
        !figCaptions.some((c2) => c2 !== cap && c2.y > r.bottom - 4 && c2.y < cap.y - 4 && c2.x < r.x + r.w && c2.right > r.x)
    );
    // a small picture (one box of a block diagram) must not hide the rest of the diagram: it is checked for completeness below
    const rasterAbove = rasterParts.length
      ? (() => {
          const y = Math.min(...rasterParts.map((r) => r.y));
          const bottom = Math.max(...rasterParts.map((r) => r.bottom));
          return { y, bottom, h: bottom - y, parts: rasterParts };
        })()
      : null;
    const hasRasterAbove = Boolean(rasterAbove);

    // Find bottom of last normal (non-diagram) body prose/heading line above this Figure caption IN THE SAME COLUMN!
    let proseBottomAbove = Math.max(pageH * 0.04, ...lines.filter((ln) => ln.y <= pageH * 0.05 && ln.bottom < pageH * 0.09).map((ln) => ln.bottom + 2));
    // Never steal or crop over an already-detected table or figure sitting above this caption!
    for (const r of bodyFigureRegions) {
      if (rasterAbove?.parts.includes(r)) continue;
      if (overlapsFigCol(r) && r.bottom <= cap.y + 4 && r.bottom + 4 > proseBottomAbove) {
        proseBottomAbove = r.bottom + 4;
      }
    }
    const wideProse = [];
    for (const ln of lines) {
      if (ln.y >= cap.y - 8 || ln.y <= pageH * 0.05) continue;
      if (!overlapsFigCol(ln)) continue;
      // "(a) …" sub-panel titles sitting right above the caption belong to the figure, not to the prose above it
      if (/^\(?[a-h]\)\s/.test(ln.text) && ln.y >= cap.y - ln.fontSize * 6 && ln.width < pageW * 0.4 && ln.text.length < 70) continue;
      // a row of tick values / numbers / temperatures / legend tokens is part of the chart, never prose
      if (!/[A-Za-zÀ-ỹ]{3,}/.test(ln.text) && ln.width < pageW * 0.6) continue;
      if (/^(?:Yobs|Ycalc|Bragg\s*Pos\.?|Intensity|Transmittance|\d+\s*°?\s*C)$/i.test(ln.text.trim())) continue;
      const isDiagramNode =
        (ln.bgSat >= 14 && ln.width < pageW * 0.68) ||
        (ln.x > figXMin + (figXMax - figXMin) * 0.18 && ln.width < (figXMax - figXMin) * 0.58 && ln.text.length < 22 && !/[.?!]$/.test(ln.text));
      // Narrow labels (< 55% of column width or < 24% of full page width) are chart/diagram labels, not body prose
      const isNarrowLabel = ln.width < Math.min(pageW * 0.24, (figXMax - figXMin) * 0.55);
      if (!isDiagramNode && !isNarrowLabel && (ln.x < figXMin + (figXMax - figXMin) * 0.24 || ln.width > (figXMax - figXMin) * 0.58 || ln.text.length >= 22) && ln.bottom > proseBottomAbove) {
        proseBottomAbove = ln.bottom;
      }
      if (!isDiagramNode && ln.width >= Math.min(pageW * 0.24, (figXMax - figXMin) * 0.55)) wideProse.push(ln);
    }
    // the short last line of the paragraph just above the figure is still prose: it starts at the same left edge, right under it
    for (let guard = 0; guard < 4; guard++) {
      const tail = lines.find(
        (ln) =>
          overlapsFigCol(ln) &&
          ln.width < Math.min(pageW * 0.26, (figXMax - figXMin) * 0.6) &&
          ln.y >= proseBottomAbove - 2 &&
          ln.y <= proseBottomAbove + ln.fontSize * 1.1 &&
          ln.y < cap.y - 8 &&
          ln.bottom > proseBottomAbove &&
          wideProse.some((w) => Math.abs(w.x - ln.x) <= 4)
      );
      if (!tail) break;
      proseBottomAbove = tail.bottom;
    }

    const vecBox = findVectorArtworkBounds(pagePixels, pageW, pageH, proseBottomAbove + 6, cap.y - 6, figXMin, figXMax);
    if (hasRasterAbove) {
      // keep the picture unless the artwork between the prose and the caption clearly reaches beyond it (then the picture is only a part of a diagram)
      const partial =
        vecBox && vecBox.w >= 65 && vecBox.h >= 45 && (vecBox.y < rasterAbove.y - 24 || vecBox.bottom > rasterAbove.bottom + 24) &&
        vecBox.h > rasterAbove.h * 1.5;
      if (!partial) continue;
      for (const part of rasterAbove.parts) bodyFigureRegions.splice(bodyFigureRegions.indexOf(part), 1);
    }
    if (vecBox && vecBox.w >= 65 && vecBox.h >= 45) {
      bodyFigureRegions.push(vecBox);
    }
  }

  // Step 2a-ter: Absorb stray top-edge legend/axis labels (e.g. "Yobs", "1100 °C") sitting immediately above a detected figure box
  // so they stay cleanly inside the figure crop instead of leaking out as loose paragraphs above the chart!
  for (const reg of bodyFigureRegions) {
    if (reg.isMath || reg.isShadedTable) continue;
    for (let guard = 0; guard < 4; guard++) {
      const strayTop = lines.filter((ln) => {
        if (ln.y <= pageH * 0.05) return false;
        if (ln.bottom > reg.y + 4 || reg.y - ln.bottom > Math.max(22, ln.fontSize * 2.2)) return false;
        if (ln.x < reg.x - 10 || ln.right > reg.right + 10) return false;
        const t = ln.text.trim();
        if (t.length > 26 || /[.?!]$/.test(t) || /^\d+(?:\.\d+)*\s+[A-ZÀ-Ỹ]/.test(t)) return false;
        return ln.width < reg.w * 0.68;
      });
      if (!strayTop.length) break;
      const newY = Math.max(0, Math.min(...strayTop.map((l) => l.y)) - 4);
      reg.h = reg.bottom - newY;
      reg.y = newY;
    }
  }

  // Step 2a-bis: composite figures (several radiographs / photos side by side) with a vector legend above and "(a) …" panel labels
  // below: one picture, so the labels stay on it instead of floating around as loose paragraphs
  for (const cap of figCaptions) {
    const rasters = bodyFigureRegions.filter(
      (r) =>
        !r.isShadedTable && !r.isMath &&
        r.bottom <= cap.y + 12 && cap.y - r.bottom < pageH * 0.16 &&
        !figCaptions.some((c2) => c2 !== cap && c2.y > r.bottom - 4 && c2.y < cap.y - 4 && c2.x < r.x + r.w && c2.right > r.x)
    );
    if (rasters.length < 2) continue;
    // two captions on the same row = two separate figures side by side, never one composite
    if (figCaptions.some((c2) => c2 !== cap && Math.abs(c2.y - cap.y) <= 20)) continue;
    // at least two of them sit side by side (share most of their height)
    const side = rasters.some((p, i) => rasters.some((q, j) => j > i && Math.min(p.bottom, q.bottom) - Math.max(p.y, q.y) > Math.min(p.h, q.h) * 0.6));
    if (!side) continue;
    let x0 = Math.min(...rasters.map((r) => r.x));
    let x1 = Math.max(...rasters.map((r) => r.right));
    let y0 = Math.min(...rasters.map((r) => r.y));
    let y1 = Math.max(...rasters.map((r) => r.bottom));
    const isLabel = (ln) => /^\([a-z0-9]{1,3}\)$/i.test(ln.text.trim()) || (!ln.isBold && !/^\d+(\.\d+)*\.?\s+\S/.test(ln.text.trim()) && (ln.width < pageW * 0.45 && ln.text.length < 70 && !/[.!?]$/.test(ln.text.trim()) || !/[A-Za-zÀ-ỹ]{3,}/.test(ln.text)));
    // legend / titles right above the pictures
    for (let guard = 0; guard < 6; guard++) {
      const above = lines.filter((ln) => ln.bottom <= y0 + 2 && y0 - ln.bottom <= Math.max(14, ln.fontSize * 2.6) && ln.x < x1 && ln.right > x0 && ln.y > pageH * 0.05 && isLabel(ln));
      if (!above.length) break;
      y0 = Math.min(...above.map((ln) => ln.y)) - 2;
      x0 = Math.min(x0, ...above.map((ln) => ln.x));
      x1 = Math.max(x1, ...above.map((ln) => ln.right));
    }
    // panel labels right under the pictures, above the caption
    for (let guard = 0; guard < 4; guard++) {
      const below = lines.filter((ln) => ln.y >= y1 - 2 && ln.y - y1 <= Math.max(24, ln.fontSize * 3.0) && ln.bottom < cap.y - 2 && ln.x < x1 + 4 && ln.right > x0 - 4 && ln !== cap && isLabel(ln));
      if (!below.length) break;
      y1 = Math.max(...below.map((ln) => ln.bottom)) + 2;
    }
    for (const r of rasters) bodyFigureRegions.splice(bodyFigureRegions.indexOf(r), 1);
    bodyFigureRegions.push({ x: Math.max(0, x0 - 2), y: Math.max(0, y0), right: Math.min(pageW, x1 + 2), bottom: y1, w: Math.min(pageW, x1 + 2) - Math.max(0, x0 - 2), h: y1 - Math.max(0, y0) });
  }

  // Step 2a-quater: Absorb short sub-panel labels like (a), (b), (c) sitting directly beneath ANY single/merged figure box
  // (above its caption) so they stay horizontally aligned under each sub-image instead of stacking vertically as loose paragraphs!
  for (const reg of bodyFigureRegions) {
    if (reg.isMath || reg.isShadedTable) continue;
    const capBelow = figCaptions
      .filter((c) => c.y >= reg.bottom - 2 && c.y - reg.bottom < pageH * 0.14 && c.x < reg.right + 20 && c.right > reg.x - 20)
      .sort((a, b) => a.y - b.y)[0];
    const maxY = capBelow ? capBelow.y - 2 : reg.bottom + 36;
    const subPanels = lines.filter((ln) => {
      if (ln === capBelow) return false;
      if (ln.y < reg.bottom - 3 || ln.bottom > maxY) return false;
      if (ln.y - reg.bottom > Math.max(28, (ln.fontSize || 10) * 3.2)) return false;
      if (ln.x < reg.x - 16 || ln.right > reg.right + 16) return false;
      const t = ln.text.trim();
      return /^\([a-z0-9]{1,3}\)$/i.test(t) || /^\(?[a-h]\)\s+\S.{0,28}$/i.test(t);
    });
    if (subPanels.length >= 2) {
      const newBottom = Math.min(pageH, Math.max(reg.bottom, ...subPanels.map((l) => l.bottom)) + 3);
      reg.bottom = newBottom;
      reg.h = reg.bottom - reg.y;
    }
  }

  // Step 2b: Detect full-width colored/shaded vector tables (e.g. UNESCO green Tables 1-7)
  // Crop them as crisp visual figures so complex multi-column tables NEVER shatter into jumbled words!
  const shadedTableRegions = detectShadedTableRegions(pagePixels, pageW, pageH, lines);
  const shadedNativeBlocks = [];
  const shadedNativeLines = new Set();
  for (const st of shadedTableRegions) {
    const overlapsExisting = bodyFigureRegions.some(
      (r) => Math.min(r.bottom, st.bottom) - Math.max(r.y, st.y) > 20 && Math.min(r.right, st.right) - Math.max(r.x, st.x) > 40
    );
    if (overlapsExisting) continue;
    // Prefer a NATIVE translatable table; only fall back to a frozen image crop if the grid is unreliable
    // Complex shaded tables (merged / centred multi-line headers) cannot be rebuilt reliably from geometry alone, so by default they
    // stay as a pixel-exact image whose labels are translated in place (figTexts). Flip the flag to try the native grid instead.
    const native = USE_NATIVE_SHADED_TABLES ? buildNativeTableFromRegion(st, lines, pagePixels, pageW, pageH) : null;
    if (native) {
      shadedNativeBlocks.push(native.block);
      native.grid.forEach((ln) => shadedNativeLines.add(ln));
    } else {
      bodyFigureRegions.push(st);
    }
  }

  // Step 2c: numbered display equations "(1)", "(2)" at the right edge of a column: fractions, braces and stacked terms cannot be
  // linearised into text, so the whole equation (with its number) is cropped as a crisp image and is never translated.
  {
    // the running footer starts at its separator rule: nothing below it belongs to an equation
    const footRule = findHorizontalRules(pagePixels, pageW, pageH, pageH * 0.88, pageH * 0.985, pageW * 0.5)[0];
    const footY = footRule ? footRule.y0 : pageH * 0.965;
    // the page number: digits alone in the bottom margin, or centred with nothing at all under them
    const pageNo = (l) => /^\d{1,4}$/.test(l.text.trim()) && (l.y > pageH * 0.88 ||
      (l.y > pageH * 0.75 && Math.abs(l.x + l.width / 2 - pageW / 2) < pageW * 0.04 && !lines.some((o) => o !== l && o.y > l.bottom - 2)));
    const eqNums = [];
    for (const ln of lines) {
      if (ln.y <= pageH * 0.06 || ln.bottom >= pageH * 0.94) continue;
      // (a script-size neighbour such as the "ant" of tau_ant that rode along on the number's baseline does not count)
      const fsTop = Math.max(...ln.items.map((it) => it.fontSize || 0));
      const bigText = [...ln.items].sort((a, b) => a.x - b.x).filter((it) => (it.fontSize || 0) >= fsTop * 0.85).map((it) => it.str).join('').trim();
      if (/^[.,;]?\s*\(\d{1,3}(?:\.\d{1,3})?[a-z]?\)$/.test(bigText) && ln.width < pageW * 0.12) {
        eqNums.push({ num: ln, host: ln });
        continue;
      }
      // number glued to the end of an equation line: last item "(n)" in body-size type, on a line that contains math
      const its = [...ln.items].sort((a, b) => a.x - b.x);
      const last = its[its.length - 1];
      const prev = its[its.length - 2];
      const mainFs = Math.max(...its.map((it) => it.fontSize || 0));
      const tailM = last ? /[.,;]?\s*(\(\d{1,3}(?:\.\d{1,3})?[a-z]?\))$/.exec(last.str.trim()) : null;
      if (tailM && prev && (last.fontSize || 0) >= mainFs * 0.9 && last.x - prev.right >= Math.max(mainFs * 0.25, 3) && (ln.text.match(/\p{L}{4,}/gu) || []).length < 3 && /[=<>\u2264\u2265\u2208\u2211\u222B\u00B1\u00D7\u2225\u2223]|[\u{1D400}-\u{1D7FF}]|[\u0370-\u03FF]/u.test(ln.text)) {
        const frac = tailM[1].length / Math.max(1, last.str.trim().length);
        const nx = last.right - (last.right - last.x) * frac;
        eqNums.push({ num: { text: tailM[1], x: nx, right: last.right, y: ln.y, bottom: ln.bottom, width: last.right - nx, height: ln.height, fontSize: mainFs }, host: ln });
      }
    }
    for (const { num, host } of eqNums) {
      const fs = Math.max(num.fontSize || 10, 8);
      // the column this number closes: neighbouring lines reaching the same right edge
      const allMates = lines.filter((l) => l !== host && Math.abs(l.right - num.right) <= 8 && l.width > pageW * 0.25 && Math.abs(l.y - num.y) < fs * 14);
      // on a two-column page a line that spans both columns is not part of this column
      const narrowMates = allMates.filter((l) => l.width <= pageW * 0.56);
      const colMates = narrowMates.length >= 2 ? narrowMates : allMates;
      if (colMates.length < 2) continue;
      // the column's flush-left edge is where most of its lines start (an indented first line or a stray label must not move it)
      let colLeft = Math.min(...colMates.map((l) => l.x));
      {
        let bestN = 0;
        for (const m of colMates) {
          const grpN = colMates.filter((o) => Math.abs(o.x - m.x) <= 4);
          if (grpN.length > bestN) {
            bestN = grpN.length;
            colLeft = Math.min(...grpN.map((o) => o.x));
          }
        }
      }
      const colW = num.right - colLeft;
      if (colW < pageW * 0.25) continue;
      const band = lines.filter((l) => {
        if (l === host) return true;
        if (pageNo(l)) return false; // the page number under an equation that ends the page
        const cy = l.y + l.height / 2;
        if (Math.abs(cy - (num.y + num.height / 2)) > fs * 9) return false;
        if (l.x < colLeft - 6 || l.right > num.right + 6) return false;
        if (cy >= footY) return false;
        // flush-left lines are body text; equations are centred / indented (a flush-left line of symbols, no words, is an equation line)
        if (Math.abs(l.x - colLeft) <= Math.max(4, colW * 0.02) && !(l.width < colW * 0.9 && /[=<>\u2264\u2265\u2211\u222B\u00B1\u2248\u223C]/.test(l.text) && !/[A-Za-z]{5,}/.test(l.text))) return false;
        return l.width <= colW * 0.82; // full-width lines are prose, not part of the equation
      });
      // a row that starts near the column's margin and reads as a sentence is running text: the equation ends before it
      const isSentence = (l) => {
        const row = lines.filter((o) => Math.abs(o.y + o.height / 2 - l.y - l.height / 2) < 0.35 * Math.min(o.height, l.height) && o.right > colLeft - 6 && o.x < num.right);
        if (!row.length || row.includes(host) || row.includes(num) || Math.min(...row.map((o) => o.x)) > colLeft + fs * 4) return false;
        const text = row.map((o) => o.text).join(' ');
        const long = (text.match(/\p{L}{4,}/gu) || []).length;
        return long >= 3 || (long >= 1 && (text.match(/\p{L}{2,}/gu) || []).length >= 5);
      };
      // (a full-width sentence is no part of the band, but the equation must not reach across it)
      const sentenceBetween = (top, low) => lines.some((o) => o !== top && o !== low && o.y + o.height / 2 > top.y + top.height / 2 + 2 && o.y + o.height / 2 < low.y + low.height / 2 - 2 && o.right > colLeft && o.x < num.right && isSentence(o));
      // keep only the contiguous cluster around the number (gaps larger than 1.8 lines end the equation)
      band.sort((a, b) => a.y - b.y);
      const numIdx = band.indexOf(host);
      let lo = numIdx;
      let hi = numIdx;
      while (lo > 0 && band[lo].y - band[lo - 1].bottom <= fs * 1.8 && !isSentence(band[lo - 1]) && !sentenceBetween(band[lo - 1], band[lo])) lo--;
      while (hi < band.length - 1 && band[hi + 1].y - band[hi].bottom <= fs * 1.8 && !isSentence(band[hi + 1]) && !sentenceBetween(band[hi], band[hi + 1])) hi++;
      const grp = band.slice(lo, hi + 1);
      if (grp.length < 2 && !(host !== num)) continue;
      const region = {
        x: Math.max(0, Math.min(...grp.map((l) => l.x)) - 4),
        right: Math.min(pageW, num.right + 4),
        y: Math.max(0, Math.min(...grp.map((l) => l.y)) - 4),
        bottom: Math.min(footY - 2, Math.max(...grp.map((l) => l.bottom)) + 4)
      };
      // never overlap the neighbouring body lines (their descenders / ascenders stay out of the crop)
      for (const l of lines) {
        if (grp.includes(l) || l.right < region.x || l.x > region.right) continue;
        const middle = l.y + l.height / 2;
        if (middle > region.y && middle < region.bottom && isSentence(l)) {
          if (middle < host.y + host.height / 2) region.y = Math.max(region.y, l.bottom + 1);
          else region.bottom = Math.min(region.bottom, l.y - 1);
        }
        if (l.bottom <= region.y + 6 && l.bottom > region.y - 2) region.y = Math.max(region.y, l.bottom + 1);
        if (l.y >= region.bottom - 6 && l.y < region.bottom + 2) region.bottom = Math.min(region.bottom, l.y - 1);
      }
      region.w = region.right - region.x;
      region.h = region.bottom - region.y;
      // (1.2 lines: a one-line equation set tight between two text lines is clipped to little more than its own height)
      if (region.h < fs * 1.2 || region.h > pageH * 0.3) continue;
      if (bodyFigureRegions.some((r) => Math.min(r.bottom, region.bottom) - Math.max(r.y, region.y) > 6 && Math.min(r.right, region.right) - Math.max(r.x, region.x) > 20)) continue;
      const eqNo = (/\((\d{1,3}(?:\.\d{1,3})?[a-z]?)\)/.exec(num.text) || [])[1];
      const mathHint = grp
        .filter((l) => l !== num)
        .map((l) => l.text)
        .join(' ')
        .replace(/\s*\(\d{1,3}(?:\.\d{1,3})?[a-z]?\)\s*$/, '');
      bodyFigureRegions.push({ ...region, isShadedTable: true, isMath: true, eqNo, mathHint });
    }

    // Unnumbered display equations: TeX sets big operators and tall brackets (∑, ∫, matrix brackets) from its extension font, so a line
    // holding one that stands apart from the column's prose is a displayed formula; read as text it falls to pieces. The picture is kept
    // as it is (no model reading), so it costs nothing and cannot be garbled.
    const longWords = (t) => (String(t).match(/\p{L}{4,}/gu) || []).length;
    const touches = (r, a) => Math.min(r.bottom, a.bottom) - Math.max(r.y, a.y) > 6 && Math.min(r.right, a.right) - Math.max(r.x, a.x) > 20;
    const touchesRegion = (a, which) => bodyFigureRegions.some((r) => which(r) && touches(r, a));
    const rowHasInk = (y, x0, x1) => {
      for (let x = Math.max(0, Math.round(x0)); x < Math.min(pageW, x1); x += 2) if (pagePixels[(y * pageW + x) * 4] < 128) return true;
      return false;
    };
    const hangs = (it) => /^(?:CMEX|MTEX|txex|pxex|esint)/i.test(it.realName || ''); // drawn downwards from the baseline
    const inkTop = (l) => Math.min(...l.items.map((it) => (hangs(it) ? it.y + it.fontSize * 0.8 : it.y)));
    for (const host of lines) {
      if (host.y <= pageH * 0.06 || host.bottom >= footY || longWords(host.text) > 2 || !host.items.some(hangs)) continue;
      const fs = Math.max(8, ...host.items.map((it) => it.fontSize || 0));
      // the text column around it: the prose lines nearby that share its horizontal extent
      // (running heads and the publisher's line at the very edge are not the column; on two columns the full-width lines are not either)
      const near = lines.filter((l) => longWords(l.text) >= 3 && l.width > pageW * 0.25 && l.x < host.right && l.right > host.x && l.y > pageH * 0.06 && l.y < pageH * 0.93 && Math.abs(l.y - host.y) < fs * 30);
      const narrow = near.filter((l) => l.width <= pageW * 0.56);
      const mates = narrow.length >= 2 && narrow.length * 2 >= near.length ? narrow : near;
      if (mates.length < 2) continue;
      const lefts = mates.map((l) => l.x).sort((a, b) => a - b);
      const colLeft = lefts[Math.floor((lefts.length - 1) * 0.25)];
      const colRight = Math.max(...mates.map((l) => l.right));
      const colW = colRight - colLeft;
      // a row that also holds running text is a sentence with maths in it (a line cut in pieces), never a displayed formula
      const onTextRow = (l) => lines.some((o) => o !== l && Math.min(o.bottom, l.bottom) - Math.max(o.y, l.y) > 0.4 * Math.min(o.height, l.height) && o.right > colLeft && o.x < colRight && (longWords(o.text) >= 2 || (longWords(o.text) === 1 && o.x <= colLeft + fs * 1.2)));
      // (the words of the whole row count: "(3) The set {Y, X} given by" is a sentence, though each piece has one long word)
      const isText = (l) => longWords(l.text) >= 3 || (longWords(l.text) >= 1 && (String(l.text).match(/\p{L}{2,}/gu) || []).length >= 4);
      const sameRow = (a, b) => Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 0.35 * Math.min(a.height, b.height);
      const sentenceRow = (l) => isText({ text: lines.filter((o) => sameRow(o, l) && o.right > colLeft && o.x < colRight).map((o) => o.text).join(' ') });
      const apart = (l) => l.x >= colLeft + fs * 1.2 && l.right <= colRight + 6 && l.width <= colW * 0.92 && longWords(l.text) <= 2 && !onTextRow(l) && !sentenceRow(l);
      if (colW < pageW * 0.25 || !apart(host)) continue;
      const band = lines.filter((l) => l === host || (apart(l) && !pageNo(l) && Math.abs(l.y - host.y) <= fs * 9)).sort((a, b) => a.y - b.y);
      let lo = band.indexOf(host);
      let hi = lo;
      // (measured from where the ink starts: a hanging integral sign puts its line far too high)
      while (lo > 0 && inkTop(band[lo]) - band[lo - 1].bottom <= fs * 1.8) lo--;
      while (hi < band.length - 1 && inkTop(band[hi + 1]) - band[hi].bottom <= fs * 1.8) hi++;
      const grp = band.slice(lo, hi + 1);
      // the rest of a row of the formula, further right than the prose suggests the column ends: same column, no running text
      for (let k = 0; k < grp.length; k++) {
        const m = grp[k];
        for (const o of lines) {
          const after = o.x >= m.right - 4 && o.x - m.right <= fs * 8 && o.right <= pageW * 0.96;
          const before = o.right <= m.x + 4 && m.x - o.right <= fs * 4 && o.x >= colLeft - 6;
          if (grp.includes(o) || (!after && !before) || longWords(o.text) > 2) continue;
          if (Math.min(o.bottom, m.bottom) - Math.max(o.y, m.y) <= 0.4 * Math.min(o.height, m.height) || (before && sentenceRow(o)) || onTextRow(o) || pageNo(o)) continue;
          // a column gap counts only if running text really stands beyond it (the halves of formulas can look like a second column)
          if (after && spansCrossAnyGutter(m, o, o.x - m.right, fs) && lines.some((l) => l.x >= m.right - 2 && l.x < o.right && l.width > pageW * 0.2 && longWords(l.text) >= 3)) continue;
          grp.push(o);
        }
      }
      // an equation number set at the column's left edge (the amsart style) goes with the formula beside it, not with the next paragraph
      const rowTop = Math.min(...grp.map((l) => l.y));
      const rowEnd = Math.max(...grp.map((l) => l.bottom));
      const leftMost = Math.min(...grp.map((l) => l.x));
      for (const o of lines) {
        if (grp.includes(o) || !/^\s*\(\d{1,3}(?:\.\d{1,3})?[a-z]?\)/.test(o.text) || longWords(o.text) > 0) continue;
        if (o.x < leftMost && o.x >= colLeft - fs * 4 && Math.min(o.bottom, rowEnd) - Math.max(o.y, rowTop) > 0.5 * (o.bottom - o.y)) grp.push(o);
      }
      const region = {
        x: Math.max(0, Math.min(...grp.map((l) => l.x)) - 4),
        right: Math.min(pageW, Math.max(...grp.map((l) => l.right)) + 4),
        y: Math.max(0, Math.min(...grp.map(inkTop)) - 4),
        bottom: Math.min(footY - 2, Math.max(...grp.map((l) => l.bottom)) + 4)
      };
      const lastY = Math.max(...grp.map((l) => l.y));
      let floor = footY - 2;
      for (const l of lines) {
        if (grp.includes(l) || l.right < region.x || l.x > region.right) continue;
        if (l.y < region.y && l.bottom > region.y - 5) region.y = l.bottom + 5; // clear of the text above (points this near count as inside)
        if (l.y > lastY + 2) floor = Math.min(floor, l.y - 1);
      }
      // tall brackets hang far below their baseline: follow the ink down to the first blank band
      region.bottom = Math.min(Math.round(region.bottom), Math.floor(floor));
      region.right = Math.round(region.right);
      const columnHasInk = (x) => { for (let y = Math.max(0, Math.round(region.y)); y < Math.min(pageH, region.bottom); y += 2) if (pagePixels[(y * pageW + x) * 4] < 128) return true; return false; };
      for (let extra = 0; extra < fs * 1.5 && region.right + 2 < pageW && (columnHasInk(region.right) || columnHasInk(region.right + 1)); extra++) region.right++;
      while (region.bottom + 3 < floor && (rowHasInk(region.bottom, region.x, region.right) || rowHasInk(region.bottom + 2, region.x, region.right))) region.bottom++;
      // a picture never takes running text with it: it stops short of such a line, or is given up
      const textInside = (a) => {
        const rows = []; // pieces side by side are one row
        for (const l of lines.filter((o) => !grp.includes(o) && Math.min(o.bottom, a.bottom) - Math.max(o.y, a.y) > 2 && Math.min(o.right, a.right) - Math.max(o.x, a.x) > 2).sort((p, q) => p.x - q.x)) {
          const row = rows.find((r) => Math.min(r.bottom, l.bottom) - Math.max(r.y, l.y) > 0.5 * Math.min(r.bottom - r.y, l.bottom - l.y) && l.x - r.right < fs * 3);
          if (row) Object.assign(row, { text: `${row.text} ${l.text}`, y: Math.min(row.y, l.y), bottom: Math.max(row.bottom, l.bottom), right: Math.max(row.right, l.right) });
          else rows.push({ text: l.text, x: l.x, right: l.right, y: l.y, bottom: l.bottom });
        }
        return rows.filter(isText);
      };
      let spoiled = false;
      for (const l of textInside(region)) {
        if (l.y >= host.bottom - 2) region.bottom = Math.min(region.bottom, Math.floor(l.y) - 1);
        else if (l.bottom <= host.y + 2) region.y = Math.max(region.y, l.bottom + 1);
        else if (l.x >= host.right - 2) region.right = Math.min(region.right, l.x - 4);
        else if (l.right <= host.x + 2) region.x = Math.max(region.x, l.right + 4);
        else spoiled = true;
      }
      region.w = region.right - region.x;
      region.h = region.bottom - region.y;
      if (spoiled || region.h < fs * 1.2 || region.w < fs * 2 || region.h > pageH * 0.4 || touchesRegion(region, (r) => !r.unnumbered)) continue;
      // the lines of one long formula each bring a picture that overlaps the next: one picture holds them
      let hint = grp.map((l) => l.text).join(' ');
      for (const r of bodyFigureRegions.filter((o) => o.unnumbered && touches(o, region))) {
        const union = { x: Math.min(r.x, region.x), y: Math.min(r.y, region.y), right: Math.max(r.right, region.right), bottom: Math.max(r.bottom, region.bottom) };
        if (textInside(union).length) continue;
        Object.assign(region, union);
        region.w = region.right - region.x;
        region.h = region.bottom - region.y;
        hint = `${r.mathHint} ${hint}`;
        bodyFigureRegions.splice(bodyFigureRegions.indexOf(r), 1);
      }
      bodyFigureRegions.push({ ...region, isShadedTable: true, isMath: true, unnumbered: true, mathHint: hint });
    }
  }

  // Step 2d: ruled "Algorithm N" boxes (pseudo-code full of sub/superscripts and operators): top rule, title, rule, steps, bottom rule
  {
    const footRule2 = findHorizontalRules(pagePixels, pageW, pageH, pageH * 0.88, pageH * 0.985, pageW * 0.5)[0];
    const footY2 = footRule2 ? footRule2.y0 : pageH * 0.965;
    for (const cap of lines.filter((l) => /^Algorithm\s+\d+\b/.test(l.text.trim()) && l.width < pageW * 0.95 && l.y > pageH * 0.04)) {
      const fs = Math.max(cap.fontSize || 10, 8);
      const rules = findHorizontalRules(pagePixels, pageW, pageH, Math.max(0, cap.y - fs * 3), Math.min(footY2, cap.bottom + pageH * 0.75), pageW * 0.25);
      const top = [...rules].reverse().find((r) => r.y1 <= cap.y + 3 && cap.y - r.y1 <= fs * 2.5 && r.x0 <= cap.x + 6 && r.x1 >= cap.x);
      if (!top) continue;
      const below = rules.filter((r) => r.y0 > cap.bottom - 3 && r.x0 >= top.x0 - pageW * 0.04 && r.x1 <= top.x1 + pageW * 0.04);
      const second = below[0];
      const bottomRule = below[1];
      if (!second || second.y0 - cap.bottom > fs * 2.5 || !bottomRule || bottomRule.y0 - second.y1 > pageH * 0.7) continue;
      const region = { x: Math.max(0, top.x0 - 3), right: Math.min(pageW, top.x1 + 3), y: Math.max(0, top.y0 - 2), bottom: Math.min(footY2 - 2, bottomRule.y1 + 2) };
      region.w = region.right - region.x;
      region.h = region.bottom - region.y;
      if (bodyFigureRegions.some((r) => Math.min(r.bottom, region.bottom) - Math.max(r.y, region.y) > 6 && Math.min(r.right, region.right) - Math.max(r.x, region.x) > 20)) continue;
      bodyFigureRegions.push({ ...region, isShadedTable: true, isMath: true, isAlgorithm: true });
    }
  }

  // Step 2e: boxes from the layout AI (see layout-ai.js) complete / correct the rule-based detections above:
  //  - a figure box that no region covers becomes a figure; several fragments inside one figure box merge into it
  //  - a display-formula box (plus its equation-number box) that no math region covers becomes a formula picture
  {
    const boxes = Array.isArray(aiLayout) ? aiLayout : [];
    const area = (o) => Math.max(0, o.right - o.x) * Math.max(0, o.bottom - o.y);
    const inter = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));
    const toReg = (d, pad = 2) => {
      const x = Math.max(0, d.x0 - pad);
      const y = Math.max(0, d.y0 - pad);
      const right = Math.min(pageW, d.x1 + pad);
      const bottom = Math.min(pageH, d.y1 + pad);
      return { x, y, right, bottom, w: right - x, h: bottom - y };
    };
    const linesIn = (reg, margin = 0) => lines.filter((ln) => {
      const cx = ln.x + ln.width / 2;
      const cy = ln.y + ln.height / 2;
      return cx >= reg.x - margin && cx <= reg.right + margin && cy >= reg.y - margin && cy <= reg.bottom + margin;
    });
    const isProse = (ln) => ln.text.length >= 50 && (ln.text.match(/\p{L}{4,}/gu) || []).length >= 8;
    // share of the region's pixels that are ink but NOT part of a text line: strokes, bars, markers, picture content
    const inkOutsideText = (reg, inLines) => {
      let total = 0;
      let ink = 0;
      const boxes2 = inLines.map((ln) => ({ x: ln.x - 3, r: ln.right + 3, y: ln.y - 3, b: ln.bottom + 3 }));
      for (let y = Math.floor(reg.y); y < reg.bottom; y += 2) {
        for (let x = Math.floor(reg.x); x < reg.right; x += 2) {
          if (boxes2.some((b) => x >= b.x && x <= b.r && y >= b.y && y <= b.b)) continue;
          total++;
          if (getPixelLuma(pagePixels, pageW, x, y) < 200) ink++;
        }
      }
      return total ? ink / total : 0;
    };
    const aiHeaderY = pageH * 0.045;
    const aiFooterY = pageH * 0.955;

    for (const d of boxes.filter((b) => b.cls === 'figure' && b.score >= 0.48)) {
      const reg = toReg(d);
      if (reg.w < 58 || reg.h < 58 || reg.y < aiHeaderY || reg.bottom > aiFooterY) continue;
      // a caption INSIDE the box means it spans more than one figure (the caption of the upper one sits between them): never merge those
      if (linesIn(reg).some((ln) => FIG_CAPTION_RE.test(ln.text) || TABLE_CAPTION_RE.test(ln.text))) continue;
      // two captions side by side right under the box = two figures next to each other, however the AI boxed them
      if (lines.filter((ln) => FIG_CAPTION_RE.test(ln.text) && ln.y >= reg.bottom - 6 && ln.y <= reg.bottom + pageH * 0.08 && ln.x >= reg.x - 6 && ln.x <= reg.right).length >= 2) continue;
      const cover = bodyFigureRegions.filter((o) => !o.isMath && !o.isAlgorithm && inter(o, reg) > 0.2 * Math.min(area(o), area(reg)));
      if (!cover.length) {
        const inLines = linesIn(reg);
        if (inLines.filter(isProse).length >= 2) continue; // a text block mistaken for a picture
        // a tinted callout / text box: real text on a coloured background is kept as translatable text, not turned into a picture
        if (inLines.length >= 3 && inLines.filter((ln) => (ln.bgSat || 0) >= 14).length >= inLines.length * 0.5) continue;
        // only text, no drawing at all (a pull-quote set in big type): it stays translatable text
        if (inLines.length >= 2 && inkOutsideText(reg, inLines) < 0.004) continue;
        // dense running words (a pull-quote with a decorative mark): lots of the box is text made of word groups, not axis labels / legends
        {
          const chars = inLines.reduce((a, ln) => a + ln.text.length, 0);
          const wordsAvg = inLines.reduce((a, ln) => a + (ln.text.match(/\p{L}{2,}/gu) || []).length, 0) / inLines.length;
          const textArea = inLines.reduce((a, ln) => a + ln.width * ln.height, 0);
          if (inLines.length >= 4 && chars >= 70 && wordsAvg >= 2.2 && textArea >= 0.18 * area(reg)) continue;
        }
        bodyFigureRegions.push(reg);
      } else if (cover.length >= 2 && cover.every((o) => inter(o, reg) >= 0.55 * area(o)) && area(reg) < pageW * pageH * 0.7 && !linesIn(reg).some((ln) => ln.text.length > 60 && isProse(ln)) && !(linesIn(reg).length >= 3 && linesIn(reg).filter((ln) => (ln.bgSat || 0) >= 14).length >= linesIn(reg).length * 0.5)) {
        // fragments of one figure: replace them with the whole
        for (const o of cover) bodyFigureRegions.splice(bodyFigureRegions.indexOf(o), 1);
        bodyFigureRegions.push(reg);
      } else if (cover.length === 1 && !cover[0].isShadedTable && inter(cover[0], reg) >= 0.72 * area(cover[0]) && area(reg) > 1.2 * area(cover[0])) {
        // the heuristic found only one box of a diagram; the AI's figure also holds its flowchart nodes / legend / panel labels
        const extra = linesIn(reg).filter((ln) => !(ln.x >= cover[0].x - 2 && ln.right <= cover[0].right + 2 && ln.y >= cover[0].y - 2 && ln.bottom <= cover[0].bottom + 2));
        const tinted = extra.length >= 2 && extra.filter((ln) => (ln.bgSat || 0) >= 14).length >= extra.length * 0.5;
        // legend / flowchart labels are short: a long sentence among them means the AI box also holds ordinary text
        const wordy = extra.some((ln) => ln.text.length > 52);
        if (!tinted && !wordy && !extra.some(isProse) && !extra.some((ln) => FIG_CAPTION_RE.test(ln.text) || TABLE_CAPTION_RE.test(ln.text))) {
          Object.assign(cover[0], { x: reg.x, y: reg.y, right: reg.right, bottom: reg.bottom, w: reg.w, h: reg.h });
        }
      }
    }

    for (const d of boxes.filter((b) => b.cls === 'formula' && b.score >= 0.6)) {
      let reg = toReg(d, 3);
      if (reg.w < 40 || reg.h < 10 || reg.y < aiHeaderY || reg.bottom > aiFooterY) continue;
      // the equation number box sitting at the right of the formula, on the same rows
      const cap = boxes
        .filter((b) => b.cls === 'formula_caption' && b.score >= 0.5 && b.x0 >= d.x1 - 6 && Math.min(b.y1, d.y1) - Math.max(b.y0, d.y0) > 0.4 * Math.min(b.y1 - b.y0, d.y1 - d.y0))
        .sort((a, b) => a.x0 - b.x0)[0];
      let eqNo;
      if (cap) {
        const capReg = toReg(cap, 3);
        const txt = linesIn(capReg).map((ln) => ln.text).join(' ');
        eqNo = (/\((\d{1,3}[a-z]?)\)/.exec(txt) || [])[1];
        reg = { x: Math.min(reg.x, capReg.x), y: Math.min(reg.y, capReg.y), right: Math.max(reg.right, capReg.right), bottom: Math.max(reg.bottom, capReg.bottom), w: 0, h: 0 };
        reg.w = reg.right - reg.x;
        reg.h = reg.bottom - reg.y;
      }
      const cover = bodyFigureRegions.filter((o) => inter(o, reg) > 0.25 * Math.min(area(o), area(reg)));
      if (cover.some((o) => !o.isMath)) continue; // inside a figure / table already
      const inside = linesIn(reg);
      if (inside.some(isProse) || (inside.map((ln) => ln.text).join(' ').match(/\p{L}{5,}/gu) || []).length > 6) continue; // prose, not a display formula
      if (cover.length) {
        // an existing formula picture: keep it unless the AI's box is clearly the more complete one
        const o = cover[0];
        if (cover.length === 1 && inter(o, reg) >= 0.9 * area(o) && area(reg) > 1.4 * area(o)) {
          Object.assign(o, { x: reg.x, y: reg.y, right: reg.right, bottom: reg.bottom, w: reg.w, h: reg.h });
          if (eqNo && !o.eqNo) o.eqNo = eqNo;
        }
        continue;
      }
      const hint = inside.filter((ln) => !(cap && ln.x >= toReg(cap, 3).x)).map((ln) => ln.text).join(' ').replace(/\s*\(\d{1,3}[a-z]?\)\s*$/, '');
      bodyFigureRegions.push({ ...reg, isShadedTable: true, isMath: true, eqNo, mathHint: hint, fromAi: true });
    }
  }

  // Filter out ONLY lines sitting inside detected figures / cropped shaded tables (NEVER delete yellow-highlighted prose!)
  const cleanLines = lines.filter((ln) => {
    if (shadedNativeLines.has(ln)) return false;
    const cx = ln.x + ln.width * 0.5;
    const cy = ln.y + ln.height * 0.5;
    if (isPointInRegions(cx, cy, bodyFigureRegions, 4)) return false;
    return true;
  });

  // Step 3: Detect & reconstruct NATIVE GRID TABLES (Table 1, Table 2, etc.)
  const tableLines = cleanLines.filter((ln) => ln.isTableCellLine).sort((a, b) => a.y - b.y || a.x - b.x);
  const tableGroups = [];
  for (const tl of tableLines) {
    const grp = tableGroups.find((g) => tl.y <= g.bottom + 42 && tl.bottom >= g.y - 42);
    if (grp) {
      grp.lines.push(tl);
      grp.x = Math.min(grp.x, tl.x);
      grp.y = Math.min(grp.y, tl.y);
      grp.right = Math.max(grp.right, tl.right);
      grp.bottom = Math.max(grp.bottom, tl.bottom);
    } else {
      tableGroups.push({ lines: [tl], x: tl.x, y: tl.y, right: tl.right, bottom: tl.bottom });
    }
  }

  const nativeTableBlocks = [];
  const consumedTableLines = new Set();
  const rejectedTableRegions = []; // reconstructed grids that looked unreliable: kept as pixel-exact images instead

  for (const grp of tableGroups) {
    let { rowLines, colLines } = detectTableGrid(pagePixels, pageW, pageH, grp);
    // A centred header row ("Tiêu chí | GitHub Copilot | ...") has no cell border near its text, so it was not counted as part of the group:
    // when the grid has one more rule just above the rows we found, that rule is the table's real top edge
    if (rowLines.length >= 3) {
      const wide = detectTableGrid(pagePixels, pageW, pageH, grp, Math.max(80, pageH * 0.045));
      const firstRule = rowLines[0];
      const above = wide.rowLines.filter((y) => y < firstRule - 8);
      const topRule = above.length ? above[above.length - 1] : null;
      if (topRule !== null && firstRule - topRule <= Math.max(80, pageH * 0.045)) {
        const hasText = cleanLines.some((ln) => ln.y + ln.height * 0.5 > topRule && ln.y + ln.height * 0.5 < firstRule && ln.text.trim());
        const captionBetween = cleanLines.some((ln) => ln.bottom > topRule && ln.y < firstRule && TABLE_CAPTION_RE.test(ln.text));
        if (hasText && !captionBetween) rowLines = [topRule, ...rowLines];
      }
    }
    if (rowLines.length >= 3 && colLines.length >= 3) {
      const numRows = rowLines.length - 1;
      const numCols = colLines.length - 1;
      const grid = Array.from({ length: numRows }, () => Array.from({ length: numCols }, () => []));
      const assignedTableLines = [];

      // Pull ALL cleanLines whose center falls inside the real table bounding box!
      const tTop = rowLines[0] - 2;
      const tBot = rowLines[rowLines.length - 1] + 2;
      const tLeft = colLines[0] - 2;
      const tRight = colLines[colLines.length - 1] + 2;

      for (const ln of cleanLines) {
        const cx = ln.x + ln.width * 0.5;
        const cy = ln.y + ln.height * 0.5;
        if (cx < tLeft || cx > tRight || cy < tTop || cy > tBot) continue;

        let rIdx = -1;
        for (let r = 0; r < numRows; r++) {
          if (cy >= rowLines[r] - 3 && cy <= rowLines[r + 1] + 3) { rIdx = r; break; }
        }
        let cIdx = -1;
        for (let c = 0; c < numCols; c++) {
          if (cx >= colLines[c] - 3 && cx <= colLines[c + 1] + 3) { cIdx = c; break; }
        }
        if (rIdx >= 0 && cIdx >= 0) {
          grid[rIdx][cIdx].push(ln);
          assignedTableLines.push(ln);
        }
      }

      const joinCell = (arr) =>
        arr
          .sort((a, b) => a.y - b.y || a.x - b.x)
          .reduce((acc, cur) => {
            if (!acc) return cur.text;
            if (acc.endsWith('-') && /^[a-z]/.test(cur.text)) return acc.slice(0, -1) + cur.text;
            return `${acc} ${cur.text}`;
          }, '')
          .replace(/\s+/g, ' ')
          .trim();

      const matrix = grid.map((row) => row.map(joinCell)).filter((row) => row.some((cell) => cell.length > 0));
      if (matrix.length >= 2) {
        const tableSource = { headers: matrix[0], rows: matrix.slice(1) };
        if (isTableTrustworthy(tableSource)) {
          nativeTableBlocks.push({
            y: tTop,
            bottom: tBot,
            x: tLeft,
            right: tRight,
            type: 'table',
            source: tableSource,
            // real rule positions: the in-place export draws each translated cell inside its own original cell
            gridPx: matrix.length === numRows && matrix[0].length === numCols ? { cols: colLines.slice(), rows: rowLines.slice() } : undefined
          });
          for (const l of assignedTableLines) consumedTableLines.add(l);
        } else {
          rejectedTableRegions.push({ x: tLeft, y: tTop, right: tRight, bottom: tBot });
        }
      }
    }
  }

  nativeTableBlocks.push(...shadedNativeBlocks);

  // Step 3b: tables with NO vertical rules (only horizontal lines, or none): rebuild them from the text geometry under a "Table N." caption
  for (const cap of cleanLines.filter((ln) => TABLE_CAPTION_RE.test(ln.text) && !consumedTableLines.has(ln))) {
    if (nativeTableBlocks.some((t) => t.y >= cap.bottom - 6 && t.y - cap.bottom < pageH * 0.06)) continue;
    // Skip side-margin captions whose table was already captured to their right (Step 1.9)
    if (bodyFigureRegions.some((r) => r.isRuleTable && r.x >= cap.right - 14 && Math.min(r.bottom, cap.bottom + 28) > Math.max(r.y, cap.y - 24))) continue;
    const below = cleanLines
      .filter((ln) => !consumedTableLines.has(ln) && ln !== cap && ln.y >= cap.bottom - 2 && ln.text.trim())
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const rowLines = [];
    let prevBottom = cap.bottom;
    for (const ln of below) {
      if (ln.y - prevBottom > Math.max(ln.fontSize || 10, 9) * 2.6 && rowLines.length) break;
      if (FIG_CAPTION_RE.test(ln.text) || TABLE_CAPTION_RE.test(ln.text)) break;
      const segs = splitLinesIntoCellSegments([ln], pagePixels, pageW, pageH).length;
      // a single wide line after the rows is the paragraph that follows the table
      if (segs === 1 && ln.width > pageW * 0.45 && rowLines.length >= 2) break;
      rowLines.push(ln);
      prevBottom = Math.max(prevBottom, ln.bottom);
      if (rowLines.length > 80) break;
    }
    if (rowLines.length < 3) continue;
    const region = {
      x: Math.min(...rowLines.map((l) => l.x)),
      right: Math.max(...rowLines.map((l) => l.right)),
      y: Math.min(...rowLines.map((l) => l.y)),
      bottom: Math.max(...rowLines.map((l) => l.bottom))
    };
    region.w = region.right - region.x;
    region.h = region.bottom - region.y;
    if (region.w < pageW * 0.5) continue;
    const native = buildNativeTableFromRegion(region, rowLines, pagePixels, pageW, pageH);
    if (!native) continue;
    if (!isTableTrustworthy(native.block.source)) {
      rejectedTableRegions.push({ x: region.x, y: region.y, right: region.right, bottom: region.bottom });
      continue;
    }
    nativeTableBlocks.push(native.block);
    for (const g of native.grid) consumedTableLines.add(g);
  }

  // Step 3c: every remaining "Table N" caption whose table could not be rebuilt reliably (merged header cells, tables inside one column,
  // caption above OR below, rules only): crop the table as a pixel-exact image and translate its words in place (figTexts).
  {
    // does region r sit in the same column as a caption starting at x? (same test used for the table's own rules)
    const sameColumn = (r, x) => r.x <= x + pageW * 0.22 && r.right >= x + pageW * 0.1 && r.x >= x - pageW * 0.12 - (r.right - r.x) * 0;
    const covers = (r, y0, y1, capX) => Math.min(r.bottom, y1) - Math.max(r.y, y0) > 8 && sameColumn(r, capX);
    const regionsNow = () => [...bodyFigureRegions, ...nativeTableBlocks];
    const isProseRow = (ln, unionW) =>
      ln.width >= unionW * 0.85 && ln.text.length >= 60 && (ln.text.match(/\p{L}{2,}/gu) || []).length >= 9;
    const captionLines = cleanLines.filter((ln) => TABLE_CAPTION_RE.test(ln.text) && !consumedTableLines.has(ln) && ln.width < pageW * 0.9);

    for (const cap of captionLines) {
      const fs = Math.max(cap.fontSize || 10, 8);
      // already handled by a native table / figure image right below or right above this caption
      if (regionsNow().some((r) => covers(r, cap.bottom - 4, cap.bottom + pageH * 0.2, cap.x) && r.y - cap.bottom < pageH * 0.2)) continue;
      if (regionsNow().some((r) => cap.y - r.bottom >= -4 && cap.y - r.bottom <= fs * 1.4 && sameColumn(r, cap.x))) continue;

      const attempt = (dir) => {
        const win = dir === 'below'
          ? [cap.bottom - 2, Math.min(pageH, cap.bottom + pageH * 0.9)]
          : [Math.max(0, cap.y - pageH * 0.9), cap.y + 2];
        const all = findHorizontalRules(pagePixels, pageW, pageH, win[0], win[1], pageW * 0.1)
          .filter((r) => r.y0 > pageH * 0.075 && r.y1 < pageH * 0.89) // running header / footer separators are not table borders
          .filter((r) => r.x0 >= cap.x - pageW * 0.12 && r.x0 <= cap.x + pageW * 0.22 && r.x1 >= cap.x + pageW * 0.1);
        if (!all.length) return null;
        const longEnough = (r) => r.x1 - r.x0 >= pageW * 0.2;
        let anchor;
        if (dir === 'below') {
          anchor = all.find(longEnough);
          if (!anchor || anchor.y0 - cap.bottom > pageH * 0.2) return null;
          // only caption text may sit between the caption line and the first rule
          const between = cleanLines.filter((ln) => ln !== cap && ln.y >= cap.bottom - 2 && ln.bottom <= anchor.y0 + 1 && ln.x >= cap.x - 10 && ln.x <= anchor.x1 + pageW * 0.02 && ln.text.trim());
          if (between.some((ln) => Math.abs(ln.x - cap.x) > 10 || Math.abs((ln.fontSize || 0) - (cap.fontSize || 0)) > 2.6)) return null;
        } else {
          anchor = [...all].reverse().find(longEnough);
          if (!anchor || cap.y - anchor.y1 > fs * 3.2) return null;
        }
        const order = dir === 'below' ? all.filter((r) => r.y0 >= anchor.y0) : all.filter((r) => r.y0 <= anchor.y0).reverse();
        let kept = [anchor];
        let ux0 = anchor.x0;
        let ux1 = anchor.x1;
        for (const r of order) {
          if (r === anchor) continue;
          if (r.x0 < ux0 - pageW * 0.04 || r.x1 > ux1 + pageW * 0.04) continue; // belongs to another column / figure
          const prev = kept[kept.length - 1];
          const lo = dir === 'below' ? prev.y1 : r.y1;
          const hi = dir === 'below' ? r.y0 : prev.y0;
          if (Math.abs(r.y0 - prev.y0) > pageH * 0.6) break;
          const inside = cleanLines.filter((ln) => ln.y >= lo - 1 && ln.bottom <= hi + 1 && ln.x >= ux0 - 6 && ln.right <= ux1 + 6 && ln.text.trim());
          const capBetween = cleanLines.some(
            (ln) => ln !== cap && ln.y >= lo - 1 && ln.bottom <= hi + 1 && ln.x <= ux1 && ln.right >= ux0 - pageW * 0.15 && (TABLE_CAPTION_RE.test(ln.text) || FIG_CAPTION_RE.test(ln.text))
          );
          const proseCount = cleanLines.filter(
            (ln) => ln.y >= lo - 1 && ln.bottom <= hi + 1 && ln.x <= ux1 && ln.right >= ux0 && ln.text.length >= 45 && (ln.text.match(/\p{L}{2,}/gu) || []).length >= 8
          ).length;
          if (capBetween || proseCount >= 3 || inside.some((ln) => isProseRow(ln, ux1 - ux0))) break;
          kept.push(r);
          ux0 = Math.min(ux0, r.x0);
          ux1 = Math.max(ux1, r.x1);
        }
        if (kept.length < 2) return null;
        const ys = kept.map((r) => [r.y0, r.y1]).flat();
        const region = { x: Math.max(0, ux0 - 3), right: Math.min(pageW, ux1 + 3), y: Math.min(...ys) - 2, bottom: Math.max(...ys) + 2 };
        region.w = region.right - region.x;
        region.h = region.bottom - region.y;
        const insideLines = cleanLines.filter((ln) => {
          const cx = ln.x + ln.width / 2;
          const cy = ln.y + ln.height / 2;
          return cx >= region.x && cx <= region.right && cy >= region.y && cy <= region.bottom && ln !== cap && ln.text.trim();
        });
        if (insideLines.length < 4 || region.h < 30) return null;
        return { region, insideLines };
      };

      let found = attempt('below') || attempt('above');
      if (!found) {
        // no rules at all (or unusual): reuse a rebuilt grid that was rejected as unreliable, starting under the caption text
        const rej = rejectedTableRegions.find((r) => r.y - cap.bottom > -fs * 6 && r.y - cap.bottom < pageH * 0.25 && Math.min(r.right, cap.x + pageW * 0.6) - Math.max(r.x, cap.x - pageW * 0.1) > 30);
        if (rej) {
          let top = rej.y;
          let last = cap;
          for (let g = 0; g < 10; g++) {
            const nx = cleanLines.find((l) => l !== last && l.y >= last.bottom - 2 && l.y - last.bottom <= fs * 0.9 && Math.abs(l.x - cap.x) <= 3 && Math.abs((l.fontSize || 0) - (cap.fontSize || 0)) <= 1.5 && l.y < rej.bottom);
            if (!nx) break;
            last = nx;
          }
          top = Math.max(top, last.bottom + 2);
          const region = { x: rej.x, right: rej.right, y: top, bottom: rej.bottom };
          region.w = region.right - region.x;
          region.h = region.bottom - region.y;
          const insideLines = cleanLines.filter((ln) => {
            const cx = ln.x + ln.width / 2;
            const cy = ln.y + ln.height / 2;
            return cx >= region.x && cx <= region.right && cy >= region.y && cy <= region.bottom && ln !== cap && ln.text.trim();
          });
          if (insideLines.length >= 4 && region.h >= 30) found = { region, insideLines };
        }
      }
      if (!found) continue;
      const { region, insideLines } = found;
      if (regionsNow().some((r) => Math.min(r.bottom, region.bottom) - Math.max(r.y, region.y) > region.h * 0.4 && Math.min(r.right, region.right) - Math.max(r.x, region.x) > region.w * 0.4)) continue;
      bodyFigureRegions.push({ ...region, isShadedTable: true, isRuleTable: true });
      for (const ln of insideLines) consumedTableLines.add(ln);
    }
  }

  // Rejected grids that no caption claimed (e.g. survey tables in an appendix): still keep them as pixel-exact images
  for (const rej of rejectedTableRegions) {
    const region = { x: rej.x, right: rej.right, y: rej.y, bottom: rej.bottom, w: rej.right - rej.x, h: rej.bottom - rej.y };
    if (region.w < pageW * 0.25 || region.h < 40) continue;
    const insideLines = cleanLines.filter((ln) => {
      const cx = ln.x + ln.width / 2;
      const cy = ln.y + ln.height / 2;
      return cx >= region.x && cx <= region.right && cy >= region.y && cy <= region.bottom && ln.text.trim() && !consumedTableLines.has(ln);
    });
    if (insideLines.length < 6 || insideLines.some((ln) => TABLE_CAPTION_RE.test(ln.text) || FIG_CAPTION_RE.test(ln.text))) continue;
    // running text inside the box means the "grid" is page furniture around prose (a table rule plus two text columns), not a table
    const proseInside = insideLines.filter((ln) => ln.text.length >= 45 && (ln.text.match(/\p{L}{2,}/gu) || []).length >= 8).length;
    if (proseInside >= 3) continue;
    const taken = [...bodyFigureRegions, ...nativeTableBlocks].some((r) => {
      const ix = Math.min(r.right, region.right) - Math.max(r.x, region.x);
      const iy = Math.min(r.bottom, region.bottom) - Math.max(r.y, region.y);
      if (ix <= 0 || iy <= 0) return false;
      // overlaps a third of this region, or swallows most of a region that already exists (a table inside a much taller box)
      return (iy > region.h * 0.3 && ix > region.w * 0.3) || (ix * iy > 0.6 * Math.max(1, (r.right - r.x) * (r.bottom - r.y)));
    });
    if (taken) continue;
    bodyFigureRegions.push({ ...region, isShadedTable: true, isRuleTable: true });
    for (const ln of insideLines) consumedTableLines.add(ln);
  }

  // Step 3d: tables WITHOUT a "Table N" caption that are drawn with horizontal rules only (top / header / bottom rule, the usual booktabs look):
  // a stack of 2+ equally wide rules whose rows split into cells and contain no prose is kept as a pixel-exact table picture.
  {
    // wide bounds on purpose: journal pages put a table right under the running header (rule at ~5.6 %) or just above the footer (bottom rule at ~90 %)
    const rules = findHorizontalRules(pagePixels, pageW, pageH, pageH * 0.068, pageH * 0.93, pageW * 0.3).filter((r) => r.y0 > pageH * 0.068 && r.y1 < pageH * 0.93);
    const usedRules = new Set();
    for (let i = 0; i < rules.length; i++) {
      if (usedRules.has(rules[i])) continue;
      const kept = [rules[i]];
      let blocked = false;
      for (let j = i + 1; j < rules.length && !blocked; j++) {
        const r = rules[j];
        const prev = kept[kept.length - 1];
        if (usedRules.has(r) || Math.abs(r.x0 - rules[i].x0) > pageW * 0.05 || Math.abs(r.x1 - rules[i].x1) > pageW * 0.05) continue;
        if (r.y0 - prev.y1 > pageH * 0.35) break;
        const between = cleanLines.filter((ln) => ln.y >= prev.y1 - 1 && ln.bottom <= r.y0 + 1 && ln.x >= rules[i].x0 - 6 && ln.right <= rules[i].x1 + 6 && ln.text.trim());
        const proseRows = between.filter((ln) => ln.text.length >= 45 && (ln.text.match(/\p{L}{2,}/gu) || []).length >= 8 && ln.width > (rules[i].x1 - rules[i].x0) * 0.6).length;
        if (proseRows >= 2 || between.some((ln) => TABLE_CAPTION_RE.test(ln.text) || FIG_CAPTION_RE.test(ln.text))) {
          blocked = true;
          break;
        }
        // one or two single-cell lines between two rules is a heading / caption line, not table rows: the next rule opens ANOTHER table
        const gapLines = cleanLines.filter((ln) => ln.y >= prev.y1 - 1 && ln.bottom <= r.y0 + 1 && ln.right >= rules[i].x0 && ln.x <= rules[i].x1 && ln.text.trim());
        if (gapLines.length > 0 && gapLines.length <= 2 && !gapLines.some((ln) => splitLinesIntoCellSegments([ln], pagePixels, pageW, pageH).length >= 2)) break;
        kept.push(r);
      }
      if (kept.length < 2) continue;
      const region = { x: Math.max(0, rules[i].x0 - 3), right: Math.min(pageW, Math.max(...kept.map((r) => r.x1)) + 3), y: kept[0].y0 - 2, bottom: kept[kept.length - 1].y1 + 2 };
      region.w = region.right - region.x;
      region.h = region.bottom - region.y;
      if (region.w < pageW * 0.3 || region.h < 40) continue;
      const insideLines = cleanLines.filter((ln) => {
        const cx = ln.x + ln.width / 2;
        const cy = ln.y + ln.height / 2;
        return cx >= region.x && cx <= region.right && cy >= region.y && cy <= region.bottom && ln.text.trim() && !consumedTableLines.has(ln);
      });
      if (insideLines.length < 5 || insideLines.some((ln) => TABLE_CAPTION_RE.test(ln.text) || FIG_CAPTION_RE.test(ln.text))) continue;
      const multi = insideLines.filter((ln) => splitLinesIntoCellSegments([ln], pagePixels, pageW, pageH).length >= 2).length;
      const wordy = insideLines.filter((ln) => ln.text.length >= 70 && ln.width > region.w * 0.6).length;
      // cells wrap onto several short lines, so rows are not always multi-cell: three or more columns of narrow lines is the other proof
      const cellLines = insideLines.filter((ln) => ln.width < region.w * 0.5);
      const columnsOf = (at) => {
        const bins = new Map();
        for (const ln of cellLines) {
          const k = Math.round(at(ln) / (pageW * 0.03));
          bins.set(k, (bins.get(k) || 0) + 1);
        }
        return [...bins.values()].filter((c) => c >= 2).length;
      };
      const columns = Math.max(columnsOf((l) => l.x), columnsOf((l) => l.x + l.width / 2));
      // top + header + bottom rule (the booktabs look) around lines that are not prose is a table whatever the cell layout
      const proseLike = insideLines.some((ln) => ln.text.length >= 60 && (ln.text.match(/\p{L}{2,}/gu) || []).length >= 9);
      const tableLike =
        (multi >= 3 && (multi >= insideLines.length * 0.35 || (columns >= 3 && cellLines.length >= insideLines.length * 0.6))) ||
        (columns >= 4 && insideLines.length >= 8 && cellLines.length >= insideLines.length * 0.8) ||
        (kept.length >= 3 && !proseLike);
      if (!tableLike || wordy > 1) continue;
      const clash = (r) => Math.min(r.bottom, region.bottom) - Math.max(r.y, region.y) > region.h * 0.3 && Math.min(r.right, region.right) - Math.max(r.x, region.x) > region.w * 0.3;
      if (nativeTableBlocks.some(clash)) continue;
      // an earlier step may have boxed only the BODY of this table (e.g. from the header rule down, missing the header row): the full rule stack replaces it
      const clashing = bodyFigureRegions.filter(clash);
      const replaceable = clashing.every(
        (r) => !r.fromAi && r.y >= region.y - 10 && r.bottom <= region.bottom + 10 && r.right <= region.right + 12
      );
      if (clashing.length && !replaceable) continue;
      for (const r of clashing) bodyFigureRegions.splice(bodyFigureRegions.indexOf(r), 1);
      bodyFigureRegions.push({ ...region, isShadedTable: true, isRuleTable: true });
      for (const ln of insideLines) consumedTableLines.add(ln);
      for (const r of kept) usedRules.add(r);
    }
  }

  // Layout AI: a table box that neither the native-grid nor the rule-based detection claimed is kept as a pixel-exact table picture
  if (Array.isArray(aiLayout)) {
    // confident boxes (>= 0.7) are trusted; weaker ones (0.5-0.7, e.g. a rule-only table next to another table) must also look like a table in the text
    for (const d of aiLayout.filter((b) => b.cls === 'table' && b.score >= 0.5).sort((a, b) => b.score - a.score)) {
      const region = { x: Math.max(0, d.x0 - 3), right: Math.min(pageW, d.x1 + 3), y: Math.max(0, d.y0 - 3), bottom: Math.min(pageH, d.y1 + 3) };
      region.w = region.right - region.x;
      region.h = region.bottom - region.y;
      if (region.w < pageW * 0.2 || region.h < 40 || region.y < pageH * 0.045 || region.bottom > pageH * 0.955) continue;
      const taken = [...bodyFigureRegions, ...nativeTableBlocks].some(
        (r) => Math.min(r.bottom, region.bottom) - Math.max(r.y, region.y) > region.h * 0.3 && Math.min(r.right, region.right) - Math.max(r.x, region.x) > region.w * 0.3
      );
      if (taken) continue;
      const insideLines = cleanLines.filter((ln) => {
        const cx = ln.x + ln.width / 2;
        const cy = ln.y + ln.height / 2;
        return cx >= region.x && cx <= region.right && cy >= region.y && cy <= region.bottom && ln.text.trim() && !consumedTableLines.has(ln);
      });
      if (insideLines.length < 4 || insideLines.some((ln) => TABLE_CAPTION_RE.test(ln.text) || FIG_CAPTION_RE.test(ln.text))) continue;
      if (d.score < 0.7) {
        // several rows that split into 2+ cells and no prose-width lines; otherwise it is a loose box around text
        const multi = insideLines.filter((ln) => splitLinesIntoCellSegments([ln], pagePixels, pageW, pageH).length >= 2).length;
        const wordy = insideLines.filter((ln) => ln.text.length >= 70 && ln.width > region.w * 0.6).length;
        if (multi < 3 || multi < insideLines.length * 0.3 || wordy > 1) continue;
      }
      bodyFigureRegions.push({ ...region, isShadedTable: true, isRuleTable: true, fromAi: true });
      for (const ln of insideLines) consumedTableLines.add(ln);
    }
  }

  // A caption set in the left margin shares its text rows with the table / figure beside it, so a caption line and the first
  // cell text of that table can have been assembled into ONE line. Cut such a line at the region's left edge: the part inside the
  // region belongs to the table (consumed below), the rest stays the caption.
  {
    const sideRegions = [...bodyFigureRegions.filter((r) => !r.isMath), ...nativeTableBlocks];
    for (const reg of sideRegions) {
      for (let i = cleanLines.length - 1; i >= 0; i--) {
        const ln = cleanLines[i];
        if (ln.x >= reg.x - 3 || ln.right <= reg.x + 8 || ln.bottom <= reg.y || ln.y >= reg.bottom) continue;
        const cy = ln.y + ln.height / 2;
        if (cy < reg.y || cy > reg.bottom || consumedTableLines.has(ln)) continue;
        const segs = splitLinesIntoCellSegments([ln], pagePixels, pageW, pageH);
        if (segs.length < 2) continue;
        const outside = segs.filter((s) => s.right <= reg.x + 2);
        const inside = segs.filter((s) => s.x >= reg.x - 4);
        if (!outside.length || !inside.length || outside.length + inside.length !== segs.length) continue;
        cleanLines.splice(i, 1, ...segs);
        for (const s of inside) consumedTableLines.add(s);
        lines.splice(lines.indexOf(ln) >= 0 ? lines.indexOf(ln) : lines.length, lines.indexOf(ln) >= 0 ? 1 : 0, ...(lines.indexOf(ln) >= 0 ? segs : []));
      }
    }
  }

  // Remaining non-table lines for prose, headings, bullets, captions & references
  const proseLines = cleanLines.filter((ln) => !consumedTableLines.has(ln));

  // Detect Table of Contents / List of Tables pages so TOC rows stay cleanly separated and NEVER trigger inReferences!
  const dotLeaderLines = proseLines.filter((ln) => /\.{4,}/.test(ln.text)).length;
  const rightPageNums = proseLines.filter((ln) => ln.x > pageW * 0.78 && /^\d{1,3}$/.test(ln.text.trim())).length;
  const pageHeaderText = proseLines.filter((ln) => ln.y < pageH * 0.12).map((ln) => ln.text).join(' ');
  const isTocPage =
    /Table of contents|List of tables|List of figures|Mục lục/i.test(pageHeaderText) ||
    dotLeaderLines >= 4 ||
    rightPageNums >= 6;

  // General N-Column white-gutter detection (supports 1, 2, 3, 4, 5, 6+ columns AND mixed-column bands on the same page!)
  const midBodyLines = proseLines.filter((ln) => ln.y > pageH * 0.085 && ln.y < pageH * 0.90 && ln.text.length > 4);
  const pageColInfo = isTocPage
    ? { colCount: 1, isTwoCol: false, gutters: [], colWidthsPct: [100] }
    : detectPageColumns(midBodyLines, pageW);

  // Also check if wide full-width figures/tables divide the page into sections with DIFFERENT column counts (e.g. 2-col above, 3-col below!)
  const wideMediaDividers = [];
  for (const r of bodyFigureRegions) {
    if (r.w >= pageW * 0.54) wideMediaDividers.push({ y: r.y, bottom: r.bottom });
  }
  for (const t of nativeTableBlocks) {
    if (t.right - t.x >= pageW * 0.54) wideMediaDividers.push({ y: t.y, bottom: t.bottom });
  }
  wideMediaDividers.sort((a, b) => a.y - b.y);

  // Build vertical slices between wide media dividers and detect each slice's exact column grid independently when appropriate
  const verticalSlices = [];
  if (!isTocPage && wideMediaDividers.length > 0) {
    let cursorY = 0;
    for (const div of wideMediaDividers) {
      if (div.y - cursorY >= pageH * 0.14) {
        const sliceLines = midBodyLines.filter((ln) => ln.y >= cursorY && ln.bottom <= div.y + 4);
        const sliceInfo = detectPageColumns(sliceLines, pageW);
        const tinyInfo = sliceInfo.colCount >= 2 ? null : detectTinyTwoColumn(proseLines.filter((ln) => ln.y >= cursorY - 2 && ln.bottom <= div.y + 4 && ln.text.length > 4), pageW);
        verticalSlices.push({ y: cursorY, bottom: div.y, colInfo: sliceInfo.colCount >= 2 ? sliceInfo : tinyInfo || pageColInfo });
      } else if (div.y - cursorY >= pageH * 0.04) {
        const tiny = detectTinyTwoColumn(proseLines.filter((ln) => ln.y >= cursorY - 2 && ln.bottom <= div.y + 4 && ln.text.length > 4), pageW);
        if (tiny) verticalSlices.push({ y: cursorY, bottom: div.y, colInfo: tiny });
      }
      cursorY = Math.max(cursorY, div.bottom);
    }
    if (pageH - cursorY >= pageH * 0.14) {
      const sliceLines = midBodyLines.filter((ln) => ln.y >= cursorY && ln.bottom <= pageH);
      const sliceInfo = detectPageColumns(sliceLines, pageW);
      const tinyInfo = sliceInfo.colCount >= 2 ? null : detectTinyTwoColumn(proseLines.filter((ln) => ln.y >= cursorY - 2 && ln.y < pageH * 0.945 && ln.text.length > 4), pageW);
      verticalSlices.push({ y: cursorY, bottom: pageH, colInfo: sliceInfo.colCount >= 2 ? sliceInfo : tinyInfo || pageColInfo });
    } else if (pageH - cursorY >= pageH * 0.04) {
      // a few body lines left under the last figure / table: a short two-column band is still two columns
      const tiny = detectTinyTwoColumn(proseLines.filter((ln) => ln.y >= cursorY - 2 && ln.y < pageH * 0.945 && ln.text.length > 4), pageW);
      if (tiny) verticalSlices.push({ y: cursorY, bottom: pageH, colInfo: tiny });
    }
  }
  if (verticalSlices.length === 0) {
    verticalSlices.push({ y: 0, bottom: pageH, colInfo: pageColInfo });
  }

  // Elsevier / Vietnamese / international first-page layout: a narrow sidebar (ARTICLE INFO / Thông tin chung / Keywords)
  // beside a wide ABSTRACT / TÓM TẮT block, often stacked directly above a symmetric 50/50 2-column body.
  // Detect this asymmetric slice independently AND re-detect the body columns below it so gutters never pollute each other!
  if (!isTocPage) {
    const foldHead = (s) =>
      String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .replace(/[^a-zA-Z0-9]+/g, '')
        .toUpperCase();
    const isSidebarHeading = (l) =>
      /^(ARTICLEINFO|ARTICLEHISTORY|ARTICLEINFORMATION|THONGTINCHUNG|THONGTINBAIBAO|THONGTINTACGIA|LICHSUBAIBAO)$/.test(
        foldHead(l.text)
      );
    const isAbstractHeading = (l) =>
      /^(ABSTRACT|SUMMARY|TOMTAT|RESUMEN|RESUME|ABSTRAK)/.test(foldHead(l.text));

    const sideHead = proseLines.find((l) => isSidebarHeading(l) && l.y < pageH * 0.6);
    const absHead = sideHead
      ? proseLines.find(
          (l) =>
            isAbstractHeading(l) &&
            Math.abs(l.y - sideHead.y) < Math.max(10, (sideHead.fontSize || 10) * 1.4) &&
            l.x > sideHead.right + 8
        )
      : null;

    if (sideHead && absHead) {
      const fsz = Math.max(8, absHead.fontSize || 10);
      const absLines = proseLines
        .filter((l) => l.y >= absHead.y - 2 && l.x >= absHead.x - 10)
        .sort((a, b) => a.y - b.y);
      let absBottom = absHead.bottom;
      const absGroup = [];
      for (const l of absLines) {
        // Stop when a large gap appears OR when a line shifts significantly right/left to a body column margin
        const gap = l.y - absBottom;
        const xShift = Math.abs(l.x - absHead.x);
        const isSecondAbstract = isAbstractHeading(l) && xShift <= 16 && gap <= Math.max(36, fsz * 3.4);
        if (absGroup.length > 0 && !isSecondAbstract) {
          if (gap > Math.max(22, fsz * 2.2)) break;
          // Allow small first-line paragraph indent (<= 24px), reject jump to right column (e.g. +140px)
          if (xShift > 26 && !(l.x > absHead.x && l.x - absHead.x <= fsz * 2.8)) break;
        }
        absGroup.push(l);
        absBottom = Math.max(absBottom, l.bottom);
      }

      const sideLines = proseLines.filter(
        (l) => l.y >= sideHead.y - 2 && l.bottom <= absBottom + 8 && l.right < absHead.x - 6
      );
      if (sideLines.length >= 2 && absBottom - absHead.y > fsz * 3) {
        const leftMaxRight = Math.max(...sideLines.map((l) => l.right));
        const gx = (leftMaxRight + absHead.x) / 2;
        const absRight = Math.max(...absGroup.map((l) => l.right));
        const edges = [Math.min(...sideLines.map((l) => l.x)), gx, absRight];
        const span = Math.max(100, edges[2] - edges[0]);
        const sidebarTop = Math.min(sideHead.y, absHead.y) - 4;
        const sidebarBottom = Math.max(absBottom, ...sideLines.map((l) => l.bottom)) + 4;
        const sidebarSlice = {
          y: sidebarTop,
          bottom: sidebarBottom,
          colInfo: {
            colCount: 2,
            isTwoCol: true,
            gutters: [gx],
            colWidthsPct: [
              Math.max(12, Math.round(((gx - edges[0]) / span) * 1000) / 10),
              Math.max(12, Math.round(((edges[2] - gx) / span) * 1000) / 10)
            ],
            maxSingleColW: pageW * 0.8,
            isSidebarSlice: true
          }
        };

        // Re-detect columns cleanly for the body region strictly BELOW the sidebar+abstract block!
        const belowLines = proseLines.filter(
          (l) => l.y > sidebarBottom + 2 && l.y < pageH * 0.945 && l.text.length > 4
        );
        const belowDetected = detectPageColumns(belowLines, pageW);
        const belowTiny = belowDetected.colCount >= 2 ? null : detectTinyTwoColumn(belowLines, pageW);
        const belowColInfo =
          belowDetected.colCount >= 2 ? belowDetected : belowTiny || { colCount: 1, isTwoCol: false, gutters: [], colWidthsPct: [100] };

        const rebuilt = [
          { y: 0, bottom: sidebarTop - 1, colInfo: { colCount: 1, isTwoCol: false, gutters: [], colWidthsPct: [100] } },
          sidebarSlice
        ];
        // Keep any existing below-sidebar media-divided slices, or add the freshly detected body slice
        const existingBelow = verticalSlices.filter((s) => s.y >= sidebarBottom - 4);
        if (existingBelow.length > 0 && verticalSlices.length > 1) {
          rebuilt.push(...existingBelow);
        } else {
          rebuilt.push({ y: sidebarBottom + 1, bottom: pageH, colInfo: belowColInfo });
        }
        verticalSlices.length = 0;
        verticalSlices.push(...rebuilt);
      }
    }
  }

  // the first-page margin column found before line assembly: read it as its own column, apart from the article
  // a two-column body to the right of the margin column (three columns in all) is left to the column detection
  const bodyGutter = marginSidebar && verticalSlices.some((s) => (s.colInfo.gutters || []).some((g) => g > marginSidebar.xMax + pageW * 0.1));
  if (marginSidebar && !isTocPage && !bodyGutter && !verticalSlices.some((s) => s.colInfo.isSidebarSlice)) {
    const { x: gx, yStart, yEnd } = marginSidebar;
    const oneCol = { colCount: 1, isTwoCol: false, gutters: [], colWidthsPct: [100] };
    const leftPct = Math.max(12, Math.round((gx / pageW) * 100));
    verticalSlices.length = 0;
    if (yStart > 0) verticalSlices.push({ y: 0, bottom: yStart - 1, colInfo: oneCol });
    verticalSlices.push({
      y: yStart,
      bottom: yEnd,
      colInfo: { colCount: 2, isTwoCol: true, gutters: [gx], colWidthsPct: [leftPct, 100 - leftPct], maxSingleColW: pageW * 0.8, isSidebarSlice: true, isMarginSidebar: true }
    });
    if (yEnd < pageH) {
      // under it the article may go on in two columns
      const under = proseLines.filter((l) => l.y >= yEnd - 2 && l.y < pageH * 0.945 && l.text.length > 4);
      const found = detectPageColumns(under, pageW);
      const two = found.colCount >= 2 ? found : detectTinyTwoColumn(under, pageW);
      let cut = yEnd;
      if (two) {
        // its right column can start a line or two above the first line that reaches across the margin
        const right = proseLines.filter((l) => l.x >= two.gutters[0] - 3 && l.y < yEnd).sort((a, b) => b.y - a.y);
        for (const l of right) {
          if (cut - l.bottom > (l.bottom - l.y) * 0.8) break;
          cut = Math.min(cut, l.y);
        }
        verticalSlices[verticalSlices.length - 1].bottom = cut - 5;
      }
      verticalSlices.push({ y: two ? cut - 4 : yEnd + 1, bottom: pageH, colInfo: two || oneCol });
    }
  }

  // General language-agnostic gutter-shift splitter: if a single tall slice switches column layout midway
  // (e.g. asymmetric 30/70 upper band directly above symmetric 50/50 body without a wide figure between them),
  // split it at the vertical boundary so each regime keeps its exact gutter & column widths!
  if (!isTocPage && verticalSlices.length === 1 && verticalSlices[0].colInfo.colCount >= 2) {
    const sl = verticalSlices[0];
    const slLines = midBodyLines.filter((l) => l.y >= sl.y && l.bottom <= sl.bottom).sort((a, b) => a.y - b.y);
    if (slLines.length >= 16) {
      let bestSplit = null;
      const seenY = [];
      for (let i = 1; i < slLines.length; i++) {
        const gap = slLines[i].y - slLines[i - 1].bottom;
        if (gap >= 10) seenY.push((slLines[i - 1].bottom + slLines[i].y) * 0.5);
      }
      for (const yCut of seenY) {
        if (yCut < pageH * 0.22 || yCut > pageH * 0.78) continue;
        const topL = slLines.filter((l) => l.bottom <= yCut);
        const botL = slLines.filter((l) => l.y >= yCut);
        if (topL.length < 6 || botL.length < 6) continue;
        const topCi = detectPageColumns(topL, pageW);
        const botCi = detectPageColumns(botL, pageW);
        if (topCi.colCount >= 2 && botCi.colCount >= 2) {
          const gutterShift =
            topCi.colCount !== botCi.colCount ||
            topCi.gutters.some((g, gi) => Math.abs(g - (botCi.gutters[gi] ?? -1e9)) > pageW * 0.08);
          if (gutterShift) {
            const diffScore =
              topCi.colCount !== botCi.colCount
                ? 100
                : Math.max(...topCi.gutters.map((g, gi) => Math.abs(g - (botCi.gutters[gi] ?? g))));
            if (!bestSplit || diffScore > bestSplit.score) {
              bestSplit = { yCut, topCi, botCi, score: diffScore };
            }
          }
        }
      }
      if (bestSplit) {
        verticalSlices.length = 0;
        verticalSlices.push(
          { y: sl.y, bottom: bestSplit.yCut, colInfo: bestSplit.topCi },
          { y: bestSplit.yCut + 1, bottom: sl.bottom, colInfo: bestSplit.botCi }
        );
      }
    }
  }

  // The article's own first page: page 1, or page 2 when page 1 is a "Highlights" cover (it carries the ARTICLE INFO / ABSTRACT block)
  const isPageOne =
    pageNum === 1 || (pageNum === 2 && proseLines.some((l) => /^ARTICLEINFO$/.test(l.text.replace(/\s+/g, '').toUpperCase()) && l.y < pageH * 0.6));
  const maxPageCols = Math.max(pageColInfo.colCount, ...verticalSlices.map((s) => s.colInfo.colCount));
  const isMultiCol = maxPageCols >= 2;
  const isTwoCol = isMultiCol;

  const getSliceColInfoAtY = (cy) => {
    for (const sl of verticalSlices) {
      if (cy >= sl.y - 4 && cy <= sl.bottom + 4) return sl.colInfo;
    }
    return pageColInfo;
  };

  // Helper: determine if an element [x, right] spans across multiple columns (full-width barrier) or sits in a single column index
  const classifyBoxColumn = (x, right, width, colInfo) => {
    if (!colInfo || colInfo.colCount < 2) return { isFull: true, colIdx: -1 };
    const gutters = colInfo.gutters;
    const maxSingleColW = colInfo.maxSingleColW || pageW * Math.min(0.54, (1 / colInfo.colCount) * 1.32);
    const crossesGutter = gutters.some((gx) => x < gx - 16 && right > gx + 16);
    if (width > maxSingleColW || crossesGutter) return { isFull: true, colIdx: -1 };

    // Assign to the column whose interval contains the box's horizontal center
    const cx = (x + right) * 0.5;
    for (let c = 0; c < gutters.length; c++) {
      if (cx < gutters[c]) return { isFull: false, colIdx: c };
    }
    return { isFull: false, colIdx: gutters.length };
  };

  // Compute early body font size & Page 1 title baseline so large titles are ALWAYS full-width barriers and masthead never steals post-title text!
  const earlyBodySizes = proseLines.filter((ln) => ln.text.length > 25 && !ln.isBold).map((ln) => ln.fontSize).sort((a, b) => a - b);
  const earlyMedianFs = earlyBodySizes.length ? earlyBodySizes[Math.floor(earlyBodySizes.length / 2)] : Math.max(12, viewport.scale * 10);
  const page1TitleLines = isPageOne
    ? proseLines.filter((ln) => ln.y < pageH * 0.36 && ln.fontSize >= earlyMedianFs * 1.32 && !/^\|\s*[A-Z]{3,}/.test(ln.text))
    : [];
  const page1FirstTitleY = page1TitleLines.length ? Math.min(...page1TitleLines.map((l) => l.y)) : pageH;

  // A title set in capitals at the size of the text (many older journals) has no line that stands out by size: several words
  // on centred lines, with nothing of a journal's name in them (a journal banner stands higher up, and is dropped as before)
  const capsTitleLines = new Set();
  if (isPageOne && !page1TitleLines.length) {
    const rows = []; // printed rows (a row can be in several pieces)
    for (const ln of proseLines.filter((l) => l.y >= pageH * 0.08 && l.y <= pageH * 0.2).sort((a, b) => a.y - b.y)) {
      const row = rows[rows.length - 1];
      if (row && ln.y - row.y <= 3) row.lines.push(ln);
      else rows.push({ y: ln.y, lines: [ln] });
    }
    let bottom = -Infinity;
    for (const row of rows) {
      row.lines.sort((a, b) => a.x - b.x);
      const text = row.lines.map((l) => l.text).join(' ').trim();
      const centre = (row.lines[0].x + Math.max(...row.lines.map((l) => l.right))) / 2;
      if (!/\p{Lu}/u.test(text) || text !== text.toUpperCase() || Math.abs(centre - pageW / 2) > pageW * 0.08) continue;
      const follows = row.y - bottom < row.lines[0].fontSize * 1.2;
      const opens = (text.match(/\p{Lu}{2,}/gu) || []).length >= 4 && !/journal|proceedings|bulletin|annals|transactions|magazine|archives|issn|vol\.|volume|(?:19|20)\d\d/i.test(text);
      if (!opens && !follows) continue;
      for (const l of row.lines) capsTitleLines.add(l);
      bottom = Math.max(...row.lines.map((l) => l.bottom));
    }
  }

  // Helper: detect centered standalone front-matter lines (Title, Author, Affiliation) on Page 1 that have no side-by-side sibling
  const isCenteredFrontMatterLine = (ln) => {
    if (!isPageOne || ln.y > pageH * 0.36) return false;
    const cx = (ln.x + ln.right) * 0.5;
    if (Math.abs(cx - pageW * 0.5) > pageW * 0.1) return false;
    const hasSibling = proseLines.some(
      (o) => o !== ln && Math.abs(o.y - ln.y) <= Math.max(10, (ln.height || 12) * 0.85) && (o.right < ln.x - 10 || o.x > ln.right + 10)
    );
    return !hasSibling;
  };

  // Build strictly ordered alternating vertical bands:
  //   Even bands (0, 2, 4, ...): Full-width regions (titles, wide tables/figures, single-col copyright blocks)
  //   Odd bands  (1, 3, 5, ...): True N-column regions where non-first columns (colIdx >= 1) actually sit beside col 0
  // This guarantees short last lines of full-width paragraphs NEVER shrink into a single narrow column!
  const structuralBarriers = [];
  const multiColBands = [];
  if (isMultiCol) {
    for (const r of bodyFigureRegions) {
      const ci = getSliceColInfoAtY((r.y + r.bottom) * 0.5);
      if (classifyBoxColumn(r.x, r.x + r.w, r.w, ci).isFull) {
        structuralBarriers.push({ y: r.y, bottom: r.bottom });
      }
    }
    for (const t of nativeTableBlocks) {
      const ci = getSliceColInfoAtY((t.y + t.bottom) * 0.5);
      if (classifyBoxColumn(t.x, t.right, t.right - t.x, ci).isFull) {
        structuralBarriers.push({ y: t.y, bottom: t.bottom });
      }
    }
    for (const ln of proseLines) {
      if (ln.y < pageH * 0.045 || ln.y > pageH * 0.915) continue;
      const ci = getSliceColInfoAtY((ln.y + ln.bottom) * 0.5);
      const isPage1TitleLine = isPageOne && ln.y < pageH * 0.32 && ln.fontSize >= earlyMedianFs * 1.32;
      if (isPage1TitleLine || isCenteredFrontMatterLine(ln) || classifyBoxColumn(ln.x, ln.right, ln.width, ci).isFull) {
        structuralBarriers.push({ y: ln.y, bottom: ln.bottom });
      }
    }
    structuralBarriers.sort((a, b) => a.y - b.y);

    const mergedBarriers = [];
    for (const br of structuralBarriers) {
      const prev = mergedBarriers[mergedBarriers.length - 1];
      if (prev && br.y <= prev.bottom + 18) {
        prev.bottom = Math.max(prev.bottom, br.bottom);
      } else {
        mergedBarriers.push({ ...br });
      }
    }

    // Gather all boxes belonging to any non-first column (colIdx >= 1) so we know EXACTLY which vertical intervals are multi-column
    const secondaryColBoxes = [];
    for (const ln of proseLines) {
      if (ln.y < pageH * 0.045 || ln.y > pageH * 0.915) continue;
      const isPage1TitleLine = isPageOne && ln.y < pageH * 0.32 && ln.fontSize >= earlyMedianFs * 1.32;
      if (isPage1TitleLine || isCenteredFrontMatterLine(ln)) continue;
      const ci = getSliceColInfoAtY((ln.y + ln.bottom) * 0.5);
      const cls = classifyBoxColumn(ln.x, ln.right, ln.width, ci);
      if (!cls.isFull && cls.colIdx >= 1) {
        secondaryColBoxes.push({ y: ln.y, bottom: ln.bottom, colInfo: ci });
      }
    }
    for (const r of bodyFigureRegions) {
      const ci = getSliceColInfoAtY((r.y + r.bottom) * 0.5);
      const cls = classifyBoxColumn(r.x, r.x + r.w, r.w, ci);
      if (!cls.isFull && cls.colIdx >= 1) {
        secondaryColBoxes.push({ y: r.y, bottom: r.bottom, colInfo: ci });
      }
    }
    secondaryColBoxes.sort((a, b) => a.y - b.y);
    for (const sb of secondaryColBoxes) {
      const prev = multiColBands[multiColBands.length - 1];
      const crossesBarrier =
        prev &&
        mergedBarriers.some((br) => br.y > prev.bottom - 4 && br.bottom < sb.y + 4);
      const sameColGrid =
        prev &&
        prev.colInfo.colCount === sb.colInfo.colCount &&
        prev.colInfo.gutters.every((g, gi) => Math.abs(g - (sb.colInfo.gutters[gi] ?? -1e9)) <= 24);
      if (prev && sameColGrid && !crossesBarrier && sb.y - prev.bottom <= pageH * 0.18) {
        prev.bottom = Math.max(prev.bottom, sb.bottom);
      } else {
        multiColBands.push({ y: sb.y, bottom: sb.bottom, colInfo: sb.colInfo });
      }
    }
    // Pad each true multi-column band gently, strictly clamped so it never overlaps any full-width barrier
    for (const band of multiColBands) {
      // the ARTICLE INFO / ABSTRACT band is exactly its own slice: the body columns below it start a new band
      if (band.colInfo.maxSingleColW) {
        const sl = verticalSlices.find((v) => v.colInfo === band.colInfo);
        if (sl) {
          band.y = sl.y;
          band.bottom = sl.bottom;
        }
        continue;
      }
      let topLimit = 0;
      let botLimit = pageH;
      for (const br of mergedBarriers) {
        if (br.bottom <= band.y + 6) topLimit = Math.max(topLimit, br.bottom + 2);
        if (br.y >= band.bottom - 6) botLimit = Math.min(botLimit, br.y - 2);
      }
      const rawBottom = band.bottom;
      band.y = Math.max(topLimit, band.y - pageH * 0.032);
      // Extend the band only over column content that is vertically contiguous with it (gap <= ~3 lines); a lone narrow
      // heading far below (e.g. "1. Mở đầu" starting the full-width body) must NOT be swallowed into the left column.
      let contig = rawBottom;
      const cand = [
        ...proseLines.filter((l) => l.y >= band.y && l.y < rawBottom + pageH * 0.16),
        ...bodyFigureRegions.filter((r) => r.y >= band.y && r.y < rawBottom + pageH * 0.16).map((r) => ({ x: r.x, right: r.x + r.w, width: r.w, y: r.y, bottom: r.bottom }))
      ].sort((u, v) => u.y - v.y);
      const lastBottomByCol = new Map();
      for (const l of cand) {
        const cls = classifyBoxColumn(l.x, l.right, l.width, band.colInfo);
        if (cls.isFull) {
          if (l.y >= rawBottom) break;
          continue;
        }
        const lh = Math.min(60, Math.max(8, l.bottom - l.y));
        if (l.y < rawBottom) {
          lastBottomByCol.set(cls.colIdx, Math.max(lastBottomByCol.get(cls.colIdx) ?? 0, l.bottom));
          continue;
        }
        // below the raw band: it only belongs to a column if it directly continues THAT column's own content
        const prevBottom = lastBottomByCol.get(cls.colIdx) ?? -1e9;
        if (l.y - prevBottom <= lh * 3.2) {
          lastBottomByCol.set(cls.colIdx, Math.max(prevBottom, l.bottom));
          contig = Math.max(contig, l.bottom);
        } else {
          break;
        }
      }
      band.bottom = Math.min(botLimit, Math.max(rawBottom, contig) + pageH * 0.012);
    }
  }

  // Assign each element a deterministic (bandIndex, colZone, colIndex, colCount, colWidthsPct, colOrder)
  const assignBandAndCol = (x, right, y, bottom, width) => {
    if (!isMultiCol || multiColBands.length === 0) {
      return { bandIndex: 0, colZone: 'full', colIndex: -1, colCount: 1, colWidthsPct: [100], colOrder: 0 };
    }
    const cy = (y + bottom) * 0.5;

    for (let i = 0; i < multiColBands.length; i++) {
      const mb = multiColBands[i];
      if (cy < mb.y) {
        return { bandIndex: i * 2, colZone: 'full', colIndex: -1, colCount: 1, colWidthsPct: [100], colOrder: 0 };
      }
      if (cy <= mb.bottom) {
        const cls = classifyBoxColumn(x, right, width, mb.colInfo);
        if (cls.isFull) {
          const fullIdx = cy < (mb.y + mb.bottom) * 0.5 ? i * 2 : i * 2 + 2;
          return { bandIndex: fullIdx, colZone: 'full', colIndex: -1, colCount: 1, colWidthsPct: [100], colOrder: 0 };
        }
        const colZone =
          mb.colInfo.colCount === 2
            ? cls.colIdx === 0
              ? 'left'
              : 'right'
            : `col-${cls.colIdx}`;
        return {
          bandIndex: i * 2 + 1,
          colZone,
          colIndex: cls.colIdx,
          colCount: mb.colInfo.colCount,
          colWidthsPct: mb.colInfo.colWidthsPct,
          colOrder: cls.colIdx + 1,
          bandColInfo: mb.colInfo
        };
      }
    }
    return { bandIndex: multiColBands.length * 2, colZone: 'full', colIndex: -1, colCount: 1, colWidthsPct: [100], colOrder: 0 };
  };

  proseLines.sort((a, b) => a.y - b.y || a.x - b.x);
  // A row of short items spread over the columns right above their text ("Nhận bài | Phản biện | Duyệt đăng", dates, keywords) is ONE full-width row:
  // otherwise its left item is read with the left column, its right item with the right column and the middle one before both
  const forcedFull = new Set();
  if (isMultiCol && multiColBands.length) {
    for (let i = 0; i < multiColBands.length; i++) {
      const mb = multiColBands[i];
      const inBand = proseLines.filter((l) => (l.y + l.bottom) * 0.5 >= mb.y && (l.y + l.bottom) * 0.5 <= mb.bottom);
      const minColW = Math.min(...(mb.colInfo.colWidthsPct || [40]).map((w) => (w / 100) * pageW));
      const firstLong = inBand.filter((l) => l.width >= minColW * 0.6).reduce((m, l) => Math.min(m, l.y), Infinity);
      const rows = [];
      for (const l of inBand) {
        if (l.y >= firstLong - 1) continue;
        const row = rows.find((r) => Math.abs(r.y - l.y) <= Math.max(3, (l.bottom - l.y) * 0.5));
        if (row) row.lines.push(l);
        else rows.push({ y: l.y, lines: [l] });
      }
      for (const r of rows) {
        const cols = new Set(r.lines.map((l) => classifyBoxColumn(l.x, l.right, l.width, mb.colInfo)).map((c) => (c.isFull ? 'F' : c.colIdx)));
        const short = r.lines.every((l) => l.width < minColW * 0.75);
        if (r.lines.length >= 3 && cols.size >= 2 && short) r.lines.forEach((l) => forcedFull.add(l));
      }
    }
  }
  for (const ln of proseLines) {
    const bc = forcedFull.has(ln)
      ? { bandIndex: multiColBands.findIndex((mb) => (ln.y + ln.bottom) * 0.5 <= mb.bottom) * 2, colZone: 'full', colIndex: -1, colCount: 1, colWidthsPct: [100], colOrder: 0 }
      : assignBandAndCol(ln.x, ln.right, ln.y, ln.bottom, ln.width);
    ln.bandIndex = bc.bandIndex;
    ln.colZone = bc.colZone;
    ln.colIndex = bc.colIndex;
    ln.colCount = bc.colCount;
    ln.colWidthsPct = bc.colWidthsPct;
    ln.bandColInfo = bc.bandColInfo || null;
    ln.zone = bc.bandIndex * 16 + bc.colOrder;
  }
  proseLines.sort((a, b) => a.zone - b.zone || a.y - b.y || a.x - b.x);

  // Authors set side by side under the title come out of the text layer row by row: read them column by column
  const authorGrid = isPageOne ? findAuthorGrid(proseLines, pageW, pageH) : null;
  if (authorGrid) {
    const members = [...authorGrid.members].sort((a, b) => a.col - b.col || a.line.y - b.line.y);
    const inGrid = new Set(members.map((m) => m.line));
    const at = proseLines.findIndex((l) => inGrid.has(l));
    const top = Math.min(...members.map((m) => m.line.y));
    members.forEach(({ line, col }, i) => {
      line.gridCol = col;
      line.gridHead = i === 0 || members[i - 1].col !== col;
      line.gridCentred = authorGrid.centred;
      line.sortY = top + i * 1e-4; // order of the blocks on the page: down one column, then the next
    });
    const others = proseLines.filter((l) => !inGrid.has(l));
    others.splice(at, 0, ...members.map((m) => m.line));
    proseLines.splice(0, proseLines.length, ...others);
  }

  // Compute page body right margin (85th percentile of prose lines) to accurately detect paragraph breaks!
  const bodyRightList = proseLines
    .filter((ln) => ln.y > pageH * 0.1 && ln.y < pageH * 0.9 && ln.text.length > 25)
    .map((ln) => ln.right)
    .sort((a, b) => a - b);
  const pageBodyRight = bodyRightList.length
    ? bodyRightList[Math.min(bodyRightList.length - 1, Math.floor(bodyRightList.length * 0.85))]
    : pageW * 0.88;

  // Step 4: Cluster prose lines cleanly (preserving indented paragraphs, short-ending paragraph breaks, bullets, affiliations & references!)
  let runningHeader = null;
  let runningFooterPage = null;
  let runningFooterText = '';
  let headerBottomPx = 0;
  let footerTopPx = Infinity;
  const noteHdr = (ln) => { headerBottomPx = Math.max(headerBottomPx, ln.y + (ln.fontSize || 10) * 2.2); };
  const footerSet = new Set();
  const noteFtr = (ln) => { footerSet.add(ln); footerTopPx = Math.min(footerTopPx, ln.y - (ln.fontSize || 10) * 0.5); };
  const copyrightLines = [];
  const journalMastheadLines = [];
  const grouped = [];
  let pageHang; // how far the lines under an entry hang on this page, once one was seen
  let inReferences = Boolean(initialInRefs);

  // "long enough to be a line of running text": by characters for alphabetic scripts, or by width in em (a CJK / Thai line of 24 characters is a full line)
  const longLine = (l, chars) => Boolean(l.text) && (l.text.trim().length >= chars || (l.right - l.x) / (l.fontSize || 10) >= chars * 0.42);
  // a line of personal names (authors printed above the title, as in many Russian / Eastern European / Vietnamese journals) is content, not a journal banner
  const looksLikeAuthorLine = (t) => {
    const raw = String(t || '');
    if (/\b(?:article|paper|research|review|journal|report|communication|letter|original|studies|science|university|institute|open access|contents|available|volume|issue)\b/i.test(raw)) return false;
    const str = raw.replace(/[\d*\u2020\u2021\u00a7\u00b9\u00b2\u00b3\u2070-\u2079]+/g, ' ').replace(/\.(?=\p{L})/gu, '. ').trim();
    const words = str.split(/[\s,;&]+/).filter((w) => w && !/^(?:and|v\u00e0|\u0438|y|e|et|und)$/i.test(w));
    if (words.length < 2 || words.length > 30) return false;
    const nameTok = /^(?:\p{Lu}\.?){1,3}$|^\p{Lu}[\p{Ll}\u2019'\-]+\.?$/u;
    if (words.filter((w) => nameTok.test(w)).length / words.length < 0.85) return false;
    return /[,;&]|\b(?:and|v\u00e0|\u0438)\b/i.test(str) || words.some((w) => /^\p{Lu}\.$/u.test(w)) || (words.length >= 3 && words.length <= 5);
  };
  // a run of lines in the same type size under the header zone (the text of a page whose median size comes from small print such as references)
  const sameSizeRunBelow = (ln) =>
    proseLines.filter(
      (o) =>
        o !== ln &&
        o.y > ln.y + ln.fontSize &&
        o.y < pageH * 0.45 &&
        longLine(o, 26) &&
        Math.abs(o.fontSize - ln.fontSize) <= ln.fontSize * 0.04 &&
        Math.min(o.right, ln.right) - Math.max(o.x, ln.x) > Math.min(o.right - o.x, ln.right - ln.x) * 0.6
    ).length >= 2;
  // the last line of a body / reference column that runs down into the bottom margin: the type of the text with a body line right above it at the normal pitch
  const continuesBodyAbove = (ln) =>
    ln.fontSize >= earlyMedianFs * 0.95 &&
    proseLines.some(
      (o) =>
        o !== ln &&
        longLine(o, 35) &&
        o.y < ln.y &&
        ln.y - o.y < ln.fontSize * 1.9 &&
        Math.abs(o.fontSize - ln.fontSize) <= ln.fontSize * 0.12 &&
        Math.min(o.right, ln.right) - Math.max(o.x, ln.x) > Math.min(o.right - o.x, ln.right - ln.x) * 0.6
    );
  const startsBodyColumn = (ln) => {
    if (!longLine(ln, 35)) return false;
    if (!ocrLayer && Math.abs(ln.fontSize - earlyMedianFs) > earlyMedianFs * 0.12 && !sameSizeRunBelow(ln)) return false;
    const next = proseLines.find(
      (o) => o !== ln && o.y > ln.y + 1 && o.y - ln.y < (ocrLayer ? earlyMedianFs * 2.2 : ln.fontSize * 1.9) && Math.min(o.right, ln.right) - Math.max(o.x, ln.x) > Math.min(o.right - o.x, ln.right - ln.x) * 0.6
    );
    if (!next || (!ocrLayer && Math.abs(next.fontSize - ln.fontSize) > ln.fontSize * 0.15) || !longLine(next, 20)) return false;
    // a header row has nothing but a gap above it; body text continues a column: there must be no other line directly above at the same pitch
    return true;
  };

  for (const ln of proseLines) {
    if (!ln.text) continue;

    // Running page header on Pages 2+ (y < 6.8%) — NEVER swallow large bold section headings on tight-margin multi-col pages!
    if (
      pageNum > 1 &&
      ln.y < pageH * 0.068 &&
      // a running header is small type; a title in large type at the top of the page where the article starts is not furniture
      ln.fontSize < earlyMedianFs * 1.25 &&
      // a table / figure caption sitting right under the running header is content, not furniture
      !/^(?:Table|Tab\.|Figure|Fig\.|Bảng|Hình|表|図)\s*\d/i.test(ln.text.trim()) &&
      !(ln.isBold && ln.fontSize >= earlyMedianFs * 0.95 && /^\d+(?:\.\d+)*\.?\s+[A-ZÀ-Ỹ]/.test(ln.text)) &&
      // the first line of a column that starts right under a thin running header is body text: it is followed by the next line of the same column at the normal line pitch
      !startsBodyColumn(ln)
    ) {
      runningHeader = runningHeader ? `${runningHeader}  ${ln.text}` : ln.text;
      noteHdr(ln);
      continue;
    }

    // Running page number footer (e.g. "Page | 46" or standalone bottom page number "7", "29", "39")
    if (ln.y > pageH * 0.915 && /^(?:Page\s*\|\s*)?\d{1,4}$/i.test(ln.text.trim())) {
      runningFooterPage = ln.text.trim();
      noteFtr(ln);
      continue;
    }

    // Running footer text on every page (e.g. "Journal homepage: www.xxx.vn", ISSN, © line) — page furniture, not body/reference text
    if (
      ln.y > pageH * 0.925 &&
      ln.text.trim().length < 100 &&
      // "vol. 215", "DOI:" and URLs are normal inside reference entries: only a line that has nothing to do with the column above is footer text
      !(!/homepage|ISSN|\u00a9|copyright|all rights reserved/i.test(ln.text) && continuesBodyAbove(ln)) &&
      /homepage|www\.|https?:\/\/|©|ISSN|e-?ISSN|DOI:|Vol(?:ume)?\.?\s*\d/i.test(ln.text)
    ) {
      runningFooterText = runningFooterText ? `${runningFooterText}  ${ln.text.trim()}` : ln.text.trim();
      noteFtr(ln);
      continue;
    }

    // Any other short line in the bottom margin of pages 2+ (journal name, DOI, author-year, page no. in CJK...) is page furniture too
    // ...unless it is simply the last line of a body column that runs down into the margin (same type size as the text, with a body line right above it at the normal pitch)
    if (
      pageNum > 1 &&
      ln.y > pageH * 0.93 &&
      ln.text.trim().length < 120 &&
      !(
        (ocrLayer || ln.fontSize >= earlyMedianFs * 0.95) &&
        proseLines.some(
          (o) =>
            o !== ln &&
            longLine(o, 35) &&
            o.y < ln.y &&
            // (the sizes in an OCR layer are guesses: the next line down is the sentence going on, whatever size it claims)
            ln.y - o.y < (ocrLayer ? earlyMedianFs * 2.2 : ln.fontSize * 1.9) &&
            (ocrLayer || Math.abs(o.fontSize - ln.fontSize) <= ln.fontSize * 0.12) &&
            Math.min(o.right, ln.right) - Math.max(o.x, ln.x) > Math.min(o.right - o.x, ln.right - ln.x) * 0.6
        )
      )
    ) {
      runningFooterText = runningFooterText ? `${runningFooterText}  ${ln.text.trim()}` : ln.text.trim();
      noteFtr(ln);
      continue;
    }

    // Page 1 journal masthead (strictly ABOVE Page 1's main title, y < 12.5%) — never steals authors or headings below title!
    if (
      !capsTitleLines.has(ln) &&
      pageNum === 1 &&
      ln.y < pageH * 0.125 &&
      ln.y < page1FirstTitleY - 6 &&
      ln.fontSize < 22 &&
      // no line of the page stands out as a title (a title below 1.32x the text size, as in many journals): a bold or larger line up there is that title, not a journal banner
      !(page1TitleLines.length === 0 && (ln.isBold || ln.fontSize >= earlyMedianFs * 1.05) && ln.text.trim().length >= 12) &&
      // authors printed above the title, or the first lines of body text above the article (the tail of the previous article on the same page)
      !looksLikeAuthorLine(ln.text) &&
      !((startsBodyColumn(ln) || continuesBodyAbove(ln)) && !/issn|doi[:\s]|https?:|www\.|copyright|\u00a9|journal|vol\.|volume|received|accepted/i.test(ln.text))
    ) {
      journalMastheadLines.push(ln);
      continue;
    }

    // Page 1 Copyright / Publisher notice at very bottom (y > 88.5%) — NEVER hijack the last line of an affiliation block!
    const isRealCopyrightOrPublisher =
      /(?:copyright|©|all rights reserved|creative commons|open access|cc-?by|licen[cs]e|published by|springer|elsevier|wiley|taylor\s*&\s*francis|ieee|acm\b|vol\.?\s*:\s*\(\d+\))/i.test(ln.text);
    if (
      pageNum === 1 &&
      ln.y > pageH * 0.885 &&
      ln.fontSize < 16 &&
      (isRealCopyrightOrPublisher || (copyrightLines.length > 0 && ln.zone === copyrightLines[0].zone && ln.x >= copyrightLines[0].x - 10 && ln.y >= copyrightLines[copyrightLines.length - 1].y - 4))
    ) {
      // Strip Springer's technical "Vol.:(0123456789)" placeholder stamp if it stands alone
      if (!/^Vol\.?\s*:\s*\(0123456789\)$/i.test(ln.text.trim())) {
        copyrightLines.push(ln);
      }
      continue;
    }

    // Exit References mode when entering Endnotes / Appendix / Back-cover pages
    if (
      inReferences &&
      (ENDNOTES_HEADING_RE.test(ln.text) ||
        (ln.y < pageH * 0.28 && ln.fontSize >= 22 && !REF_HEADING_RE.test(ln.text)) ||
        (pageNum === totalPages && totalPages > 6 && ln.y > pageH * 0.20 && !REF_START_RE.test(ln.text) && ln.width > pageW * 0.54 &&
          // a wide line right under a reference entry is that entry's continuation, not back-cover text
          !(grouped.length && grouped[grouped.length - 1].isRefEntry && ln.y - grouped[grouped.length - 1].bottom < grouped[grouped.length - 1].fontSize * 1.8)))
    ) {
      inReferences = false;
    }

    // ...and when the next article starts under the list (journals that print one article after another): a wide line in
    // the body of the page, set far larger than the entries and than the usual type of the page, is its title. (A running
    // head can be the only thing above an entry, so the entries alone are not a safe measure.)
    if (inReferences && ln.y > pageH * 0.07 && ln.y < pageH * 0.9 && ln.width > pageW * 0.4 && ln.text.trim().length >= 20 && !REF_HEADING_RE.test(ln.text) && !/https?:|www\.|\bdoi\b|issn|\bvol(?:ume)?\.?\s*\d/i.test(ln.text) && !/^\s*(?:\[\d{1,3}\]|\d{1,3}\.)\s|\((?:19|20)\d{2}[a-z]?\)|(?:19|20)\d{2}\s*[;:]/.test(ln.text)) {
      const entry = [...grouped].reverse().find((g) => g.isRefEntry);
      if (ln.fontSize >= Math.max(entry?.fontSize || 0, earlyMedianFs) * 1.3) inReferences = false;
    }

    // Only enter References mode on real end-of-paper References headings (NEVER on Table of Contents!)
    const canStartRefs = !isTocPage && (totalPages <= 5 || pageNum >= Math.floor(totalPages * 0.55));
    if (canStartRefs && REF_HEADING_RE.test(ln.text) && !/\.{3,}|\d{1,3}$/.test(ln.text)) {
      inReferences = true;
      grouped.push({ ...ln, firstLineX: ln.x, bodyLeftX: ln.x, lastLineRight: ln.right, isRefHeading: true, isRefEntry: false, lineCount: 1 });
      continue;
    }

    // On TOC pages, attach same-row right-aligned page numbers STRICTLY left-to-right and keep each TOC entry separate!
    if (isTocPage) {
      const sameRowPrev = grouped.length > 0 ? grouped[grouped.length - 1] : null;
      if (sameRowPrev && Math.abs(ln.y - sameRowPrev.y) <= Math.max(7, sameRowPrev.fontSize * 0.6)) {
        const leftText = ln.x < sameRowPrev.x ? ln.text : sameRowPrev.text;
        const rightText = ln.x < sameRowPrev.x ? sameRowPrev.text : ln.text;
        sameRowPrev.text = `${leftText.replace(/\.{3,}\s*$/, '')}  ${rightText.replace(/^\s*\.{3,}/, '')}`.replace(/\s{2,}/g, '  ').trim();
        sameRowPrev.x = Math.min(sameRowPrev.x, ln.x);
        sameRowPrev.right = Math.max(sameRowPrev.right, ln.right);
        sameRowPrev.width = sameRowPrev.right - sameRowPrev.x;
        sameRowPrev.isBold = sameRowPrev.isBold || ln.isBold;
      } else {
        grouped.push({
          ...ln,
          text: ln.text.replace(/\s*\.{4,}\s*/g, '  ').trim(),
          firstLineX: ln.x,
          bodyLeftX: ln.x,
          lastLineRight: ln.right,
          firstLineIndentPx: 0,
          isRefEntry: false,
          hadHangingCont: false,
          lineCount: 1
        });
      }
      continue;
    }

    let candidate = null;
    const prev = grouped[grouped.length - 1];

    if (inReferences) {
      if (prev && !prev.isRefHeading) {
        const verticalGap = ln.y - prev.bottom;
        const startsNumberedTag = /^(?:\[\d{1,3}\]\.?|\d{1,3}\.)\s+/.test(ln.text);
        const isStandaloneRefTag = REF_TAG_ONLY_RE.test(ln.text.trim());
        const prevIsStandaloneRefTag = REF_TAG_ONLY_RE.test(prev.text.trim());
        const prevEndsCommaOrAnd = /(?:,|and|&)\s*$/i.test(prev.text);
        const isHangingCont =
          !startsNumberedTag &&
          !isStandaloneRefTag &&
          (ln.x > prev.firstLineX + Math.max(8, prev.fontSize * 0.65) ||
            (prev.refTextStartX && Math.abs(ln.x - prev.refTextStartX) <= 14));
        const startsNewRef =
          startsNumberedTag ||
          isStandaloneRefTag ||
          (REF_START_RE.test(ln.text) && !isHangingCont && !prevEndsCommaOrAnd) ||
          (prev.hadHangingCont && Math.abs(ln.x - prev.firstLineX) <= 10 && !prevEndsCommaOrAnd) ||
          (verticalGap > prev.fontSize * 0.58 && !prevEndsCommaOrAnd && /[.?!\d\/)]$/.test(prev.text)) ||
          ln.zone !== prev.zone;

        // If `prev` is a standalone ref tag ("26.") on the same baseline as `ln` ("S. Singh..."), attach `ln` to `prev`
        if (prevIsStandaloneRefTag && Math.abs(ln.y - prev.y) <= Math.max(7, prev.fontSize * 0.7) && ln.zone === prev.zone) {
          prev.refTextStartX = ln.x;
          candidate = prev;
        } else if (!startsNewRef && verticalGap >= -prev.fontSize * 0.35 && verticalGap <= prev.fontSize * 1.15) {
          if (isHangingCont) prev.hadHangingCont = true;
          candidate = prev;
        }
      }
    } else if (prev && (ln.gridCol !== undefined || prev.gridCol !== undefined)) {
      // inside an author grid a line only joins the one above it in its own column, and only when that one plainly runs on
      if (ln.gridCol === prev.gridCol && ln.y - prev.bottom <= prev.fontSize && runsOnInGrid(prev.text, ln.text)) candidate = prev;
    } else if (prev) {
      const isPage1SmallNote = isPageOne && ln.fontSize <= earlyMedianFs * 0.94;
      const prevIsPage1SmallNote = isPageOne && prev.fontSize <= earlyMedianFs * 0.94;
      const isNumberedAffilStart =
        isPage1SmallNote &&
        /^(?:[1-9]\d?|[¹²³⁴⁵⁶⁷⁸⁹])\s+[A-ZÀ-Ỹ]/.test(ln.text) &&
        !/^(?:19|20)\d{2}\b/.test(ln.text);
      const isCorrOrEmailLine =
        isPage1SmallNote &&
        (/^[*✉†‡]\s*[A-ZÀ-Ỹ]/.test(ln.text) || /^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(ln.text.trim()));
      const prevWasCorrOrEmail =
        prevIsPage1SmallNote &&
        (/^[*✉†‡]\s*[A-ZÀ-Ỹ]/.test(prev.text) || /@[\w-]+\.[\w.-]+/.test(prev.text));

      const isMetaBoundary =
        /^(Corresponding Author|ACCEPTED:|PUBLISHED:|DOI:|Funding:|Conflicts of Interest:|Publisher’s Note:|Publisher's Note:|\|\s*[A-Z]{3,}|收稿日期[:：]|摘\s*要|关\s*键\s*词|——)/i.test(ln.text) ||
        /^(Corresponding Author|ACCEPTED:|Funding:|Conflicts of Interest:|\|\s*[A-Z]{3,}|收稿日期[:：]|摘\s*要|关\s*键\s*词|——)/i.test(prev.text) ||
        isNumberedAffilStart ||
        isCorrOrEmailLine ||
        (prevWasCorrOrEmail && (isNumberedAffilStart || /^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(ln.text.trim()))) ||
        (isPageOne && ln.y < pageH * 0.42 && /(大学|学院|研究所|实验室|University|Faculty|Department|Institute)/i.test(ln.text) && !/(大学|学院|研究所|实验室|University|Faculty|Department|Institute)/i.test(prev.text)) ||
        (ln.isItalic && /^\d+\s*[A-Z]/.test(ln.text)) ||
        // affiliation lines that start with a letter marker (ᵃ / a, ᵇ / b ...) each open their own affiliation
        (isPageOne && ln.y < pageH * 0.46 && /^[a-d\u1D43\u1D47\u1D9C\u1D48](?=[A-Z])/.test(ln.text)) ||
        // the keyword / article-history list of the ARTICLE INFO sidebar: one entry per line
        (ln.bandColInfo?.maxSingleColW && !ln.bandColInfo.isMarginSidebar && ln.colIndex === 0 && prev.bandColInfo?.maxSingleColW && prev.colIndex === 0 && ln.text.length < 48 && !/[.:]$/.test(prev.text) === true && /^[A-ZÀ-Ỹ]/.test(ln.text)) ||
        (ln.bandColInfo?.maxSingleColW && ln.colIndex === 0 && /^(Keywords?|Article history|Received|Accepted|Available online|Revised)\b/i.test(ln.text)) ||
        (prev.isItalic && /^\d+\s*[A-Z]/.test(prev.text) && ln.isItalic && /^\d+\s*[A-Z]/.test(ln.text));

      const isNumberedHeadingLine = (lineObj) =>
        (lineObj.isBold && /^(\d+(\.\d+)*\.?\s+[A-ZÀ-Ỹ]|Appendix)/i.test(lineObj.text)) ||
        ((lineObj.isBold || lineObj.isItalic) && /^\d+\.\d+(?:\.\d+)*\.?\s+[A-ZÀ-Ỹ]/.test(lineObj.text) && lineObj.text.length < 130);

      const isNewHeadingOrCaption =
        FIG_CAPTION_RE.test(ln.text) ||
        TABLE_CAPTION_RE.test(ln.text) ||
        FIG_CAPTION_RE.test(prev.text) ||
        TABLE_CAPTION_RE.test(prev.text) ||
        isNumberedHeadingLine(ln) ||
        isNumberedHeadingLine(prev);

      // Keep same-baseline horizontal info triplets separated (ACCEPTED / PUBLISHED / DOI)
      const sameBaselineSideBySide = Math.abs(ln.y - prev.y) < prev.fontSize * 0.5 && ln.x > prev.right + 12;

      // "b) …" opens its own item after a line that stops short, or in the marker column of a list (or after its ":").
      // An enumeration inside running text (a "3) …" after a full justified line) stays with its paragraph.
      const listColRight = prev.colIndex >= 0 && prev.bandColInfo?.gutters?.length && prev.colIndex < prev.bandColInfo.gutters.length
        ? prev.bandColInfo.gutters[prev.colIndex] - 6
        : pageBodyRight;
      const startsListItem =
        ln.listMark &&
        !ln.isBulletStart &&
        ((prev.lastLineRight || prev.right) < listColRight - prev.fontSize * 3 ||
          (prev.listX !== undefined
            ? ln.x <= prev.listX + prev.fontSize * 0.6 && !RUNS_ON_RE.test(prev.text)
            : /[:;]["”’')\]]*$/.test(prev.text) || (FIRST_MARK_RE.test(ln.text) && /[.!?…]["”’')\]]*$/.test(prev.text))));
      const startsNewBullet = ln.isBulletStart || NUMBERED_STEP_RE.test(ln.text) || startsListItem;
      const prevIsNumberedStep = NUMBERED_STEP_RE.test(prev.text);
      const prevBodyLeft = prev.bodyLeftX ?? prev.x;
      const isTrulyCenteredShortLine =
        ln.right < pageBodyRight - 36 && Math.abs((ln.x + ln.right) / 2 - pageW / 2) <= 28;

      const isHangingHeadingCont =
        ((prev.isBold && ln.isBold) ||
          (prev.isItalic && ln.isItalic) ||
          (prev.isBold && !ln.isBold && /^(?:\p{Ll}|[0-9)])/u.test(ln.text) && !/[.?!:;]$/.test(prev.text))) &&
        prev.lineCount <= 3 &&
        prev.text.length < 140 &&
        /^\d+(?:\.\d+)*\.?\s+/.test(prev.text) &&
        !/^\d+(?:\.\d+)*\.?\s+/.test(ln.text) &&
        // an indented heading wraps back to the column's left edge ("2.1.1. Từ tự động hóa cơ bản đến hệ" / "thống thông minh")
        ln.x >= Math.min(prev.firstLineX, prevBodyLeft) - Math.max(4, prev.fontSize * 3.2) &&
        ln.x - prev.firstLineX <= prev.fontSize * 4.8;

      // an item of the list, also one numbered "4. …" that goes on in lower case: its hanging lines belong to it
      const prevIsListItem = prev.listX !== undefined && (prev.listMark || /^\d{1,2}\.\s/.test(prev.text));
      const isHangingStepCont =
        (prevIsNumberedStep || prev.isBulletStart || prevIsListItem) &&
        !startsNewBullet &&
        ln.x > prev.firstLineX &&
        ln.x - prev.firstLineX <= prev.fontSize * 4.2;

      // Hanging continuation of a numbered Page 1 affiliation ("1 Department of..." + indented line 2 "for Research...")
      const isHangingAffilCont =
        isPageOne &&
        prev.fontSize <= earlyMedianFs * 0.98 &&
        /^(?:[1-9]\d?|[¹²³⁴⁵⁶⁷⁸⁹])\s+[A-ZÀ-Ỹ]/.test(prev.text) &&
        !isNumberedAffilStart &&
        !isCorrOrEmailLine &&
        ln.x > prev.firstLineX &&
        ln.x - prev.firstLineX <= Math.max(36, prev.fontSize * 3.6);

      // A long URL wrapped at "-" or "/" leaves its tail alone on the next line ("…kT-" + "TDgoo/edit"): it belongs to the same block
      const isUrlWrapCont =
        /https?:\/\/\S*$/.test(prev.text) &&
        /^\S+$/.test(ln.text) &&
        ln.text.length <= 60 &&
        ln.y - prev.bottom <= prev.fontSize * 1.3 &&
        ln.x >= prev.firstLineX - 4;
      const indentedTooFar =
        !prev.isBulletStart &&
        !prevIsNumberedStep &&
        !(prevIsListItem && isHangingStepCont) &&
        !isHangingHeadingCont &&
        !isHangingAffilCont &&
        !isUrlWrapCont &&
        !isHangingStepCont &&
        !ln.isBulletStart &&
        !isTrulyCenteredShortLine &&
        ln.x > prevBodyLeft + Math.max(15, prev.fontSize * 0.95);

      // Column-aware right margin for ANY column index (1, 2, 3, 4, 5, 6+ columns!)
      let colLeftEdge = pageW * 0.08;
      let colRightEdge = pageBodyRight;
      if (prev.colIndex >= 0 && prev.bandColInfo?.gutters?.length) {
        const g = prev.bandColInfo.gutters;
        colLeftEdge = prev.colIndex === 0 ? pageW * 0.06 : g[prev.colIndex - 1] + 4;
        colRightEdge = prev.colIndex < g.length ? g[prev.colIndex] - 6 : pageBodyRight;
      }
      const colSpanW = Math.max(80, colRightEdge - colLeftEdge);

      // A line that had no room left for the next word and does not end a sentence is not the end of anything: the line
      // under it goes on with it, although it hangs further in (references, list items) or the first line opens a caption.
      const lastRight = prev.lastLineRight || prev.right;
      const firstWordW = (Math.min(12, (ln.text.match(/^\S+/) || [''])[0].length) + 1) * (ln.width / Math.max(1, ln.totalChars));
      const prevWrapped =
        lastRight + firstWordW >= colRightEdge - prev.fontSize * 0.5 &&
        lastRight - prevBodyLeft >= colSpanW * 0.6 &&
        !/[.?!\u2026\u3002\uFF01\uFF1F]["'\u201D\u2019)\]]*$/.test(prev.text);
      const nearIndent = ln.x - prev.firstLineX <= prev.fontSize * 5;
      // (not after a number: an entry of a table of contents ends with its page; under a paragraph of several lines only a
      // comma or a broken word shows that an indented line does not open the next one)
      let hangsUnder = ln.x > prevBodyLeft + Math.max(8, prev.fontSize * 0.65) && nearIndent &&
        (prev.lineCount === 1 ? /[\p{L},\-\u2013\u2014]$/u : /[,\-\u2013\u2014]$/).test(prev.text) &&
        // under "3.2 ..." a short indented line ends the heading, a full one opens the text below it
        !(prev.lineCount === 1 && /^\d+(?:\.\d+)+/.test(prev.text) && ln.right >= lastRight - prev.fontSize * 1.5);
      // text set flush right starts further in too: there the lines that end where this one ends start all over the place
      if (hangsUnder) {
        const lefts = new Set();
        for (const o of proseLines) if (Math.abs(o.right - ln.right) <= 2 && Math.abs(o.y - ln.y) < prev.fontSize * 12) lefts.add(Math.round(o.x / 4));
        if (lefts.size >= 4) hangsUnder = false;
      }
      // ("b Department of ..." is the next affiliation, not the rest of the line above)
      const goesOnInLowerCase = /^\p{Ll}/u.test(ln.text) && !/^\p{Ll}\s+\p{Lu}/u.test(ln.text) && ln.x >= prevBodyLeft - 3 && nearIndent;
      // once this page has shown how far its list hangs, a full first line may also end in a full stop ("... Behavior." / "Journal ...")
      const hangsAsBefore =
        pageHang !== undefined && prev.lineCount === 1 && Math.abs(ln.x - prev.firstLineX - pageHang) <= 3 &&
        lastRight + firstWordW >= colRightEdge - prev.fontSize * 0.5;
      const runsOnBelow =
        !prev.isBold && !ln.isBold &&
        ((prevWrapped && (hangsUnder || goesOnInLowerCase)) || hangsAsBefore || (prev.hangX !== undefined && Math.abs(ln.x - prev.hangX) <= 3));
      // and back out at the margin is the next entry of that list
      const hangSlack = Math.max(8, prev.fontSize * 0.65);
      const backAtMargin = prev.hangX !== undefined && ln.x < prev.hangX - hangSlack && Math.abs(ln.x - prev.firstLineX) <= hangSlack;
      const captionRunsOn =
        prevWrapped &&
        (FIG_CAPTION_RE.test(prev.text) || TABLE_CAPTION_RE.test(prev.text)) &&
        !FIG_CAPTION_RE.test(ln.text) && !TABLE_CAPTION_RE.test(ln.text) &&
        !isNumberedHeadingLine(ln) && !isNumberedHeadingLine(prev);
      const startsNewIndentedParagraph = indentedTooFar && !runsOnBelow;
      const shortLineSlack = Math.min(Math.max(38, prev.fontSize * 2.8), colSpanW * 0.28);
      const prevEndedParagraphShort =
        !prev.isBold &&
        (prev.lastLineRight || prev.right) < colRightEdge - shortLineSlack &&
        /[.?!]["”’)\]]*$/.test(prev.text) &&
        /^[A-ZÀ-Ỹ0-9"“(\[]/.test(ln.text);

      // Inside a list ("a) …" and the lines under it) a line that stops short although the next word would have fitted is a
      // deliberate break: title, description, example and the paragraph after the list each keep their own lines
      const nextWordW = ((ln.text.match(/^\S+/) || [''])[0].length + 1) * (ln.width / Math.max(1, ln.totalChars));
      let listBreak =
        prev.listX !== undefined &&
        (prev.listMark || prev.lineCount <= 2) &&
        !RUNS_ON_RE.test(prev.text) &&
        /^[\p{Lu}\p{Lt}0-9"“(\[]/u.test(ln.text) &&
        (prev.lastLineRight || prev.right) + nextWordW < colRightEdge - prev.fontSize * 0.5;
      // In a table cell, a figure or a sidebar the text wraps far short of the column's edge: what counts there is how wide the
      // lines at this indent really get. A line that falls back left of the list starts a new paragraph either way.
      if (listBreak && ln.x >= prev.listX - prev.fontSize * 0.6) {
        let wrapRight = 0;
        for (const o of proseLines) {
          if (o.right > wrapRight && o.x >= prev.listX - prev.fontSize * 0.6 && o.x <= prev.listX + prev.fontSize * 4.5 && Math.abs(o.y - ln.y) < prev.fontSize * 30 && Math.abs(o.fontSize - prev.fontSize) <= prev.fontSize * 0.15) wrapRight = o.right;
        }
        listBreak = (prev.lastLineRight || prev.right) + nextWordW < wrapRight - prev.fontSize * 0.5;
      }

      const verticalGap = ln.y - prev.bottom;
      const prevIsCentredLine =
        prev.lineCount === 1 &&
        prev.right < pageBodyRight - 36 &&
        Math.abs((prev.x + prev.right) / 2 - pageW / 2) <= 28;
      const centredLinesApart = isTrulyCenteredShortLine && prevIsCentredLine && verticalGap > prev.fontSize * 0.33;
      const hasHorizRule =
        !ocrLayer && verticalGap > 1 &&
        hasHorizontalBorderBetween(pagePixels, pageW, pageH, Math.min(prev.x, ln.x), Math.max(prev.right, ln.right), prev.bottom, ln.y);

      const similarFont = Math.abs(prev.fontSize - ln.fontSize) <= Math.max(2.0, prev.fontSize * 0.16);
      const prevAnchorX = prev.bulletTextStartX || prevBodyLeft;
      const sameLeftOrIndent =
        isHangingHeadingCont ||
        isHangingStepCont ||
        isHangingAffilCont ||
        Math.abs(ln.x - prevAnchorX) <= Math.max(24, prev.fontSize * 1.6) ||
        (prev.lineCount === 1 && !prev.isBulletStart && prev.x > ln.x && prev.x - ln.x <= prev.fontSize * 5.5) ||
        (isTrulyCenteredShortLine && Math.abs((ln.x + ln.right) / 2 - (prev.x + prev.right) / 2) <= 24);

      const prevEndedSemicolonItem =
        /;\s*(?:and|or)?\s*$/i.test(prev.text) && verticalGap > prev.fontSize * 0.42;

      // Allow bold run-in lead-in bullets (e.g. "• Access and equity: GenAI systems in" + regular line 2)
      // AND inline bold-italic quoted phrases mid-paragraph (e.g. Page 2 "ensure inclusive and equitable...")
      const isRunInBoldLeadIn =
        prev.isBold &&
        !ln.isBold &&
        prev.lineCount === 1 &&
        !/[.?!]$/.test(prev.text) &&
        (prev.isBulletStart || /^[•●\-–—]?\s*[A-ZÀ-Ỹ][^:]{2,58}:\s+\S+/.test(prev.text));
      const isInlineBoldItalicCont =
        ((!prev.isBold && ln.isBold && ln.isItalic) ||
          (prev.isBold && prev.isItalic && !ln.isBold) ||
          (!prev.isBold && ln.isBold && /^[a-zà-ỹ“"']/.test(ln.text))) &&
        !/[.?!:]$/.test(prev.text) &&
        verticalGap <= prev.fontSize * 0.85;

      const midSentenceCont =
        !prev.isBold &&
        !ln.isBold &&
        !prevEndedSemicolonItem &&
        !/[.?!:;]$/.test(prev.text) &&
        verticalGap <= prev.fontSize * 1.15;
      // A bold/italic "Keywords:" label line wraps onto a plain lowercase continuation line ("... QUIZIZZ\nsoftware")
      const isKeywordsCont =
        /^(Abstract|Keywords?|Key\s*words|Tóm\s*tắt|Từ\s*khóa)\s*[:：]/i.test(prev.text) &&
        /^[a-zà-ỹ0-9]/.test(ln.text) &&
        verticalGap <= prev.fontSize * 1.4;
      // A bold numbered question/heading whose last words are plain ("2. Theo bạn ... (Chọn nhiều" + "đáp án)") wraps onto a lowercase line
      const isBoldNumberedWrap =
        prev.isBold &&
        !ln.isBold &&
        prev.lineCount <= 2 &&
        /^\d+(?:\.\d+)*[.)]?\s+\S/.test(prev.text) &&
        !/[.?!:;]$/.test(prev.text) &&
        /^(?:\p{Ll}|[0-9)])/u.test(ln.text) &&
        verticalGap <= prev.fontSize * 0.85 &&
        ln.x >= prev.firstLineX - 4;
      const styleMatches =
        isKeywordsCont ||
        isBoldNumberedWrap ||
        isUrlWrapCont ||
        (prev.isBold === ln.isBold && (prev.isItalic === ln.isItalic || midSentenceCont)) ||
        isRunInBoldLeadIn ||
        isInlineBoldItalicCont ||
        runsOnBelow;

      if (
        (isKeywordsCont && prev.zone === ln.zone) ||
        (!sameBaselineSideBySide &&
        !startsNewBullet &&
        !startsNewIndentedParagraph &&
        !prevEndedParagraphShort &&
        !listBreak &&
        !prevEndedSemicolonItem &&
        !centredLinesApart &&
        !isMetaBoundary &&
        !backAtMargin &&
        (!isNewHeadingOrCaption || isHangingHeadingCont || captionRunsOn) &&
        !hasHorizRule &&
        prev.zone === ln.zone &&
        similarFont &&
        styleMatches &&
        verticalGap <= prev.fontSize * (midSentenceCont || ocrLayer ? 1.15 : 0.92) &&
        verticalGap >= -prev.fontSize * (ocrLayer ? 0.75 : 0.4) &&
        (sameLeftOrIndent || runsOnBelow))
      ) {
        if (runsOnBelow && ln.x > prevBodyLeft + Math.max(8, prev.fontSize * 0.65) && !prev.isBulletStart) {
          prev.hangX = ln.x;
          pageHang = ln.x - prevBodyLeft;
        }
        if (isRunInBoldLeadIn || isInlineBoldItalicCont) {
          prev.isBold = false;
          prev.isItalic = false;
        }
        candidate = prev;
      }
    }

    // Two captions side by side ("Hình 3 ..." | "Hình 4 ..."): the wrapped 2nd line of the LEFT caption is read after the right
    // caption's first line, so it is no longer adjacent to its own caption -> re-attach it by horizontal centring.
    if (!candidate && !inReferences && grouped.length >= 2 && !FIG_CAPTION_RE.test(ln.text) && !TABLE_CAPTION_RE.test(ln.text)) {
      const lastG = grouped[grouped.length - 1];
      for (let gi = grouped.length - 2; gi >= Math.max(0, grouped.length - 3); gi--) {
        const g = grouped[gi];
        if (!(FIG_CAPTION_RE.test(g.text) || TABLE_CAPTION_RE.test(g.text)) || g.lineCount > 3) continue;
        const rowMate = lastG !== g && Math.abs(lastG.y - g.y) < g.fontSize * 1.4 && (lastG.x > g.right - 2 || g.x > lastG.right - 2);
        const vg = ln.y - g.bottom;
        const centred = Math.abs((ln.x + ln.right) / 2 - (g.x + g.right) / 2) <= Math.max(26, g.width * 0.1);
        if (rowMate && vg >= -g.fontSize * 0.9 && vg <= g.fontSize * 1.1 && centred && ln.right <= g.right + 10 && ln.x >= g.x - 10) {
          candidate = g;
          break;
        }
      }
    }

    // A caption set in a narrow column (at the page margin, or one column wide) ("Table 3 Magnetic parameters / for NiFe2O4 NPs ..." beside its table): its
    // wrapped lines are flush with the first line, in the same type size, and run on in a tight stack
    if (!candidate && !inReferences && prev && (FIG_CAPTION_RE.test(prev.text) || TABLE_CAPTION_RE.test(prev.text)) && !FIG_CAPTION_RE.test(ln.text) && !TABLE_CAPTION_RE.test(ln.text)) {
      const gapV = ln.y - prev.bottom;
      if (
        prev.width < pageW * 0.5 &&
        prev.lineCount < 8 &&
        prev.zone === ln.zone &&
        Math.abs(ln.x - prev.x) <= 5 &&
        ln.right - prev.x <= pageW * 0.5 &&
        Math.abs(ln.fontSize - prev.fontSize) <= Math.max(1.2, prev.fontSize * 0.1) &&
        gapV >= -prev.fontSize * 0.6 &&
        gapV <= prev.fontSize * 0.6 &&
        ln.text.trim().length > 2
      ) {
        candidate = prev;
      }
    }

    // A CENTRED caption that wraps ("Hình 3. Lưu đồ thuật toán nhận dạng cong" / "vẹo cột sống"): the 2nd line is centred under the 1st, same size, tight stack
    if (!candidate && !inReferences && prev && (FIG_CAPTION_RE.test(prev.text) || TABLE_CAPTION_RE.test(prev.text)) && !FIG_CAPTION_RE.test(ln.text) && !TABLE_CAPTION_RE.test(ln.text)) {
      const gapV = ln.y - prev.bottom;
      const prevCx = (prev.x + (prev.lastLineRight || prev.right)) / 2;
      if (
        prev.zone === ln.zone &&
        prev.lineCount < 4 &&
        prev.width < pageW * 0.62 &&
        Math.abs((ln.x + ln.right) / 2 - (prev.x + prev.right) / 2) <= Math.max(14, prev.width * 0.06) &&
        ln.width <= prev.width + 8 &&
        Math.abs(ln.fontSize - prev.fontSize) <= Math.max(1.2, prev.fontSize * 0.1) &&
        gapV >= -prev.fontSize * 0.6 &&
        gapV <= prev.fontSize * 0.6 &&
        ln.text.trim().length > 2 &&
        prevCx > 0
      ) {
        candidate = prev;
      }
    }

    if (candidate) {
      if (candidate.lineCount === 1 && !candidate.isBulletStart && candidate.x > ln.x + 12) {
        candidate.firstLineIndentPx = candidate.x - ln.x;
        candidate.bodyLeftX = ln.x;
      }
      const joinHyphen = candidate.text.endsWith('-') && /^[a-z]/.test(ln.text);
      candidate.text = (joinHyphen ? candidate.text.slice(0, -1) + ln.text : `${candidate.text} ${ln.text}`).replace(/\s+/g, ' ').trim();
      const candRich = candidate.richText || candidate.text;
      const lnRich = ln.richText || ln.text;
      const joinedRich = joinHyphen
        ? candRich.replace(/-(\*{0,3})$/, '$1') + lnRich
        : `${candRich} ${lnRich}`;
      candidate.richText = joinedRich
        .replace(/\*{3}\s+\*{3}/g, ' ')
        .replace(/\*{2}\s+\*{2}/g, ' ')
        .replace(/(?<!\*)\*\s+\*(?!\*)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      candidate.x = Math.min(candidate.x, ln.x);
      candidate.right = Math.max(candidate.right, ln.right);
      candidate.lastLineRight = ln.right;
      candidate.bottom = Math.max(candidate.bottom, ln.bottom);
      candidate.width = candidate.right - candidate.x;
      candidate.height = candidate.bottom - candidate.y;
      candidate.fontSizeSum = (candidate.fontSizeSum || candidate.fontSize * candidate.totalChars) + ln.fontSizeSum;
      candidate.boldChars = (candidate.boldChars || 0) + (ln.boldChars || 0);
      candidate.italicChars = (candidate.italicChars || 0) + (ln.italicChars || 0);
      candidate.totalChars += ln.totalChars;
      candidate.fontSize = candidate.fontSizeSum / Math.max(1, candidate.totalChars);
      candidate.isBold = candidate.boldChars / Math.max(1, candidate.totalChars) > 0.65;
      candidate.isItalic = candidate.italicChars / Math.max(1, candidate.totalChars) > 0.65;
      candidate.lineCount++;
    } else {
      // the left edge of the list this block belongs to (an item, or a line written under an item)
      const before = grouped[grouped.length - 1];
      const listX = ln.listMark && !ln.isBold
        ? ln.x
        : before && before.listX !== undefined && !ln.isBold && before.zone === ln.zone && ln.x >= before.listX - ln.fontSize * 0.6 && ln.x <= before.listX + ln.fontSize * 4.5
          ? before.listX
          : undefined;
      grouped.push({
        ...ln,
        listX,
        firstLineX: ln.x,
        bodyLeftX: ln.x,
        lastLineRight: ln.right,
        firstLineIndentPx: 0,
        isRefEntry: inReferences,
        hadHangingCont: false,
        lineCount: 1
      });
    }
  }

  // Merge same-baseline horizontal info lines (e.g. ACCEPTED + PUBLISHED + DOI) into one clean metadata strip
  const mergedMetaGrouped = [];
  for (const g of grouped) {
    const prev = mergedMetaGrouped[mergedMetaGrouped.length - 1];
    if (
      prev &&
      Math.abs(g.y - prev.y) < prev.fontSize * 0.5 &&
      /^(ACCEPTED:|PUBLISHED:|DOI:)/i.test(prev.text) &&
      /^(ACCEPTED:|PUBLISHED:|DOI:)/i.test(g.text)
    ) {
      prev.text = `${prev.text}   ·   ${g.text}`;
      prev.right = Math.max(prev.right, g.right);
      prev.width = prev.right - prev.x;
      prev.isInfoBar = true;
    } else {
      mergedMetaGrouped.push(g);
    }
  }

  // Step 5: Assemble ordered unified stream of blocks on this page (Prose + Cropped Figures + Native Tables)
  const pageItems = [];

  // Journal masthead on Page 1
  if (pageNum === 1 && (journalMastheadLines.length > 0 || headerLogoBox)) {
    // Keep the page-1 masthead exactly as in the original: shown as an untouched crop of the page top (never translated)
    let bottom = 0;
    for (const l of journalMastheadLines) bottom = Math.max(bottom, (l.bottom || l.y + (l.fontSize || 10) * 1.2) + 5);
    if (headerLogoBox) bottom = Math.max(bottom, headerLogoBox.y + headerLogoBox.h + 5);
    if (Number.isFinite(page1FirstTitleY)) bottom = Math.min(bottom, page1FirstTitleY - 4);
    headerBottomPx = Math.max(headerBottomPx, bottom);
  } else if (journalMastheadLines.length > 0 || headerLogoUrl) {
    const mastText = journalMastheadLines.map((l) => l.text).join('\n');
    pageItems.push({
      sortY: 0,
      sortZone: -1,
      type: 'masthead',
      source: mastText,
      translated: mastText,
      logoUrl: headerLogoUrl,
      logoBoxPct: headerLogoBox
        ? {
            xPct: (headerLogoBox.x / pageW) * 100,
            yPct: (headerLogoBox.y / pageH) * 100,
            wPct: (headerLogoBox.w / pageW) * 100,
            hPct: (headerLogoBox.h / pageH) * 100
          }
        : undefined,
      bbox: { x: 40, y: 25, w: pageW - 80, h: pageH * 0.1 }
    });
  }

  // Cropped high-DPI figures & full-width shaded tables (tight clamp so adjacent prose never bleeds in!)
  for (const fig of bodyFigureRegions) {
    let cropY = fig.y;
    let cropBot = fig.bottom;
    if (!fig.isShadedTable) {
      for (const pl of proseLines) {
        if (pl.bottom <= fig.y + 12 && pl.bottom > cropY - 4) {
          cropY = Math.max(cropY, pl.bottom + 2);
        }
        if (pl.y >= fig.bottom - 10 && pl.y < cropBot + 4) {
          cropBot = Math.min(cropBot, pl.y - 2);
        }
      }
    }
    const cropH = Math.max(20, cropBot - cropY);
    const dataUrl = cropCanvasRegion(canvas, fig.x, cropY, fig.w, cropH, fig.isShadedTable ? 2 : 1);
    if (dataUrl) {
      const figPad = fig.isShadedTable ? 2 : 1;
      const figOrigin = { x: Math.max(0, Math.floor(fig.x - figPad)), y: Math.max(0, Math.floor(cropY - figPad)) };
      const tableSegs = fig.isShadedTable && !fig.isMath ? [] : null;
      const figTexts = collectFigureTexts(
        lines,
        figOrigin,
        Math.min(canvas.width - figOrigin.x, Math.ceil(fig.w + figPad * 2)),
        Math.min(canvas.height - figOrigin.y, Math.ceil(cropH + figPad * 2)),
        pagePixels,
        pageW,
        pageH,
        fig.isShadedTable ? 600 : 120,
        Boolean(fig.isShadedTable),
        tableSegs
      );
      const bc = assignBandAndCol(fig.x, fig.x + fig.w, cropY, cropY + cropH, fig.w);
      pageItems.push({
        sortY: cropY,
        sortZone: bc.bandIndex * 16 + bc.colOrder,
        bandIndex: bc.bandIndex,
        colZone: bc.colZone,
        colIndex: bc.colIndex,
        colCount: bc.colCount,
        colWidthsPct: bc.colWidthsPct,
        type: 'figure',
        source: '',
        translated: '',
        imageUrl: dataUrl,
        figTexts: figTexts.length && !fig.isMath ? figTexts : undefined,
        isTableImage: fig.isShadedTable && !fig.isMath ? true : undefined,
        tableSegs: tableSegs && tableSegs.length >= 2 ? tableSegs : undefined,
        isMathImage: fig.isMath ? true : undefined,
        mathHint: fig.isMath && !fig.isAlgorithm ? fig.mathHint || '' : undefined,
        mathNo: fig.isMath ? fig.eqNo : undefined,
        mathChecked: fig.isAlgorithm || fig.unnumbered ? true : undefined,
        bbox: { x: fig.x, y: cropY, w: fig.w, h: cropH }
      });
    }
  }

  // Native reconstructed HTML tables
  for (const tbl of nativeTableBlocks) {
    const bc = assignBandAndCol(tbl.x, tbl.right, tbl.y, tbl.bottom, tbl.right - tbl.x);
    pageItems.push({
      sortY: tbl.y,
      sortZone: bc.bandIndex * 16 + bc.colOrder,
      bandIndex: bc.bandIndex,
      colZone: bc.colZone,
      colIndex: bc.colIndex,
      colCount: bc.colCount,
      colWidthsPct: bc.colWidthsPct,
      type: 'table',
      source: tbl.source,
      translated: tbl.source,
      gridPct: tbl.gridPx ? { cols: tbl.gridPx.cols.map((v) => (v / pageW) * 100), rows: tbl.gridPx.rows.map((v) => (v / pageH) * 100) } : undefined,
      bbox: { x: tbl.x, y: tbl.y, w: tbl.right - tbl.x, h: tbl.bottom - tbl.y }
    });
  }

  // Compute page median body font size so title detection scales accurately at any DPI/scale
  const bodyFontSizes = mergedMetaGrouped
    .filter((g) => g.text.length > 35 && !g.isBold)
    .map((g) => g.fontSize)
    .sort((a, b) => a - b);
  const medianBodySize = bodyFontSizes.length >= 3
    ? bodyFontSizes[Math.floor(bodyFontSizes.length / 2)]
    : (() => {
        // almost no running text left on this page (a heading above a big figure): the type size of the page's own lines is the reference
        const all = lines.filter((ln) => ln.text.trim().length > 3).map((ln) => ln.fontSize).sort((a, b) => a - b);
        return all.length >= 5 ? all[Math.floor(all.length / 2)] : bodyFontSizes.length ? bodyFontSizes[Math.floor(bodyFontSizes.length / 2)] : Math.max(12, viewport.scale * 10);
      })();

  // A centred title can come apart after its first line (that line spans the page, the next ones start further in). The rest keeps the
  // same large bold type at line distance around the same middle: it is still the title, not the line of authors.
  for (let i = 0; isPageOne && i + 1 < mergedMetaGrouped.length; ) {
    const a = mergedMetaGrouped[i];
    const c = mergedMetaGrouped[i + 1];
    const gap = c.y - (a.y + a.height);
    const oneTitle = a.y < pageH * 0.36 && a.isBold && c.isBold && a.colIndex === c.colIndex && a.fontSize >= medianBodySize * 1.14 &&
      Math.abs(c.fontSize - a.fontSize) <= a.fontSize * 0.02 && gap > -a.fontSize * 0.4 && gap < a.fontSize * 0.45 &&
      Math.abs(a.x + a.width / 2 - (c.x + c.width / 2)) <= a.fontSize * 1.5 &&
      // and the sentence runs on (a bilingual paper prints a second title right below: that one starts afresh)
      (/^\p{Ll}/u.test(c.text) || /(?:[,:\-]|\s(?:of|and|the|for|in|on|to|with|by|from|a|an|de|la|et|und|der|die))$/i.test(a.text));
    if (!oneTitle) {
      i++;
      continue;
    }
    // a word broken at the line end joins up; a compound keeps its hyphen
    a.text = /[a-z]-$/.test(a.text) && /^[a-z]/.test(c.text) ? a.text.slice(0, -1) + c.text : a.text.endsWith('-') ? a.text + c.text : `${a.text} ${c.text}`;
    const right = Math.max(a.x + a.width, c.x + c.width);
    a.height = c.y + c.height - a.y;
    a.x = Math.min(a.x, c.x);
    a.width = right - a.x;
    a.right = right;
    a.lineCount = (a.lineCount || 1) + (c.lineCount || 1);
    mergedMetaGrouped.splice(i + 1, 1);
  }

  // Text blocks (Titles, Tags, Authors, Affiliations, Headings, Paragraphs, Bullets, Captions, References)
  let foundPage1Title = false;
  // Author/correspondence footnotes at the foot of a page ("* Corresponding author, E-mail, Phone, https://doi.org/...") are the paper's own furniture: kept as printed
  const PAGE_NOTE_RE = /^\W{0,3}(?:corres\w*\s+author|correspond\w*|e-?mail\s*:|phone\b|tel\s*[.:]|fax\b|điện\s*thoại|tác\s*giả\s*liên\s*hệ|https?:\/\/doi\.org|doi\s*:)/i;
  let pageNoteTopY = Infinity;
  const SPACED_CAPS = { ARTICLEINFO: 'ARTICLE INFO', ARTICLEHISTORY: 'ARTICLE HISTORY', ARTICLEINFORMATION: 'ARTICLE INFORMATION', KEYWORDS: 'KEYWORDS', ABSTRACT: 'ABSTRACT' };
  for (const b of mergedMetaGrouped) {
    // letter-spaced small caps ("A R T I C L E  I N F O") come out with every letter apart: put the words back together
    if (/^(?:[A-Z] ){4,}[A-Z]$/.test(b.text.trim())) {
      const joined = b.text.replace(/ /g, '');
      b.text = SPACED_CAPS[joined] || joined;
    }
    const clean = b.text.trim();
    if (clean.length < 2) continue;

    let type = 'paragraph';
    let refNumber = '';
    let sourceText = clean;

    const lowSmall = b.y > pageH * 0.6 && b.fontSize <= medianBodySize * 0.95; // footnotes are set smaller than the body
    const isPageNote = lowSmall && (PAGE_NOTE_RE.test(clean) || (pageNoteTopY < Infinity && b.y >= pageNoteTopY - 2 && clean.length < 90));
    if (isPageNote) pageNoteTopY = Math.min(pageNoteTopY, b.y);

    if (isPageNote) {
      type = 'pagenote';
    } else if (
      isPageOne &&
      !foundPage1Title &&
      b.y < pageH * 0.36 &&
      (b.fontSize >= medianBodySize * 1.24 || (b.isBold && b.fontSize >= medianBodySize * 1.14)) &&
      !/^\|\s*[A-Z]{3,}/.test(clean)
    ) {
      type = 'title';
      foundPage1Title = true;
    } else if (b.gridCol !== undefined) {
      type = gridBlockType(clean, b.gridHead);
    } else if (
      /^\|\s*[A-Z]{3,}/.test(clean) ||
      /^(RESEARCH ARTICLE|ABSTRACT|KEYWORDS|ARTICLE INFO(?:RMATION)?|ARTICLE HISTORY|摘\s*要|关\s*键\s*词)$/i.test(clean)
    ) {
      type = 'section-tag';
    } else if (b.isInfoBar || /^(ACCEPTED:|收稿日期[:：])/i.test(clean)) {
      type = 'info-bar';
    } else if (isPageOne && foundPage1Title && b.y < pageH * 0.36 && /^——/.test(clean)) {
      type = 'heading';
    } else if (isPageOne && /^(Summary|Tóm\s*tắt|Từ\s*khóa|Giới\s*thiệu|Đặt\s*vấn\s*đề|Resumen|Resumo|Résumé|Zusammenfassung)\s*[:：.]?$/i.test(clean)) {
      type = 'heading'; // a bare section word under the authors, often bold: not one of them
    } else if (
      isPageOne &&
      foundPage1Title &&
      (b.colIndex ?? -1) < 0 &&
      b.y < pageH * 0.38 &&
      b.fontSize < medianBodySize * 1.45 &&
      (b.isBold ||
        (clean.length < 48 && !/(大学|学院|研究所|University|Faculty|Department|Institute|收稿日期|摘\s*要)/i.test(clean) && /[,，、]/.test(clean)) ||
        // a long author list in light type: names with affiliation markers (ᵃ ᵇ ∗ †), commas / "and", no institution words
        (clean.length < 600 && (clean.match(/[\u1D43-\u1D5B]/g) || []).length >= 2 && /,|\band\b/.test(clean) && !/(大学|学院|研究所|University|Faculty|Department|Institute|Laboratory|College|School)/i.test(clean))) &&
      !/Corresponding Author|^\d+\./i.test(clean)
    ) {
      type = 'authors';
    } else if (isPageOne && foundPage1Title && b.y < pageH * 0.44 && b.fontSize >= medianBodySize * 1.45) {
      type = 'title';
    } else if (isPageOne && /^(Abstract|Keywords?|Key\s*words|Tóm\s*tắt|Từ\s*khóa|Summary|Resumen|Zusammenfassung|Résumé)\s*[:：.—-]/i.test(clean)) {
      type = 'paragraph';
    } else if (
      isPageOne &&
      b.y < pageH * 0.46 &&
      (b.isItalic || /^Corresponding Author:/i.test(clean) || (clean.length < 95 && /(大学|学院|研究所|University|Faculty|Department|Institute)/i.test(clean)))
    ) {
      type = 'affiliation';
    } else if (FIG_CAPTION_RE.test(clean) || TABLE_CAPTION_RE.test(clean)) {
      type = 'caption';
    } else if (b.isRefHeading) {
      type = 'heading';
    } else if (b.isRefEntry) {
      type = 'reference';
      const m = clean.match(/^(\[\d{1,3}\]|\d{1,3}\.)\s+([\s\S]+)$/);
      if (m) {
        refNumber = m[1];
        sourceText = m[2].trim();
      }
    } else if (
      isPageOne &&
      (b.fontSize <= medianBodySize * 0.98 || b.y > pageH * 0.55) &&
      (/^(?:[*✉†‡]\s*[A-ZÀ-Ỹ]|[1-9]\d?\s+(?:Department|Institute|Faculty|School|Center|Centre|College|University|Imam|Laboratory|Lab\b|Hospital|Division|Instrument|Khoa|Viện|Trường|Trung\s*tâm)|[\w.+-]+@[\w-]+\.[\w.-]+$)/i.test(clean))
    ) {
      type = 'affiliation';
      sourceText = clean;
    } else if (b.isBulletStart) {
      type = 'bullet';
      sourceText = clean.replace(/^[•●▪▫◦‣⁃■□▸▹►◆◇➢➤➔»¾]\s*/, '').trim();
    } else if (
      (b.fontSize >= medianBodySize * 1.38 && b.lineCount <= 2 && clean.length < 130 && !/^[“"']/.test(clean)) ||
      (b.isBold && b.lineCount <= 3 && clean.length < 150) ||
      (b.isItalic && /^\d+\.\d+(?:\.\d+)*\.?\s+[A-ZÀ-Ỹ]/.test(clean) && clean.length < 140)
    ) {
      type = 'heading';
    } else if (/^(Funding:|Conflicts of Interest:|Publisher’s Note:|Publisher's Note:)/i.test(clean)) {
      type = 'note-line';
    }

    const skipTrans = type === 'authors' || type === 'masthead' || type === 'pagenote';
    // Apply per-word inline **bold** / *italic* / ***bold italic*** markup for prose-bearing blocks
    // (skip wholly-bold headings/titles/tags and wholly-italic affiliations so we don't double-wrap their base CSS style)
    const richCandidate = String(b.richText || '').trim();
    const isWholeBlockStyledType =
      type === 'title' ||
      type === 'section-tag' ||
      type === 'authors' ||
      type === 'masthead' ||
      type === 'pagenote' ||
      (type === 'heading' && b.isBold && !b.isItalic) ||
      (type === 'affiliation' && b.isItalic && !b.isBold);
    if (!isWholeBlockStyledType && richCandidate && /\*/.test(richCandidate)) {
      let styled = richCandidate;
      if (type === 'reference' && refNumber) {
        const escRef = refNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        styled = styled.replace(new RegExp(`^\\*{0,3}${escRef}\\*{0,3}\\s+`), '').trim();
      } else if (type === 'bullet') {
        styled = styled.replace(/^\*{0,3}[•●▪▫◦‣⁃■□▸▹►◆◇➢➤➔»¾]\*{0,3}\s*/, '').trim();
      }
      // Guard: keep inline rich markup only if stripping its markers matches the cleaned plain sourceText
      const strippedCheck = styled.replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
      const plainCheck = sourceText.replace(/\s+/g, ' ').trim();
      if (strippedCheck === plainCheck && styled.length <= plainCheck.length + 260) {
        sourceText = styled;
      }
    }

    pageItems.push({
      sortY: b.sortY ?? b.y,
      sortZone: b.zone || 0,
      gridCol: b.gridCol,
      align: b.gridCentred ? 'center' : undefined,
      bandIndex: b.bandIndex ?? 0,
      colZone: b.colZone || 'full',
      colIndex: b.colIndex ?? -1,
      colCount: b.colCount ?? 1,
      colWidthsPct: b.colWidthsPct || null,
      type,
      refNumber,
      // affiliation marker letter glued to the name ("aFaculty ...") -> real superscript "ᵃ Faculty ..."
      source: type === 'affiliation' && /^[a-d](?=[A-Z])/.test(sourceText) ? `${{ a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ' }[sourceText[0]]} ${sourceText.slice(1)}` : sourceText,
      translated: skipTrans ? sourceText : '',
      isBold: b.isBold,
      isItalic: b.isItalic,
      hasIndent: (b.firstLineIndentPx || 0) > 10,
      // original type size and line pitch: the exports reuse them so the translated page keeps the same rhythm
      fontPx: b.fontSize,
      linePitchPx: (() => {
        const n = b.lineCount || 1;
        if (n < 2 || !(b.fontSize > 0)) return undefined;
        const p = (b.height - b.fontSize * 1.15) / (n - 1);
        return p >= b.fontSize * 1.0 && p <= b.fontSize * 2.6 ? p : undefined;
      })(),
      bbox: { x: b.x, y: b.y, w: b.width, h: b.height }
    });
  }

  // Page 1 Copyright footer
  if (copyrightLines.length > 0) {
    const copyText = copyrightLines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    pageItems.push({
      sortY: pageH,
      sortZone: 9999,
      bandIndex: 999,
      colZone: 'full',
      colIndex: -1,
      colCount: 1,
      type: 'copyright',
      source: copyText,
      translated: '',
      bbox: { x: 40, y: pageH * 0.89, w: pageW - 80, h: pageH * 0.08 }
    });
  }

  pageItems.sort((a, b) => a.sortZone - b.sortZone || a.sortY - b.sortY);

  // side by side as on the original page: the author columns are a band of their own, what follows starts the next one
  if (authorGrid && !isMultiCol) {
    const k = authorGrid.colCount;
    let passed = false;
    for (const it of pageItems) {
      if (it.gridCol !== undefined) {
        passed = true;
        it.bandIndex = 1;
        it.colIndex = it.gridCol;
        it.colZone = k === 2 ? (it.gridCol ? 'right' : 'left') : `col-${it.gridCol}`;
        it.colCount = k;
        it.colWidthsPct = Array.from({ length: k }, () => Math.round(1000 / k) / 10);
      } else if (passed && it.bandIndex === 0) it.bandIndex = 2;
    }
  }

  // Side-by-side figures: read left to right, and keep each caption right after the figure it belongs to
  // (otherwise "Figure 5 | Figure 6" becomes fig6, fig5, cap5, cap6 once the page is stacked in one column).
  {
    const bb = (it) => it.bbox;
    const isFig = (it) => it.type === 'figure' && bb(it);
    const isCap = (it) => it.type === 'caption' && bb(it);
    const hOverlap = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const vOverlap = (a, b) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    // 1) order figures that share a row by x
    const figIdx = [];
    pageItems.forEach((it, i) => { if (isFig(it)) figIdx.push(i); });
    const used = new Set();
    for (const i of figIdx) {
      if (used.has(i)) continue;
      const row = figIdx.filter((j) => !used.has(j) && vOverlap(bb(pageItems[i]), bb(pageItems[j])) > 0.5 * Math.min(bb(pageItems[i]).h, bb(pageItems[j]).h));
      row.forEach((j) => used.add(j));
      if (row.length < 2) continue;
      const sorted = row.map((j) => pageItems[j]).sort((a, b) => bb(a).x - bb(b).x);
      row.forEach((j, k) => { pageItems[j] = sorted[k]; });
    }
    // 2) move each caption directly after the figure right above it
    const pairs = new Map();
    for (const c of pageItems) {
      if (!isCap(c) || !FIG_CAPTION_RE.test(String(c.source || '').trim())) continue;
      let best = null;
      for (const fg of pageItems) {
        if (!isFig(fg)) continue;
        const gap = bb(c).y - (bb(fg).y + bb(fg).h);
        if (gap < -12 || gap > 70) continue;
        if (hOverlap(bb(c), bb(fg)) < 0.4 * Math.min(bb(c).w, bb(fg).w)) continue;
        if (!best || gap < best.gap) best = { fg, gap };
      }
      if (best) pairs.set(c, best.fg);
    }
    if (pairs.size) {
      const moved = new Set(pairs.keys());
      const out = [];
      for (const it of pageItems) {
        if (moved.has(it)) continue;
        out.push(it);
        for (const [c, fg] of pairs) if (fg === it) out.push(c);
      }
      pageItems.length = 0;
      pageItems.push(...out);
    }
  }

  // A wrapped tail of the "Keywords:" / "Abstract:" line ("... QUIZIZZ" + "software") may fall into the next layout band and
  // become its own block: glue short lowercase fragments sitting right under such a label back onto it.
  const LABEL_RE = /^\**(Abstract|Keywords?|Key\s*words|Tóm\s*tắt|Từ\s*khóa)\s*[:：]/i;
  for (let t = pageItems.length - 1; t >= 0; t--) {
    const tail = pageItems[t];
    if (
      !tail ||
      typeof tail.source !== 'string' ||
      !tail.bbox ||
      LABEL_RE.test(tail.source) ||
      tail.source.trim().split(/\s+/).length > 10 ||
      !/^\**[a-zà-ỹ0-9]/.test(tail.source.trim())
    ) {
      continue;
    }
    // the label block that ends closest above this fragment
    let head = null;
    for (const h of pageItems) {
      if (h === tail || typeof h.source !== 'string' || !h.bbox || !LABEL_RE.test(h.source)) continue;
      const hb = h.bbox.y + h.bbox.h;
      if (
        tail.bbox.y >= hb - 6 &&
        tail.bbox.y <= hb + 34 &&
        tail.bbox.x <= h.bbox.x + 60 &&
        tail.bbox.x >= h.bbox.x - 40 && // not a line of the column beside it
        tail.bbox.x + tail.bbox.w <= h.bbox.x + h.bbox.w + 8 &&
        (!head || hb > head.bbox.y + head.bbox.h)
      ) {
        head = h;
      }
    }
    if (head) {
      // both parts may carry inline italic markers (*...*): join them into one italic run
      head.source = (/\*$/.test(head.source.trim()) && /^\*/.test(tail.source.trim()) && !/\*\*$/.test(head.source.trim())
        ? `${head.source.trim().slice(0, -1)} ${tail.source.trim().slice(1)}`
        : `${head.source} ${tail.source.trim()}`).replace(/\s+/g, ' ');
      const ux0 = Math.min(head.bbox.x, tail.bbox.x);
      const ux1 = Math.max(head.bbox.x + head.bbox.w, tail.bbox.x + tail.bbox.w);
      head.bbox = { ...head.bbox, x: ux0, w: ux1 - ux0, h: tail.bbox.y + tail.bbox.h - head.bbox.y };
      pageItems.splice(t, 1);
    }
  }

  // A few letters on their own line right under a formula-bearing paragraph ("ord", "IA", "and syn") are detached
  // sub/superscripts of that paragraph: join them back, and keep a picture of the paragraph so Gemini Vision can re-read it
  {
    const MATHY = /[\u{1D400}-\u{1D7FF}\u0370-\u03FF\u2070-\u209F\u2200-\u22FF\uE000-\uEFFF]/u;
    for (let t = pageItems.length - 1; t > 0; t--) {
      const tail = pageItems[t];
      if (tail.type !== 'paragraph' || typeof tail.source !== 'string' || !tail.bbox) continue;
      const tx = tail.source.trim();
      if (tx.length > 8 || !/^[A-Za-z\ua500-\ua63f]{1,5}(?: [a-z\ua500-\ua63f]{1,4})?$/.test(tx)) continue; // (with held script letters)
      let head = null;
      for (const h of pageItems) {
        if (h === tail || h.type !== 'paragraph' || typeof h.source !== 'string' || !h.bbox) continue;
        if (!MATHY.test(h.source)) continue;
        const hb = h.bbox.y + h.bbox.h;
        // the fragment sits on the paragraph's last line (a detached subscript) or on the line right below it
        if (
          tail.bbox.y >= h.bbox.y + h.bbox.h * 0.5 - 4 &&
          tail.bbox.y <= hb + tail.bbox.h * 1.4 + 6 &&
          tail.bbox.x >= h.bbox.x - 12 &&
          tail.bbox.x <= h.bbox.x + h.bbox.w + 12 &&
          (!head || hb > head.bbox.y + head.bbox.h)
        ) {
          head = h;
        }
      }
      if (head) {
        head.source = `${head.source} ${tx}`.replace(/\s+/g, ' ');
        head.bbox = { ...head.bbox, h: Math.max(head.bbox.h, tail.bbox.y + tail.bbox.h - head.bbox.y) };
        head.needsGlyphCrop = true;
        pageItems.splice(t, 1);
      }
    }
  }

  // Safety net: a line of real text that no block covers must not vanish silently. The page rules above drop running headers, footers,
  // masthead lines and the text of tables / figures on purpose; what is left over and still looks like body text is kept as a paragraph.
  {
    const M = Math.max(3, pageH * 0.004);
    const covered = (cx, cy) =>
      pageItems.some((it) => it.bbox && cx >= it.bbox.x - M && cx <= it.bbox.x + it.bbox.w + M && cy >= it.bbox.y - M && cy <= it.bbox.y + it.bbox.h + M);
    const FURNITURE_RE = /(?:\b(?:issn|e-?issn|doi\s*:|copyright|all rights reserved|preprint submitted|downloaded from|journal homepage|page\s+\d+\s+of\s+\d+)\b|\u00a9)/i;
    const titleTops = pageItems.filter((it) => it.type === 'title' && it.bbox).map((it) => it.bbox.y);
    const topTitleY = titleTops.length ? Math.min(...titleTops) : null;
    const lost = [];
    for (const ln of proseLines) {
      const text = (ln.text || '').replace(/\s+/g, ' ').trim();
      if (text.length < 12 || (text.match(/\p{L}/gu) || []).length < 8) continue;
      if (copyrightLines.includes(ln) || FURNITURE_RE.test(text)) continue;
      const cx = (ln.x + ln.right) / 2;
      const cy = (ln.y + ln.bottom) / 2;
      if (cy < pageH * 0.03 || cy > pageH * 0.97) continue;
      if (isPointInRegions(cx, cy, realImageRegions, 4)) continue;
      if (covered(cx, cy) || covered(ln.x + 2, cy) || covered(ln.right - 2, cy)) continue;
      const mast = journalMastheadLines.includes(ln);
      const furniture = mast || footerSet.has(ln) || (headerBottomPx > 0 && cy < headerBottomPx) || (footerTopPx < Infinity && cy >= footerTopPx);
      // furniture by the page rules stays furniture (running headers / footers repeat on every page), except a "masthead" line that sits under the
      // main title: that is a second title, not a journal name
      if (furniture && !(mast && topTitleY !== null && ln.y > topTitleY)) continue;
      lost.push(ln);
    }
    if (lost.length) {
      lost.sort((p, q) => p.y - q.y || p.x - q.x);
      const groups = [];
      for (const ln of lost) {
        const g = groups.find((gr) => {
          const last = gr[gr.length - 1];
          return ln.y - last.y > 0 && ln.y - last.y < Math.max(last.fontSize, ln.fontSize) * 1.9 && Math.min(last.right, ln.right) - Math.max(last.x, ln.x) > Math.min(last.right - last.x, ln.right - ln.x) * 0.4;
        });
        if (g) g.push(ln);
        else groups.push([ln]);
      }
      for (const gr of groups) {
        const x0 = Math.min(...gr.map((l) => l.x));
        const x1 = Math.max(...gr.map((l) => l.right));
        const y0 = Math.min(...gr.map((l) => l.y));
        const y1 = Math.max(...gr.map((l) => l.bottom));
        let source = '';
        for (const l of gr) {
          const t = l.text.replace(/\s+/g, ' ').trim();
          source = !source ? t : /[A-Za-z\u00C0-\u1EF9]-$/.test(source) ? source.slice(0, -1) + t : source + ' ' + t;
        }
        // take the placement (band / column) of the closest block in the same column, so the page mirror puts the line where it belongs
        let near = null;
        let nearDist = Infinity;
        let nearAbove = true;
        for (const it of pageItems) {
          if (!it.bbox) continue;
          const overlap = Math.min(x1, it.bbox.x + it.bbox.w) - Math.max(x0, it.bbox.x);
          if (overlap < Math.min(x1 - x0, it.bbox.w) * 0.4) continue;
          const above = it.bbox.y + it.bbox.h <= y0 + 2;
          const below = it.bbox.y >= y1 - 2;
          if (!above && !below) continue;
          const dist = above ? y0 - (it.bbox.y + it.bbox.h) : it.bbox.y - y1;
          if (dist < nearDist) {
            near = it;
            nearDist = dist;
            nearAbove = above;
          }
        }
        const item = {
          type: 'paragraph',
          source,
          rescued: true,
          bbox: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
          fontPx: gr.reduce((m, l) => m + l.fontSize, 0) / gr.length,
          linePitchPx: gr.length > 1 ? (gr[gr.length - 1].y - gr[0].y) / (gr.length - 1) : 0,
          isBold: gr.every((l) => l.totalChars > 0 && l.boldChars / l.totalChars > 0.6),
          isItalic: gr.every((l) => l.totalChars > 0 && l.italicChars / l.totalChars > 0.6),
          bandIndex: near?.bandIndex ?? 0,
          colZone: near?.colZone || 'full',
          colIndex: near?.colIndex ?? -1,
          colCount: near?.colCount ?? 1,
          colWidthsPct: near?.colWidthsPct
        };
        const at = near ? pageItems.indexOf(near) + (nearAbove ? 1 : 0) : pageItems.length;
        pageItems.splice(at, 0, item);
      }
    }
  }

  let glyphCropCount = 0;
  const blocks = pageItems.map((it, idx) => ({
    id: makeBlockId(pageNum, idx, docTag),
    type: it.type,
    level: it.type === 'heading' ? 2 : undefined,
    refNumber: it.refNumber || undefined,
    // a page footnote is shown as the picture of the original (it is never translated, and its text layer is often damaged)
    imageUrl: it.imageUrl || (it.type === 'pagenote' && it.bbox && it.bbox.w > 20 && it.bbox.h > 4 ? cropCanvasRegion(canvas, it.bbox.x, it.bbox.y, it.bbox.w, it.bbox.h, 3, false) || undefined : undefined),
    figTexts: it.figTexts || undefined,
    isTableImage: it.isTableImage || undefined,
    tableGrid: it.gridPct || undefined,
    tableSegs: it.tableSegs || undefined,
    isMathImage: it.isMathImage || undefined,
    mathHint: it.mathHint || undefined,
    mathNo: it.mathNo || undefined,
    mathChecked: it.mathChecked || undefined,
    figOcr: it.isMathImage ? true : undefined,
    // paragraphs whose text layer lost symbols (private-use glyphs): keep a picture of them so Gemini Vision can re-read them
    glyphCrop:
      it.type !== 'figure' && typeof it.source === 'string' && (it.needsGlyphCrop || looksShiftGarbled(it.source) || (it.type === 'pagenote' && pageNoteSuspect(it.source)) || /[\uE000-\uEFFF\uF100-\uF8FF]/.test(it.source.replace(PUA_RE, (c) => PUA_SYMBOLS[c] ?? c))) && it.bbox && it.bbox.w > 40 && it.bbox.h < pageH * 0.4 && glyphCropCount++ < 14
        ? cropCanvasRegion(canvas, it.bbox.x, it.bbox.y, it.bbox.w, it.bbox.h, 5, true)
        : undefined,
    logoUrl: it.logoUrl || undefined,
    source: it.source,
    rescued: it.rescued || undefined,
    translated: it.translated,
    edited: false,
    pdfLayout: {
      page: pageNum,
      xPct: (it.bbox.x / pageW) * 100,
      yPct: (it.bbox.y / pageH) * 100,
      wPct: (it.bbox.w / pageW) * 100,
      hPct: (it.bbox.h / pageH) * 100,
      isBold: Boolean(it.isBold),
      isItalic: Boolean(it.isItalic),
      hasIndent: Boolean(it.hasIndent),
      ...(it.fontPx > 0 ? { fsPct: (it.fontPx / pageH) * 100 } : {}),
      ...(it.linePitchPx > 0 ? { linePct: (it.linePitchPx / pageH) * 100 } : {}),
      isAllCaps: it.type === 'section-tag',
      isTwoColPage: isTwoCol,
      pageColCount: maxPageCols,
      bandIndex: it.bandIndex ?? 0,
      colZone: it.colZone || 'full',
      colIndex: it.colIndex ?? -1,
      colCount: it.colCount ?? 1,
      ...(it.colWidthsPct && it.colCount >= 2 ? { colWidthsPct: it.colWidthsPct } : {}),
      ...(it.align ? { align: it.align } : {}),
      ...(it.logoBoxPct ? { logoBoxPct: it.logoBoxPct } : {})
    }
  }));

  // Never let the footer strip clip the last body line above it
  if (footerTopPx < Infinity) {
    let bodyBottom = 0;
    for (const ln of proseLines) {
      if (footerSet.has(ln) || !ln.text || ln.y >= footerTopPx + (ln.fontSize || 10) * 1.5) continue;
      if (ln.y < pageH * 0.5) continue;
      bodyBottom = Math.max(bodyBottom, ln.y + (ln.fontSize || 10) * 1.2);
    }
    if (bodyBottom > footerTopPx) footerTopPx = bodyBottom;
  }

  return {
    blocks,
    isTwoCol,
    colCount: maxPageCols,
    inReferences,
    pageMeta: {
      pageNum,
      runningHeader: runningHeader || '',
      runningFooterPage: runningFooterPage || `Trang ${pageNum}`,
      runningFooterText,
      headerBottomPct: headerBottomPx > 0 ? Math.min(pageNum === 1 ? 14 : 9, (headerBottomPx / pageH) * 100) : 0,
      footerTopPct: footerTopPx < Infinity ? Math.max(86, (footerTopPx / pageH) * 100) : 0,
      isTwoCol,
      colCount: maxPageCols
    }
  };
}

/**
 * Full Publication-Grade PDF Mirror Extraction Pipeline v4
 */
/**
 * A paragraph that runs from the bottom of one column (or page) to the top of the next is stored as two blocks (their positions must stay
 * separate for the layout-preserving exports). Link them (`joinNext` on the first) so the translator reads them as ONE paragraph.
 */
export function linkSplitParagraphs(blocks) {
  const END_RE = /[.!?…:;。！？”"')\]]\s*$/;
  // ends in a citation number, "… as shown before [12]": the sentence may well go on
  const CITE_END = /\[\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\]$/;
  const TEXT = ['paragraph', 'heading', 'bullet', 'reference'];
  const skip = new Set(['affiliation', 'note-line', 'caption', 'figure', 'table']);
  // page furniture sits above or below the text without being part of it
  const FURNITURE = new Set(['copyright', 'pagenote', 'info-bar', 'masthead']);
  const col = (x) => x.pdfLayout.colIndex ?? -1;
  const taken = new Set();
  for (let i = 0; i < blocks.length; i++) {
    const a = blocks[i];
    const la = a.pdfLayout;
    if (a.type !== 'paragraph' || typeof a.source !== 'string' || !la || a.source.length < 40 || /^\s*\[\d+\]/.test(a.source)) continue;
    // a footnote mark or a superscript number after the last word does not end the sentence
    const tail = a.source.replace(/[\s*†‡⁰¹²³⁴⁵⁶⁷⁸⁹]+$/, '');
    if (END_RE.test(tail) && !CITE_END.test(tail)) continue;
    // footnotes, running lines and the like: page furniture, or type clearly smaller than this paragraph's
    const aside = (x) => x !== a && (FURNITURE.has(x.type) || (x.type !== 'heading' && x.pdfLayout?.fsPct > 0 && x.pdfLayout.fsPct < (la.fsPct || 0) * 0.92));
    const textIn = (x, page, c) => x.pdfLayout && x.pdfLayout.page === page && col(x) === c && TEXT.includes(x.type) && !aside(x);
    // it must be the last line of text of its column
    if (blocks.some((o) => o !== a && textIn(o, la.page, col(a)) && o.pdfLayout.yPct > la.yPct + 0.5)) continue;
    for (let j = i + 1, seen = 0; j < blocks.length && seen < 8; j++) {
      const b = blocks[j];
      if (aside(b)) continue;
      seen++;
      if (b.type === 'paragraph' && typeof b.source === 'string' && b.pdfLayout) {
        const lb = b.pdfLayout;
        const nextCol = lb.page === la.page && col(b) > col(a) && col(a) >= 0;
        const nextPage = lb.page === la.page + 1;
        // the continuation is the first line of text of its column (figures / footnotes may sit above it)
        const topOfColumn = !blocks.some((o) => o !== b && textIn(o, lb.page, col(b)) && o.pdfLayout.yPct < lb.yPct - 0.5);
        // set in the same size: a running header, a footnote or a DOI line is not the end of a sentence
        const sameSize = !(la.fsPct > 0 && lb.fsPct > 0) || Math.abs(la.fsPct - lb.fsPct) <= lb.fsPct * 0.08;
        if (!taken.has(b.id) && (nextCol || nextPage) && topOfColumn && sameSize && !lb.hasIndent && /^\p{Ll}/u.test(b.source.trim())) {
          a.joinNext = b.id;
          taken.add(b.id);
        }
        break;
      }
      if (!skip.has(b.type) && !FURNITURE.has(b.type)) break;
    }
  }
}

/** Bump whenever extraction improves: older saved documents are re-extracted from their stored PDF on the next translate. */
const INK_BOLD_RATIO = 1.22;
/** Pages read per document (the rest is reported to the user, never dropped silently). Long documents render at a lower scale to keep browser memory in check. */
export const MAX_PDF_PAGES = 150;

// a page footnote whose text layer is damaged (shifted letters, an e-mail without its @): a picture is kept so it can be read again
function pageNoteSuspect(src) {
  const s = String(src || '');
  return /[\\[\]^_`]/.test(s) || /\b[A-Z]{4,}\b/.test(s) || (/\b[\w-]+\.(?:com|vn|edu|org)\b/i.test(s) && !/@|https?:\/\//.test(s)) || (/e-?mail/i.test(s) && !/@/.test(s));
}

/** pdf.js load errors -> messages the user can act on (password, damaged file). */
function friendlyPdfError(err) {
  if (err?.name === 'PasswordException') throw Object.assign(new Error('File PDF này có mật khẩu mở. Hãy bỏ mật khẩu rồi tải lên lại.'), { code: 'PDF_PASSWORD' });
  if (err?.name === 'InvalidPDFException') throw Object.assign(new Error('File PDF bị hỏng hoặc không đọc được (thiếu phần cuối/mục lục). Hãy thử lưu lại bằng trình xem PDF rồi tải lên lại.'), { code: 'PDF_INVALID' });
  throw err;
}

export const EXTRACT_VERSION = 68;

/** The PDF with its Cambria Math text maps rebuilt when the text shows the broken-map signature (Word export), otherwise null. */
async function repairedMathBytes(pdf, arrayBuffer) {
  let doubled = 0;
  for (let p = 1; p <= Math.min(pdf.numPages, MAX_PDF_PAGES) && doubled < 2; p++) {
    const content = await (await pdf.getPage(p)).getTextContent();
    doubled += doubledMathCount(content.items.map((it) => it.str).join(''));
  }
  if (doubled < 2) return null;
  await loadScript('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js');
  return repairMathTextMap(new Uint8Array(arrayBuffer.slice(0)), window.PDFLib);
}

// pdf.js forgets a page's drawing list and its decoded pictures as soon as a drawing for print ends, so every further drawing of that page
// (the sharp re-render of each of its figures) read and decoded them all over again: about 5 s each time on a scanned page. pdf.js only
// forgets when none of the page's lists is unfinished, so an empty unfinished entry keeps everything until releasePage() takes it out.
const KEPT_PARSED = 'ppp-kept';
function keepPageParsed(page) {
  page._intentStates?.set(KEPT_PARSED, { renderTasks: new Set(), operatorList: { lastChunk: false } });
}

// A page's canvas and decoded pictures are given back as soon as it has been read: a long PDF otherwise holds on to
// about a gigabyte, more than a phone or a 4 GB computer lets one tab have.
function releasePage(page, canvas) {
  canvas.width = canvas.height = 0;
  page._intentStates?.delete(KEPT_PARSED);
  try { page.cleanup(); } catch { /* still drawing: destroy() frees it */ }
}

/** A file above this size is not copied for reading ahead: every copy holds the whole of it. */
const MAX_COPIED_BYTES = 100 * 1024 * 1024;

export async function extractPdfWithVisualLayout(file, onProgress = null, options = {}) {
  const readers = []; // their copies of the document are closed however the reading ends
  try {
    return await readVisualLayout(file, onProgress, options, readers);
  } finally {
    for (const reader of readers) reader.close();
  }
}

async function readVisualLayout(file, onProgress, options, readers) {
  const pdfjs = await ensurePdfJs();
  if (!pdfjs) throw new Error('Không thể tải thư viện PDF.js.');

  const arrayBuffer = await file.arrayBuffer();
  // Clone bytes before passing to PDF.js worker so the original arrayBuffer remains intact for cloud/IndexedDB storage!
  const openPdf = (data) => pdfjs.getDocument({ isEvalSupported:false, data, fontExtraProperties: true, cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/', cMapPacked: true, standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/' }).promise;
  let pdf = await openPdf(new Uint8Array(arrayBuffer.slice(0))).catch(friendlyPdfError);
  // Word writes a broken text map for Cambria Math: rebuild it before anything reads the text (math-tounicode.mjs)
  const repaired = await repairedMathBytes(pdf, arrayBuffer).catch((err) => {
    console.warn('Math font repair skipped:', err);
    return null;
  });
  if (repaired) {
    await pdf.destroy();
    pdf = await openPdf(repaired.slice(0)); // pdf.js takes the buffer over, and copies may be opened later
  }
  const maxPages = Math.min(pdf.numPages, MAX_PDF_PAGES);
  const RENDER_SCALE = pdf.numPages > 80 ? 1.25 : pdf.numPages > 15 ? 1.5 : 1.75;
  const fontShiftMemo = new Map(); // per document: font name -> character evidence for shifted-glyph fonts

  // opens and draws one page, with the document or with a copy of it (page-pool.mjs)
  const drawPageOf = async (source, p) => {
    const page = await source.getPage(p);
    keepPageParsed(page);
    const pageText = await page.getTextContent();
    // text printed sideways on this page (a landscape table on a portrait page): look at the page from the side so its lines are read at all
    const sideways = detectSidewaysText(pageText.items, page.getViewport({ scale: RENDER_SCALE }));
    const viewport = page.getViewport({ scale: RENDER_SCALE, rotation: ((page.rotate || 0) + sideways) % 360 });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const drawn = await drawPage(page, ctx, viewport);
    return { source, page, pageText, sideways, viewport, canvas, ctx, drawn };
  };
  const bytes = repaired || new Uint8Array(arrayBuffer);
  const reader = drawAhead({
    pdf,
    draw: drawPageOf,
    openCopy: () => openPdf(bytes.slice(0)),
    lastPage: maxPages,
    workers: bytes.length <= MAX_COPIED_BYTES ? (options.pageWorkers ?? pageWorkerCount()) : 0,
    slowMs: options.slowPageMs
  });
  readers.push(reader);

  const pages = [];
  const allBlocks = [];
  const docTag = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}`;
  let maxDocCols = 1;
  let inRefs = false;
  const fontFamilyTally = new Map();
  let serifChars = 0;
  let sansChars = 0;
  const bands = {};
  let aiPages = 0;
  let tableAiCount = 0;
  let scannedPages = 0; // pages with ink but no text layer (a scan): nothing there for the translator to read
  let legacyEncoding = null;
  let legacyRepairedCount = 0;
  let garbledPages = 0;
  let mathClustersGuarded = 0;
  let renderedCount = 0;

  for (let p = 1; p <= maxPages; p++) {
    if (onProgress) onProgress(p, maxPages);
    const { source, page, pageText, sideways, viewport, canvas, ctx, drawn } = await reader.take(p);

    const pagePixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    whitenPaperBackground(pagePixels, canvas.width, canvas.height);
    const [textContent, imageRegions] = await Promise.all([
      Promise.resolve(pageText),
      extractImageRegions(page, viewport, drawn)
    ]);

    // Text the page never shows (drawn wholly outside its clip): some files draw a line several times over, each copy cut
    // to its own patch, and every copy would be read
    if (drawn?.lastChunk) {
      const fontOf = (name) => { try { return page.commonObjs.has(name) ? page.commonObjs.get(name) : null; } catch { return null; } };
      const hidden = clippedAwayItems(drawn, textContent.items, page.view, fontOf, pdfjs.OPS);
      if (hidden.size) textContent.items = textContent.items.filter((_, i) => !hidden.has(i));
    }

    // Maths symbols the font names but gives no text for: read them by name first, so the blank repairs below leave them alone
    repairMathsGlyphs(textContent.items, (fontName, slot) => {
      try {
        const font = page.commonObjs.has(fontName) ? page.commonObjs.get(fontName) : null;
        return font?.differences?.[slot] || font?.defaultEncoding?.[slot] || null;
      } catch {
        return null;
      }
    });

    // Some PDFs map their space glyph to U+0000 (the text then reads "Nguyễn Thị Tố"): treat it as a space
    for (const it of textContent.items || []) if (typeof it.str === 'string' && it.str.includes(' ')) it.str = it.str.replace(/ /g, ' ');

    // Hard-PDF Shield 0: Normalize disguised space glyphs (U+FFFD between words) & +29 Adobe shifted-CID subset fonts
    // a copy names the fonts its own way: what adds up over the pages stays under the document's own names
    const ownNames = source === pdf ? null : (await (await pdf.getPage(p)).getTextContent()).items.map((it) => it.fontName);
    withFontNames(textContent.items, ownNames, () => normalizeDisguisedSpaces(textContent.items, fontShiftMemo));
    repairShiftedCidItems(textContent.items);

    // Hard-PDF Shield 1: Repair legacy Vietnamese fonts (TCVN3 .VnTime / VNI-Times) -> Unicode before layout
    const legacyRep = repairLegacyPdfItems(textContent.items, textContent.styles, page);
    if (legacyRep.repairedCount > 0) {
      legacyRepairedCount += legacyRep.repairedCount;
      legacyEncoding = legacyEncoding || legacyRep.encoding;
    }

    // Hard-PDF Shield 2: Scan & Garbled-CMap detection (pages with ink but no/broken text layer)
    renderedCount++;
    let pageNeedsFullOcr = false;
    let scanIsCertain = false; // nonsense text, or one picture over the page (otherwise only a page with nothing else on it is read)
    {
      let textChars = 0;
      const rawPieces = [];
      for (const item of textContent.items || []) {
        const st = (item.str || '').trim();
        textChars += st.length;
        if (st) rawPieces.push(st);
      }
      const inked = () => {
        let ink = 0;
        let sampled = 0;
        for (let i = 0; i < pagePixels.length; i += 4 * 17) {
          sampled++;
          if (pagePixels[i] < 200 || pagePixels[i + 1] < 200 || pagePixels[i + 2] < 200) ink++;
        }
        return sampled > 0 && ink / sampled > 0.02;
      };
      const garbled = computeGarbledScore(rawPieces.join(' '));
      if (garbled.isGarbled) {
        garbledPages++;
        pageNeedsFullOcr = true;
        scanIsCertain = true;
      } else if (textChars < 25) {
        if (inked()) {
          scannedPages++;
          pageNeedsFullOcr = true;
          scanIsCertain = Boolean(imageRegions.fullPage);
        }
      } else if (textChars < SCAN_STAMP_MAX_CHARS && imageRegions.fullPage && textOnlyInMargins(textContent.items, viewport) && inked()) {
        // a scan that only carries a stamp ("NII-Electronic Library Service", a DOI link): nothing on it would be translated
        scannedPages++;
        pageNeedsFullOcr = true;
        scanIsCertain = true;
      }
    }

    // Tally document-wide dominant font style (Serif vs Sans)
    for (const item of textContent.items || []) {
      if (!item.str || item.str.trim().length < 2) continue;
      const fm = resolveRealFontMeta(page, item, textContent.styles?.[item.fontName] || {});
      if (fm.family) fontFamilyTally.set(fm.family, (fontFamilyTally.get(fm.family) || 0) + item.str.length);
      if (fm.isSerif) serifChars += item.str.length;
      else sansChars += item.str.length;
    }

    // layout AI boxes for this page (null when the AI is off / unavailable / failed)
    let aiLayout = null;
    if (options && typeof options.layoutProvider === 'function') {
      try {
        aiLayout = await options.layoutProvider(canvas, p);
        if (aiLayout) aiPages++;
      } catch {
        aiLayout = null;
      }
    }
    const { blocks, isTwoCol, colCount, inReferences, pageMeta } = extractPageSemanticMirror(
      page,
      textContent,
      viewport,
      p,
      canvas,
      pagePixels,
      imageRegions,
      inRefs,
      docTag,
      maxPages,
      aiLayout
    );
    inRefs = inReferences;
    if ((colCount || (isTwoCol ? 2 : 1)) > maxDocCols) {
      maxDocCols = colCount || (isTwoCol ? 2 : 1);
    }

    bands[p] = { top: bandDataUrl(canvas, 0, BAND_TOP_PCT), bottom: bandDataUrl(canvas, BAND_BOT_START_PCT, 100) };
    const imageUrl = canvas.toDataURL('image/jpeg', 0.88);
    pages.push({
      pageNum: p,
      width: canvas.width,
      height: canvas.height,
      aspectRatio: canvas.width / canvas.height,
      imageUrl,
      viewRotation: sideways || 0,
      ...pageMeta,
      ...(() => {
        // never let the header strip run into the first body block (e.g. the title) nor the footer strip into the last one
        const ys = blocks.filter((b) => b.pdfLayout && b.type !== 'masthead').map((b) => b.pdfLayout);
        let hb = pageMeta.headerBottomPct;
        if (hb > 0) {
          const firstY = Math.min(100, ...ys.map((l) => l.yPct));
          if (firstY < hb) hb = Math.max(0, firstY - 0.4);
        }
        let ft = pageMeta.footerTopPct;
        if (ft > 0) {
          const lastBottom = Math.max(0, ...ys.filter((l) => l.yPct < ft + 0.5).map((l) => l.yPct + (l.hPct || 0)));
          if (lastBottom > ft) ft = Math.min(100, lastBottom + 0.3);
        }
        return { headerBottomPct: hb, footerTopPct: ft, ...cropRunningStrips(canvas, hb, ft) };
      })()
    });

    // Table AI: regroup each table picture's words by the cells of a table-structure model (a wrapped cell becomes one label)
    if (options && typeof options.tableProvider === 'function') {
      for (const b of blocks) {
        const l = b.pdfLayout;
        if (b.type !== 'figure' || !b.isTableImage || !Array.isArray(b.tableSegs) || !(l?.wPct > 0)) continue;
        try {
          const fx = (l.xPct / 100) * canvas.width;
          const fy = (l.yPct / 100) * canvas.height;
          const org = { x: Math.max(0, Math.floor(fx - 2)), y: Math.max(0, Math.floor(fy - 2)) };
          const rect = {
            x: org.x,
            y: org.y,
            w: Math.min(canvas.width - org.x, Math.ceil((l.wPct / 100) * canvas.width + 4)),
            h: Math.min(canvas.height - org.y, Math.ceil((l.hPct / 100) * canvas.height + 4))
          };
          const cells = await options.tableProvider(canvas, rect);
          const regrouped = cells && regroupTableTexts(b.tableSegs, cells);
          if (regrouped) {
            b.figTexts = regrouped;
            tableAiCount++;
          }
        } catch {
          /* keep the engine's own grouping */
        }
      }
    }
    for (const b of blocks) delete b.tableSegs; // working data only: never stored with the document
    // Hi-res figures: re-render each figure region sharper and scale its label boxes to match
    for (const b of blocks) {
      const l = b.pdfLayout;
      if (b.type !== 'figure' || !b.imageUrl || !(l?.wPct > 0)) continue;
      const hi = await renderFigureHiRes(page, RENDER_SCALE, canvas.width, canvas.height, (l.xPct / 100) * canvas.width, (l.yPct / 100) * canvas.height, (l.wPct / 100) * canvas.width, (l.hPct / 100) * canvas.height, 0, sideways);
      if (!hi) continue;
      const r = hi.ratio;
      b.imageUrl = hi.url;
      b.figScale = Math.round(r * 1000) / 1000;
      if (Array.isArray(b.figTexts)) {
        b.figTexts = b.figTexts.map((t) => ({ ...t, x: Math.round(t.x * r), y: Math.round(t.y * r), w: Math.round(t.w * r), h: Math.round(t.h * r), fs: Math.round((t.fs || 0) * r * 10) / 10 }));
      }
    }
    // Hard-PDF Shield 2b: a page the text layer cannot give keeps its picture, to be read by OCR during translation
    if (pageNeedsFullOcr && (scanIsCertain || !blocks.some((b) => b.type === 'figure'))) {
      for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].type === 'figure' && blocks[i].pdfLayout.wPct > 80 && blocks[i].pdfLayout.hPct > 80) blocks.splice(i, 1);
      blocks.unshift(pageScanBlock(canvas, p, docTag));
    }
    // Hard-PDF Shield 4: Protect dense clusters of fragmented math symbol lines (matrices, stacked integrals)
    mathClustersGuarded += guardFragmentedMathBlocks(blocks);
    // Compose decomposed letters (a + U+0301 -> á) so Vietnamese/accented text is canonical everywhere (display, search, Word)
    for (const b of blocks) b.source = nfcDeep(typeof b.source === 'string' ? fixUrlBreaks(b.source) : b.source);
    allBlocks.push(...blocks);
    releasePage(page, canvas);
  }
  const pageCount = pdf.numPages;
  reader.close();
  await pdf.destroy();

  // Cross-page running header / footer detection (catches furniture the per-page rules missed)
  const furniture = detectRunningFurniture(allBlocks, pages.length);
  if (furniture.removeIds.size > 0) {
    for (const pg of pages) {
      const f = furniture.perPage.get(pg.pageNum);
      if (!f) continue;
      const hb = Math.max(pg.headerBottomPct || 0, f.headerBottomPct || 0);
      const ft = [pg.footerTopPct, f.footerTopPct].filter((v) => v > 0).reduce((m, v) => Math.min(m, v), 100);
      const bd = bands[pg.pageNum];
      if (hb > 0 && bd) {
        pg.headerBottomPct = hb;
        pg.headerStripUrl = await cropFromBand(bd.top, 0, BAND_TOP_PCT, 0, hb);
        if (f.headerText && !pg.runningHeader) pg.runningHeader = f.headerText;
      }
      if (ft < 100 && bd) {
        pg.footerTopPct = ft;
        pg.footerStripUrl = await cropFromBand(bd.bottom, BAND_BOT_START_PCT, 100 - BAND_BOT_START_PCT, ft, 100);
        if (f.footerText && !pg.runningFooterText) pg.runningFooterText = f.footerText.replace(/(^|\s)\d+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
      }
    }
    for (let i = allBlocks.length - 1; i >= 0; i--) if (furniture.removeIds.has(allBlocks[i].id)) allBlocks.splice(i, 1);
  }
  linkSplitParagraphs(allBlocks);
  const stitchedTables = stitchMultipageTables(allBlocks);

  const docFontStyle = serifChars > sansChars * 1.15 ? 'serif' : 'sans';
  // Dominant REAL font family of the source (e.g. Times New Roman) so the translation keeps the same typeface
  const docFontFamily = [...fontFamilyTally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  // everything that reads the text for layout has run: write the held script letters out
  spellAllMarks(allBlocks);
  spellAllMarks(pages);

  // a plain string (document list, file names): without the script marks of the blocks
  const title = String(
    pickArticleTitle(allBlocks) ||
    allBlocks.find((b) => b.type === 'title')?.source ||
    (file.name || 'Academic_Paper.pdf').replace(/\.pdf$/i, '').replace(/[+_-]+/g, ' ')
  ).replace(/[_^]\{([^{}\s]{1,4})\}/g, '$1');

  const sourceType = maxDocCols >= 3 ? 'pdf-multicol' : maxDocCols === 2 ? 'pdf-2col' : 'pdf';
  const layoutLabel = maxDocCols >= 2 ? `${maxDocCols}-column` : 'single-column';

  return {
    title,
    sourceType,
    sourceMeta: {
      extractVersion: EXTRACT_VERSION,
      layoutAi: aiPages > 0,
      tableAi: tableAiCount > 0,
      scannedPages,
      scannedRatio: renderedCount ? Math.round((scannedPages / renderedCount) * 100) / 100 : 0,
      garbledPages,
      legacyEncoding,
      legacyRepairedCount,
      stitchedTables,
      mathClustersGuarded,
      fileName: file.name,
      pages: pageCount,
      renderedPages: maxPages,
      layout: layoutLabel,
      maxCols: maxDocCols,
      docFontStyle,
      docFontFamily,
      citationId: `PDF Chuẩn Xuất Bản (${pageCount} trang)`,
      hasVisualPdf: true,
      hasOriginalPdf: true,
      pagesMeta: pages.map((pg) => ({
        pageNum: pg.pageNum,
        viewRotation: pg.viewRotation || 0,
        runningHeader: pg.runningHeader || '',
        runningFooterPage: pg.runningFooterPage || `Trang ${pg.pageNum}`,
        runningFooterText: pg.runningFooterText || '',
        headerBottomPct: pg.headerBottomPct || 0,
        footerTopPct: pg.footerTopPct || 0,
        isTwoCol: Boolean(pg.isTwoCol),
        colCount: pg.colCount || (pg.isTwoCol ? 2 : 1)
      }))
    },
    pdfBytes: arrayBuffer,
    visualPages: pages,
    blocks: allBlocks
  };
}

/**
 * Fast Visual Rehydration from persisted Original PDF binary (MongoDB Atlas / IndexedDB):
 * - Re-renders every exact original PDF page for the Left Pane
 * - Re-crops every figure & journal logo for the Right A4 Mirror Pane directly from saved coordinates!
 */
export async function renderOriginalPdfVisualsFromBuffer(arrayBuffer, doc, onProgress = null, options = {}) {
  const readers = [];
  try {
    return await drawSavedDocument(arrayBuffer, doc, onProgress, options, readers);
  } finally {
    for (const reader of readers) reader.close();
  }
}

async function drawSavedDocument(arrayBuffer, doc, onProgress, options, readers) {
  const pdfjs = await ensurePdfJs();
  if (!pdfjs) throw new Error('Không thể tải thư viện PDF.js.');

  const openPdf = () => pdfjs.getDocument({ isEvalSupported:false, data: new Uint8Array(arrayBuffer.slice(0)), cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/', cMapPacked: true, standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/' }).promise;
  const pdf = await openPdf();
  const maxPages = Math.min(pdf.numPages, MAX_PDF_PAGES);
  const RENDER_SCALE = pdf.numPages > 80 ? 1.25 : pdf.numPages > 15 ? 1.5 : 1.75;

  const savedPagesMeta = new Map(
    (doc?.sourceMeta?.pagesMeta || []).map((pm) => [pm.pageNum, pm])
  );
  const blocksByPage = new Map();
  for (const b of doc?.blocks || []) {
    const p = b.pdfLayout?.page;
    if (!p) continue;
    if (!blocksByPage.has(p)) blocksByPage.set(p, []);
    blocksByPage.get(p).push(b);
  }

  const legacyFurniture = detectRunningFurniture(doc?.blocks || [], pdf.numPages);
  const drawSaved = async (source, p) => {
    const page = await source.getPage(p);
    keepPageParsed(page);
    const savedViewRotation = Number(savedPagesMeta.get(p)?.viewRotation) || 0; // pages that were read from the side keep that view
    const viewport = page.getViewport({ scale: RENDER_SCALE, rotation: ((page.rotate || 0) + savedViewRotation) % 360 });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    await page.render({ intent: 'print', canvasContext: ctx, viewport }).promise;
    return { page, savedViewRotation, canvas, ctx };
  };
  const reader = drawAhead({
    pdf,
    draw: drawSaved,
    openCopy: openPdf,
    lastPage: maxPages,
    workers: arrayBuffer.byteLength <= MAX_COPIED_BYTES ? (options.pageWorkers ?? pageWorkerCount()) : 0,
    slowMs: options.slowPageMs
  });
  readers.push(reader);
  const visualPages = [];
  const assetsMap = new Map();

  for (let p = 1; p <= maxPages; p++) {
    if (onProgress) onProgress(p, maxPages);
    const { page, savedViewRotation, canvas, ctx } = await reader.take(p);

    const pBlocks = blocksByPage.get(p) || [];
    for (const blk of pBlocks) {
      const l = blk.pdfLayout;
      if (!l) continue;
      if (blk.type === 'figure' && l.wPct > 0 && l.hPct > 0) {
        const fx = (l.xPct / 100) * canvas.width;
        const fy = (l.yPct / 100) * canvas.height;
        const fw = (l.wPct / 100) * canvas.width;
        const fh = (l.hPct / 100) * canvas.height;
        // documents extracted with hi-res figures remember their scale (figScale): re-render that sharp again
        const hi = blk.figScale > 1 ? await renderFigureHiRes(page, RENDER_SCALE, canvas.width, canvas.height, fx, fy, fw, fh, blk.figScale, savedViewRotation) : null;
        const cropped = hi ? hi.url : cropCanvasRegion(canvas, fx, fy, fw, fh, 1);
        if (cropped) assetsMap.set(blk.id, { imageUrl: cropped, logoUrl: null });
      } else if (blk.type === 'masthead' && p === 1) {
        let logoUrl = null;
        if (l.logoBoxPct) {
          const lx = (l.logoBoxPct.xPct / 100) * canvas.width;
          const ly = (l.logoBoxPct.yPct / 100) * canvas.height;
          const lw = (l.logoBoxPct.wPct / 100) * canvas.width;
          const lh = (l.logoBoxPct.hPct / 100) * canvas.height;
          logoUrl = cropCanvasRegion(canvas, lx, ly, lw, lh, 4);
        } else {
          // Fallback for pre-update saved PDFs: detect vector/raster publisher logo cleanly in top-right of Page 1
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          const logoBox = findHeaderLogoBounds(
            pixels,
            canvas.width,
            canvas.height,
            14,
            canvas.height * 0.145,
            canvas.width * 0.62,
            canvas.width - 14
          );
          if (logoBox) {
            logoUrl = cropCanvasRegion(canvas, logoBox.x, logoBox.y, logoBox.w, logoBox.h, 5);
          }
        }
        if (logoUrl) assetsMap.set(blk.id, { imageUrl: null, logoUrl });
      }
    }

    const meta = savedPagesMeta.get(p);
    const maxBlkCols = pBlocks.reduce(
      (m, b) => Math.max(m, b.pdfLayout?.pageColCount || b.pdfLayout?.colCount || (b.pdfLayout?.isTwoColPage ? 2 : 1)),
      1
    );
    const colCount = meta?.colCount || (meta?.isTwoCol ? 2 : maxBlkCols);
    const fz = legacyFurniture.perPage.get(p);
    // Documents saved before the strip feature: text lines in the bottom margin are page furniture -> hide them and use the original strip instead
    let footerTopLegacy = 0;
    const hiddenBlockIds = new Set();
    for (const id of legacyFurniture.removeIds) {
      const bb = pBlocks.find((x) => x.id === id);
      if (!bb) continue;
      // header-zone blocks are covered by a header strip, footer-zone blocks by a footer strip: check each zone on its own
      const isHeaderZone = (bb.pdfLayout?.yPct || 0) < 50;
      if (isHeaderZone ? !meta?.headerBottomPct : !meta?.footerTopPct) hiddenBlockIds.add(id);
    }
    if (p > 1 && !meta?.footerTopPct) {
      for (const b of pBlocks) {
        const l = b.pdfLayout;
        if (!l || ['figure', 'table', 'masthead'].includes(b.type)) continue;
        if (l.yPct > 90.5 && (l.hPct || 0) <= 3.2 && typeof b.source === 'string' && b.source.length < 120) {
          hiddenBlockIds.add(b.id);
          footerTopLegacy = footerTopLegacy ? Math.min(footerTopLegacy, l.yPct - 0.8) : l.yPct - 0.8;
        }
      }
    }
    visualPages.push({
      pageNum: p,
      width: canvas.width,
      height: canvas.height,
      aspectRatio: canvas.width / canvas.height,
      imageUrl: canvas.toDataURL('image/jpeg', 0.88),
      runningHeader: meta?.runningHeader || '',
      runningFooterPage: meta?.runningFooterPage || `Trang ${p}`,
      runningFooterText: meta?.runningFooterText || '',
      ...cropRunningStrips(canvas, meta?.headerBottomPct || fz?.headerBottomPct || (meta?.runningHeader ? 7.5 : 0), meta?.footerTopPct || fz?.footerTopPct || footerTopLegacy || (meta?.runningFooterText ? 92 : 0)),
      hiddenBlockIds,
      isTwoCol: colCount >= 2,
      colCount
    });
    releasePage(page, canvas);
  }
  reader.close();
  await pdf.destroy();

  return { visualPages, assetsMap };
}

const BAND_TOP_PCT = 16;
const BAND_BOT_START_PCT = 86;
const FURNITURE_TYPES = new Set(['reference', 'paragraph', 'heading', 'title', 'meta', 'note-line', 'bullet', 'affiliation', 'copyright', 'caption', 'authors']);

/**
 * Cross-page detection of running headers / footers: a short single-line block in the top or bottom margin whose text
 * (digits ignored) and vertical position repeat on several pages is page furniture, wherever it sits (page numbers,
 * journal names, ISSN lines, logos' captions...).
 */
function detectRunningFurniture(blocks, totalPages) {
  const norm = (t) => String(t).toLowerCase().replace(/\d+/g, '#').replace(/[^\p{L}#]+/gu, '');
  const groups = new Map();
  for (const b of blocks || []) {
    const l = b.pdfLayout;
    if (!l || !l.page || !FURNITURE_TYPES.has(b.type) || typeof b.source !== 'string') continue;
    if (b.source.length > 140 || (l.hPct || 0) > 4) continue;
    // "Table 4" / "Figure 2" labels repeat at the top of several pages (digits are ignored below) but are captions, not furniture
    if (/^(?:Table|Tab\.|Figure|Fig\.|Bảng|Hình|表|図)\s*\d/i.test(b.source.trim())) continue;
    const zone = l.yPct < BAND_TOP_PCT && l.page >= 2 ? 'H' : l.yPct > BAND_BOT_START_PCT ? 'F' : null;
    if (!zone) continue;
    const n = norm(b.source);
    if (!n) continue;
    const key = zone + '|' + n;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  const need = totalPages <= 4 ? 2 : 3;
  const removeIds = new Set();
  const perPage = new Map();
  const slot = (pg) => {
    if (!perPage.has(pg)) perPage.set(pg, { hBottom: 0, fTop: 100, texts: { H: [], F: [] } });
    return perPage.get(pg);
  };
  const repeated = [];
  for (const [key, list] of groups) {
    const ys = list.map((b) => b.pdfLayout.yPct).sort((a, b) => a - b);
    const med = ys[Math.floor(ys.length / 2)];
    const same = list.filter((b) => Math.abs(b.pdfLayout.yPct - med) <= 1.6);
    if (new Set(same.map((b) => b.pdfLayout.page)).size < need) continue;
    repeated.push({ zone: key[0], med, same });
  }
  // Where the text of the pages with running text begins: a running head sits above it. A repeated line set right there is content,
  // such as the title printed again on the cover and approval pages of a thesis.
  const repeatedIds = new Set(repeated.flatMap((r) => r.same.map((b) => b.id)));
  const bodyPages = new Set((blocks || []).filter((b) => b.pdfLayout?.page && typeof b.source === 'string' && b.source.length >= 200).map((b) => b.pdfLayout.page));
  const topOf = new Map();
  for (const b of blocks || []) {
    const l = b.pdfLayout;
    if (l?.page && bodyPages.has(l.page) && !repeatedIds.has(b.id)) topOf.set(l.page, Math.min(topOf.get(l.page) ?? 100, l.yPct));
  }
  const tops = [...topOf.values()].sort((a, b) => a - b);
  const textTop = tops.length ? tops[Math.floor(tops.length / 2)] : 100;
  for (const { zone, med, same } of repeated) {
    if (zone === 'H' && med > textTop - 0.5) continue;
    for (const b of same) {
      removeIds.add(b.id);
      const sl = slot(b.pdfLayout.page);
      if (zone === 'H') sl.hBottom = Math.max(sl.hBottom, b.pdfLayout.yPct + (b.pdfLayout.hPct || 1.2));
      else sl.fTop = Math.min(sl.fTop, b.pdfLayout.yPct);
      sl.texts[zone].push(b.source.trim());
    }
  }
  // Turn text extents into strip bounds that never touch the remaining body blocks of that page
  const result = new Map();
  for (const [pg, sl] of perPage) {
    const body = (blocks || []).filter((b) => b.pdfLayout?.page === pg && !removeIds.has(b.id) && b.pdfLayout);
    let headerBottomPct = 0;
    let footerTopPct = 0;
    if (sl.hBottom > 0) {
      const nextBody = Math.min(100, ...body.filter((b) => b.pdfLayout.yPct >= sl.hBottom - 0.5).map((b) => b.pdfLayout.yPct));
      headerBottomPct = Math.min(BAND_TOP_PCT, sl.hBottom + 2, Math.max(sl.hBottom + 0.3, nextBody - 0.2));
    }
    if (sl.fTop < 100) {
      const prevBodyBottom = Math.max(0, ...body.filter((b) => b.pdfLayout.yPct + (b.pdfLayout.hPct || 0) <= sl.fTop + 0.5).map((b) => b.pdfLayout.yPct + (b.pdfLayout.hPct || 0)));
      footerTopPct = Math.max(BAND_BOT_START_PCT, sl.fTop - 2, Math.min(sl.fTop - 0.3, prevBodyBottom + 0.2));
    }
    result.set(pg, { headerBottomPct, footerTopPct, headerText: sl.texts.H.join('  '), footerText: sl.texts.F.join('  ') });
  }
  return { removeIds, perPage: result };
}

function bandDataUrl(canvas, y0Pct, y1Pct) {
  const y0 = Math.floor((y0Pct / 100) * canvas.height);
  const h = Math.max(8, Math.ceil(((y1Pct - y0Pct) / 100) * canvas.height));
  const off = document.createElement('canvas');
  off.width = canvas.width;
  off.height = h;
  off.getContext('2d').drawImage(canvas, 0, y0, canvas.width, h, 0, 0, canvas.width, h);
  return takeImage(off, 'image/jpeg', 0.92);
}

async function cropFromBand(url, bandStartPct, bandSpanPct, fromPct, toPct) {
  if (!url || toPct - fromPct < 0.4) return null;
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = url;
  });
  const sy = Math.max(0, ((fromPct - bandStartPct) / bandSpanPct) * img.height);
  const sh = Math.min(img.height - sy, ((toPct - fromPct) / bandSpanPct) * img.height);
  if (sh < 8) return null;
  const off = document.createElement('canvas');
  off.width = img.width;
  off.height = Math.round(sh);
  off.getContext('2d').drawImage(img, 0, sy, img.width, sh, 0, 0, img.width, off.height);
  return takeImage(off, 'image/jpeg', 0.92);
}

/** Crops the untouched running header / footer bands of a page so they can be shown exactly as in the original. */
function cropRunningStrips(canvas, headerBottomPct, footerTopPct) {
  const out = {};
  if (headerBottomPct > 0) {
    const h = (headerBottomPct / 100) * canvas.height;
    out.headerStripUrl = cropCanvasRegion(canvas, 0, 0, canvas.width, h, 1);
  }
  if (footerTopPct > 0) {
    const y = (footerTopPct / 100) * canvas.height;
    out.footerStripUrl = cropCanvasRegion(canvas, 0, y, canvas.width, canvas.height - y, 1);
  }
  return out;
}

export function fitOverlayText() {
  // No-op kept for backward import compatibility — reflowable A4 sheets never clip or shrink text!
}
