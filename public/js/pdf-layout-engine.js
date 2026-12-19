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

function cropCanvasRegion(sourceCanvas, x, y, w, h, pad = 4) {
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
  return off.toDataURL('image/png');
}

/* ==========================================================================
   1. RASTER IMAGE & FORM XOBJECT REGION EXTRACTION
   ========================================================================== */
async function extractImageRegions(page, viewport) {
  const raw = [];
  const OPS = window.pdfjsLib?.OPS;
  const Util = window.pdfjsLib?.Util;
  if (!OPS || !Util) return raw;

  try {
    const opList = await page.getOperatorList();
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
        if (w >= 26 && h >= 22 && !isFullPageBg) {
          raw.push({ x, y, right, bottom, w, h });
        }
      }
    }
  } catch {
    // ignore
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
  return merged;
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
    for (let x = startX; x <= endX; x += stepX) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 165) dark++;
    }
    if (dark / samples >= 0.5) return true;
  }
  return false;
}

function sampleBgSaturation(pagePixels, canvasW, canvasH, x, y, w, h) {
  const cx = Math.max(0, Math.min(canvasW - 1, Math.round(x + w * 0.5)));
  const cy = Math.max(0, Math.min(canvasH - 1, Math.round(y + 2)));
  const idx = (cy * canvasW + cx) * 4;
  const r = pagePixels[idx], g = pagePixels[idx + 1], b = pagePixels[idx + 2];
  return Math.max(r, g, b) - Math.min(r, g, b);
}

/**
 * Finds exact gridline positions (row Y lines & column X lines) inside a bordered table bounding box
 * so we reconstruct a 100% REAL native HTML <table> instead of floating boxes!
 */
function detectTableGrid(pagePixels, canvasW, canvasH, region) {
  // Scan full page width horizontally so short rightmost cells never miss the table's right border
  const scanX0 = 14;
  const scanX1 = canvasW - 15;
  const y0 = Math.max(0, Math.floor(region.y - 26));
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

/* ==========================================================================
   3. EMBEDDED FONT DESCRIPTOR EXTRACTION
   ========================================================================== */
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
      /italic|oblique|slant|ti\d|sl\d|[-_,]i\b|[-_,]it\b|[-_,]bi\b|bolditalic/i.test(realName)
  );
  const isMono = /courier|mono|consolas|cmtt|code|inconsolata/i.test(`${realName} ${styleFamily}`);
  const explicitlySans =
    /sans-serif/i.test(styleFamily) ||
    /calibri|arial|helvetica|segoe|tahoma|verdana|roboto|inter|carlito|open\s?sans|lato|cmss|aptos|candara|corbel|trebuchet|dejavu\s?sans|liberation\s?sans|noto\s?sans|myriad|frutiger/i.test(realName);
  const explicitlySerif =
    /\bserif\b/i.test(styleFamily) && !/sans-serif/i.test(styleFamily) ||
    /times|cambria|georgia|garamond|palatino|charter|cmr|computer\s?modern|nimbus\s?rom|mincho|baskerville|book\s?antiqua/i.test(realName);

  const isSerif = !isMono && explicitlySerif && !explicitlySans;
  return { isBold, isItalic, isMono, isSerif };
}

/* ==========================================================================
   4. SEMANTIC + VISUAL PAGE EXTRACTION (Publication Mirror)
   ========================================================================== */
const BULLET_GLYPH_RE = /^[•●▪▫◦‣⁃■□▸▹►◆◇]$/;
const BULLET_LINE_RE = /^([•●▪▫◦‣⁃■□▸▹►◆◇]|[-–—*]\s+|\([a-z0-9]+\)\s+)/;
const REF_TAG_ONLY_RE = /^\[\d{1,3}\]$/;
const REF_HEADING_RE = /^(\d+(\.\d+)*\.?\s*)?(References|Bibliography|Works\s+Cited|Reference\s+List|Tài\s+liệu\s+tham\s+khảo|参\s*考\s*文\s*献)\s*$/i;
const REF_START_RE = /^(\[\d{1,3}\]\s+|\d{1,3}\.\s+[A-ZÀ-Ỹ]|[A-ZÀ-Ỹ][A-Za-zÀ-ỹ'’\-]+,\s+[A-Z]\.)/;
const FIG_CAPTION_RE = /^(Figure|Fig\.|Chart|Diagram|图\s*\d+|Hình)\s*\d*[.:：]?/i;
const TABLE_CAPTION_RE = /^(Table|表\s*\d+|Bảng)\s*\d*[.:：]?/i;

function extractPageSemanticMirror(page, textContent, viewport, pageNum, canvas, pagePixels, imageRegions, initialInRefs, docTag = '') {
  const pageW = Math.round(viewport.width);
  const pageH = Math.round(viewport.height);
  const midX = pageW / 2;
  const styles = textContent.styles || {};

  // Separate Page 1 header logo (top 16%, e.g. JWEEP, Hans 汉斯, IEEE, MDPI) from body figures/charts
  let headerLogoUrl = null;
  let headerLogoBox = null;
  const bodyFigureRegions = [];
  for (const reg of imageRegions) {
    if (pageNum === 1 && reg.y < pageH * 0.16 && reg.bottom < pageH * 0.22 && reg.w < pageW * 0.45 && reg.x > pageW * 0.48) {
      headerLogoUrl = cropCanvasRegion(canvas, reg.x, reg.y, reg.w, reg.h, 4);
      headerLogoBox = { x: reg.x, y: reg.y, w: reg.w, h: reg.h };
    } else {
      bodyFigureRegions.push(reg);
    }
  }

  // Unconditionally detect pure vector publisher logos in Page 1 top-right header (e.g. "Hans 汉斯", "JWEEP")
  if (pageNum === 1 && !headerLogoUrl) {
    // Find rightmost edge of left-side masthead text so we never accidentally clip masthead text into the logo
    let leftMastheadRight = pageW * 0.58;
    for (const item of textContent.items || []) {
      if (!item.str || !item.str.trim()) continue;
      const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
      const fs = Math.max(7, Math.hypot(tx[0], tx[1]));
      const ix = tx[4];
      const iy = tx[5] - fs * 0.88;
      const iw = Math.max(2, (item.width || 0) * viewport.scale);
      if (iy >= 8 && iy < pageH * 0.145 && ix < pageW * 0.56) {
        leftMastheadRight = Math.max(leftMastheadRight, Math.min(pageW * 0.68, ix + iw));
      }
    }
    const logoBox = findHeaderLogoBounds(
      pagePixels,
      pageW,
      pageH,
      14,
      pageH * 0.145,
      Math.max(pageW * 0.62, leftMastheadRight + 12),
      pageW - 14
    );
    if (logoBox) {
      headerLogoUrl = cropCanvasRegion(canvas, logoBox.x, logoBox.y, logoBox.w, logoBox.h, 5);
      headerLogoBox = { x: logoBox.x, y: logoBox.y, w: logoBox.w, h: logoBox.h };
    }
  }

  // Extract raw text spans, excluding spans inside embedded raster images/logos
  const rawItems = [];
  for (const item of textContent.items || []) {
    if (!item.str || !item.str.trim()) continue;
    const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontSize = Math.max(7, Math.hypot(tx[0], tx[1]));
    const width = Math.max(2, (item.width || 0) * viewport.scale);
    const height = Math.max(fontSize * 1.18, (item.height || 0) * viewport.scale);
    const x = tx[4];
    const y = tx[5] - fontSize * 0.88;
    if (y < -10 || y > pageH + 10 || x < -10 || x > pageW + 10) continue;

    const cx = x + width * 0.5;
    const cy = y + height * 0.5;
    if (isPointInRegions(cx, cy, imageRegions, 4)) continue;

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
    if (pageNum === 1 && x > pageW * 0.66 && y < pageH * 0.145) {
      continue;
    }

    const sanitizedStr = item.str.replace(/[\u00AD\u200B\uFEFF]/g, '').replace(/\uFFFD/g, '-');
    const trimmed = sanitizedStr.trim();
    if (!trimmed) continue;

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
      ...fontMeta
    });
  }

  // Step 1: Assemble horizontal line segments (respecting vertical table gridlines & inline superscripts!)
  const SUP_TOKEN_RE = /^[\d,\s✉*†‡]+$/;
  const sorted = [...rawItems].sort((a, b) => {
    const aSup = SUP_TOKEN_RE.test(a.str.trim()) && a.fontSize < 13.5 ? 1 : 0;
    const bSup = SUP_TOKEN_RE.test(b.str.trim()) && b.fontSize < 13.5 ? 1 : 0;
    // Process normal body spans before tiny superscripts on the same visual band so superscripts attach inline
    if (Math.abs(a.y - b.y) <= 10 && aSup !== bSup) return aSup - bSup;
    return a.y - b.y || a.x - b.x;
  });
  const lines = [];

  for (const item of sorted) {
    const isTinySup = SUP_TOKEN_RE.test(item.str.trim()) && item.width < 46;
    let matchedLine = null;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 22); i--) {
      const ln = lines[i];
      const yTol =
        isTinySup && item.fontSize < ln.fontSize * 0.88
          ? Math.max(8, ln.fontSize * 0.72)
          : Math.max(4.5, Math.min(item.fontSize, ln.fontSize) * 0.52);
      if (Math.abs(item.y - ln.y) > yTol) continue;

      if (isTinySup && item.fontSize < ln.fontSize * 0.88) {
        if (item.x >= ln.x - 6 && item.x <= ln.right + 18) {
          matchedLine = ln;
          break;
        }
        continue;
      }

      const horizGap = item.x - ln.right;
      const maxGap = ln.startsWithRefTagOnly
        ? Math.max(item.fontSize * 4.5, 56)
        : ln.startsWithBulletGlyphOnly
          ? Math.max(item.fontSize * 3.4, 42)
          : Math.max(item.fontSize * 1.35, 16);

      if (horizGap >= -item.fontSize * 0.65 && horizGap <= maxGap) {
        if (
          horizGap > 2 &&
          hasVerticalBorderBetween(pagePixels, pageW, pageH, ln.right, item.x, Math.min(ln.y, item.y), Math.max(ln.bottom, item.bottom))
        ) {
          continue;
        }
        matchedLine = ln;
        break;
      }
    }

    if (matchedLine) {
      matchedLine.items.push(item);
      if (matchedLine.startsWithBulletGlyphOnly && !isTinySup) {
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
      if (!isTinySup) {
        matchedLine.y = Math.min(matchedLine.y, item.y);
        matchedLine.fontSizeSum += item.fontSize * item.str.length;
        matchedLine.boldChars += item.isBold ? item.str.length : 0;
        matchedLine.italicChars += item.isItalic ? item.str.length : 0;
        matchedLine.totalChars += item.str.length;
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
        fontSizeSum: item.fontSize * item.str.length,
        isSerif: item.isSerif,
        isMono: item.isMono,
        boldChars: item.isBold ? item.str.length : 0,
        italicChars: item.isItalic ? item.str.length : 0,
        totalChars: item.str.length
      });
    }
  }

  // Assemble each line's items strictly left-to-right (so inline superscripts land right beside each author name!)
  for (const ln of lines) {
    ln.items.sort((a, b) => a.x - b.x);
    let built = '';
    let prevIt = null;
    for (const it of ln.items) {
      if (!prevIt) {
        built = it.str;
      } else {
        const prevIsBullet = prevIt.isBulletGlyph;
        const prevIsRef = prevIt.isRefTagOnly;
        const curIsSup = SUP_TOKEN_RE.test(it.str.trim()) && it.fontSize < ln.fontSize * 0.88;
        const prevIsSup = SUP_TOKEN_RE.test(prevIt.str.trim()) && prevIt.fontSize < ln.fontSize * 0.88;
        const gap = it.x - prevIt.right;
        const needSpace =
          prevIsBullet ||
          prevIsRef ||
          (!curIsSup &&
            !built.endsWith(' ') &&
            !built.endsWith('-') &&
            !it.str.startsWith(' ') &&
            !it.str.startsWith(',') &&
            (prevIsSup || gap > Math.min(it.fontSize, prevIt.fontSize) * 0.14));
        built += (needSpace ? ' ' : '') + it.str;
      }
      prevIt = it;
    }
    ln.text = built.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
    ln.fontSize = ln.fontSizeSum / Math.max(1, ln.totalChars);
    ln.width = Math.max(4, ln.right - ln.x);
    ln.height = Math.max(ln.fontSize * 1.15, ln.bottom - ln.y);
    ln.isBold = ln.boldChars / Math.max(1, ln.totalChars) > 0.55;
    ln.isItalic = ln.italicChars / Math.max(1, ln.totalChars) > 0.58;
    ln.isBulletStart = BULLET_LINE_RE.test(ln.text);
    ln.hasLeftBorder = hasVerticalBorderBetween(pagePixels, pageW, pageH, ln.x - 18, ln.x - 1, ln.y, ln.bottom);
    ln.hasRightBorder = hasVerticalBorderBetween(pagePixels, pageW, pageH, ln.right + 1, ln.right + 28, ln.y, ln.bottom);
    ln.isTableCellLine = ln.hasLeftBorder || ln.hasRightBorder;
    ln.bgSat = sampleBgSaturation(pagePixels, pageW, pageH, ln.x, ln.y, ln.width, ln.height);
  }

  // Drop any stray micro-fragment superscript lines that couldn't attach (e.g. isolated "2,")
  for (let i = lines.length - 1; i >= 0; i--) {
    const ln = lines[i];
    if (SUP_TOKEN_RE.test(ln.text) && ln.text.length <= 5 && !ln.isTableCellLine && ln.y < pageH * 0.45) {
      lines.splice(i, 1);
    }
  }

  // Step 2: Detect pure vector figures above `Figure X.` captions (e.g. Page 3 blue flowchart!)
  const figCaptions = lines.filter((ln) => FIG_CAPTION_RE.test(ln.text));
  for (const cap of figCaptions) {
    const hasRasterAbove = bodyFigureRegions.some(
      (r) => r.bottom <= cap.y + 12 && cap.y - r.bottom < pageH * 0.28
    );
    if (hasRasterAbove) continue;

    // Find bottom of last normal (non-diagram) left-aligned prose/heading line above this Figure caption
    let proseBottomAbove = pageH * 0.08;
    for (const ln of lines) {
      if (ln.y >= cap.y - 8 || ln.y <= pageH * 0.08) continue;
      const isDiagramNode = (ln.bgSat >= 14 && ln.width < pageW * 0.68) || (ln.x > pageW * 0.22 && ln.width < pageW * 0.55);
      if (!isDiagramNode && (ln.x < pageW * 0.24 || ln.width > pageW * 0.55) && ln.bottom > proseBottomAbove) {
        proseBottomAbove = ln.bottom;
      }
    }

    const vecBox = findVectorArtworkBounds(pagePixels, pageW, pageH, proseBottomAbove + 8, cap.y - 8);
    if (vecBox && vecBox.w >= 80 && vecBox.h >= 45) {
      bodyFigureRegions.push(vecBox);
    }
  }

  // Filter out any lines sitting inside detected vector figures (e.g., Phase 1..4 inside Figure 1)
  const cleanLines = lines.filter((ln) => {
    const cx = ln.x + ln.width * 0.5;
    const cy = ln.y + ln.height * 0.5;
    if (isPointInRegions(cx, cy, bodyFigureRegions, 4)) return false;
    if (!ln.isTableCellLine && ln.bgSat >= 18 && ln.width < pageW * 0.62 && ln.y > pageH * 0.14) return false;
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

  for (const grp of tableGroups) {
    const { rowLines, colLines } = detectTableGrid(pagePixels, pageW, pageH, grp);
    if (rowLines.length >= 3 && colLines.length >= 3) {
      const numRows = rowLines.length - 1;
      const numCols = colLines.length - 1;
      const grid = Array.from({ length: numRows }, () => Array.from({ length: numCols }, () => []));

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
          consumedTableLines.add(ln);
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
        nativeTableBlocks.push({
          y: tTop,
          bottom: tBot,
          x: tLeft,
          right: tRight,
          type: 'table',
          source: { headers: matrix[0], rows: matrix.slice(1) }
        });
      }
    }
  }

  // Remaining non-table lines for prose, headings, bullets, captions & references
  const proseLines = cleanLines.filter((ln) => !consumedTableLines.has(ln));

  // Detect 1-column vs 2-column page on prose lines
  const midBodyLines = proseLines.filter((ln) => ln.y > pageH * 0.14 && ln.y < pageH * 0.88 && ln.text.length > 6);
  const crossingCenter = midBodyLines.filter((ln) => ln.x < midX - 18 && ln.right > midX + 18);
  const leftColLines = midBodyLines.filter((ln) => ln.right <= midX + 6);
  const rightColLines = midBodyLines.filter((ln) => ln.x >= midX - 6);
  const isTwoCol =
    leftColLines.length >= 6 &&
    rightColLines.length >= 6 &&
    crossingCenter.length < Math.min(leftColLines.length, rightColLines.length) * 0.35;

  proseLines.sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < proseLines.length; i++) {
    const ln = proseLines[i];
    if (!isTwoCol) { ln.zone = 0; continue; }
    if (ln.width > pageW * 0.52 || (ln.x < midX - 18 && ln.right > midX + 18)) {
      ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
    } else {
      const above = i > 0 ? proseLines[i - 1] : null;
      const isTrailing = above && (above.zone === 0 || above.zone === 3) && ln.y - above.bottom <= above.fontSize * 1.25 && Math.abs(ln.x - above.x) <= 36;
      if (isTrailing) ln.zone = above.zone;
      else if (ln.right < midX + 12) ln.zone = 1;
      else if (ln.x > midX - 12) ln.zone = 2;
      else ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
    }
  }
  proseLines.sort((a, b) => a.zone - b.zone || a.y - b.y || a.x - b.x);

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
  const copyrightLines = [];
  const journalMastheadLines = [];
  const grouped = [];
  let inReferences = Boolean(initialInRefs);

  for (const ln of proseLines) {
    if (!ln.text) continue;

    // Running page header on Pages 2+ (y < 7.5%)
    if (pageNum > 1 && ln.y < pageH * 0.078) {
      runningHeader = runningHeader ? `${runningHeader}  ${ln.text}` : ln.text;
      continue;
    }

    // Running page number footer (Page | 46 .. Page | 54)
    if (ln.y > pageH * 0.915 && /^Page\s*\|\s*\d+/i.test(ln.text)) {
      runningFooterPage = ln.text;
      continue;
    }

    // Page 1 journal masthead (top-left above horizontal bar, y < 13%)
    if (pageNum === 1 && ln.y < pageH * 0.125) {
      journalMastheadLines.push(ln);
      continue;
    }

    // Page 1 Copyright notice at very bottom (y > 88.5%)
    if (pageNum === 1 && ln.y > pageH * 0.885) {
      copyrightLines.push(ln);
      continue;
    }

    if (REF_HEADING_RE.test(ln.text)) {
      inReferences = true;
      grouped.push({ ...ln, firstLineX: ln.x, bodyLeftX: ln.x, lastLineRight: ln.right, isRefHeading: true, isRefEntry: false, lineCount: 1 });
      continue;
    }

    let candidate = null;
    const prev = grouped[grouped.length - 1];

    if (inReferences) {
      if (prev && !prev.isRefHeading) {
        const verticalGap = ln.y - prev.bottom;
        const startsNumberedTag = /^\[\d{1,3}\]\s+/.test(ln.text);
        const isHangingCont =
          !startsNumberedTag &&
          (ln.x > prev.firstLineX + Math.max(8, prev.fontSize * 0.65) ||
            (prev.refTextStartX && Math.abs(ln.x - prev.refTextStartX) <= 14));
        const startsNewRef =
          startsNumberedTag ||
          (REF_START_RE.test(ln.text) && !isHangingCont) ||
          (prev.hadHangingCont && Math.abs(ln.x - prev.firstLineX) <= 10) ||
          (verticalGap > prev.fontSize * 0.72 && /[.?!]$/.test(prev.text)) ||
          ln.zone !== prev.zone;

        if (!startsNewRef && verticalGap >= -prev.fontSize * 0.35 && verticalGap <= prev.fontSize * 1.15) {
          if (isHangingCont) prev.hadHangingCont = true;
          candidate = prev;
        }
      }
    } else if (prev) {
      const isMetaBoundary =
        /^(Corresponding Author|ACCEPTED:|PUBLISHED:|DOI:|Funding:|Conflicts of Interest:|Publisher’s Note:|Publisher's Note:|\|\s*[A-Z]{3,}|收稿日期[:：]|摘\s*要|关\s*键\s*词|——)/i.test(ln.text) ||
        /^(Corresponding Author|ACCEPTED:|Funding:|Conflicts of Interest:|\|\s*[A-Z]{3,}|收稿日期[:：]|摘\s*要|关\s*键\s*词|——)/i.test(prev.text) ||
        (pageNum === 1 && ln.y < pageH * 0.42 && /(大学|学院|研究所|实验室|University|Faculty|Department|Institute)/i.test(ln.text) && !/(大学|学院|研究所|实验室|University|Faculty|Department|Institute)/i.test(prev.text)) ||
        (ln.isItalic && /^\d+\s*[A-Z]/.test(ln.text)) ||
        (prev.isItalic && /^\d+\s*[A-Z]/.test(prev.text) && ln.isItalic && /^\d+\s*[A-Z]/.test(ln.text));

      const isNumberedHeadingLine = (lineObj) =>
        (lineObj.isBold && /^(\d+(\.\d+)*\.?\s+[A-Z]|Appendix)/i.test(lineObj.text)) ||
        ((lineObj.isBold || lineObj.isItalic) && /^\d+\.\d+(?:\.\d+)*\.?\s+[A-Z]/.test(lineObj.text) && lineObj.text.length < 130);

      const isNewHeadingOrCaption =
        FIG_CAPTION_RE.test(ln.text) ||
        TABLE_CAPTION_RE.test(ln.text) ||
        FIG_CAPTION_RE.test(prev.text) ||
        TABLE_CAPTION_RE.test(prev.text) ||
        isNumberedHeadingLine(ln) ||
        isNumberedHeadingLine(prev);

      // Keep same-baseline horizontal info triplets separated (ACCEPTED / PUBLISHED / DOI)
      const sameBaselineSideBySide = Math.abs(ln.y - prev.y) < prev.fontSize * 0.5 && ln.x > prev.right + 12;

      const startsNewBullet = ln.isBulletStart;
      const prevBodyLeft = prev.bodyLeftX ?? prev.x;
      // Only treat a line as centered if BOTH its left AND right edges stop well short of the body margins
      const isTrulyCenteredShortLine =
        ln.right < pageBodyRight - 36 && Math.abs((ln.x + ln.right) / 2 - pageW / 2) <= 28;
      const startsNewIndentedParagraph =
        !prev.isBulletStart &&
        !ln.isBulletStart &&
        !isTrulyCenteredShortLine &&
        ln.x > prevBodyLeft + Math.max(15, prev.fontSize * 0.95);

      // Detect non-indented paragraph breaks where the previous paragraph's last line ended noticeably short with sentence-ending punctuation!
      const prevEndedParagraphShort =
        !isTwoCol &&
        !prev.isBulletStart &&
        !prev.isBold &&
        (prev.lastLineRight || prev.right) < pageBodyRight - Math.max(46, prev.fontSize * 3.1) &&
        /[.?!]["”’)\]]*$/.test(prev.text) &&
        /^[A-ZÀ-Ỹ0-9"“(\[]/.test(ln.text);

      const verticalGap = ln.y - prev.bottom;
      const hasHorizRule =
        verticalGap > 1 &&
        hasHorizontalBorderBetween(pagePixels, pageW, pageH, Math.min(prev.x, ln.x), Math.max(prev.right, ln.right), prev.bottom, ln.y);

      const similarFont = Math.abs(prev.fontSize - ln.fontSize) <= Math.max(2.0, prev.fontSize * 0.16);
      const prevAnchorX = prev.bulletTextStartX || prevBodyLeft;
      const sameLeftOrIndent =
        Math.abs(ln.x - prevAnchorX) <= Math.max(24, prev.fontSize * 1.6) ||
        (prev.lineCount === 1 && !prev.isBulletStart && prev.x > ln.x && prev.x - ln.x <= prev.fontSize * 5.5) ||
        (isTrulyCenteredShortLine && Math.abs((ln.x + ln.right) / 2 - (prev.x + prev.right) / 2) <= 24);

      const midSentenceCont = !prev.isBold && !ln.isBold && !/[.?!:]$/.test(prev.text) && verticalGap <= prev.fontSize * 1.15;
      const styleMatches = prev.isBold === ln.isBold && (prev.isItalic === ln.isItalic || midSentenceCont);

      if (
        !sameBaselineSideBySide &&
        !startsNewBullet &&
        !startsNewIndentedParagraph &&
        !prevEndedParagraphShort &&
        !isMetaBoundary &&
        !isNewHeadingOrCaption &&
        !hasHorizRule &&
        prev.zone === ln.zone &&
        similarFont &&
        styleMatches &&
        verticalGap <= prev.fontSize * (midSentenceCont ? 1.15 : 0.92) &&
        verticalGap >= -prev.fontSize * 0.4 &&
        sameLeftOrIndent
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
      candidate.x = Math.min(candidate.x, ln.x);
      candidate.right = Math.max(candidate.right, ln.right);
      candidate.lastLineRight = ln.right;
      candidate.bottom = Math.max(candidate.bottom, ln.bottom);
      candidate.width = candidate.right - candidate.x;
      candidate.height = candidate.bottom - candidate.y;
      candidate.fontSizeSum = (candidate.fontSizeSum || candidate.fontSize * candidate.totalChars) + ln.fontSizeSum;
      candidate.totalChars += ln.totalChars;
      candidate.fontSize = candidate.fontSizeSum / Math.max(1, candidate.totalChars);
      candidate.lineCount++;
    } else {
      grouped.push({
        ...ln,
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
  if (journalMastheadLines.length > 0 || headerLogoUrl) {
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

  // Cropped high-DPI figures (Charts & Vector Flowcharts — tight clamp so adjacent prose never bleeds in!)
  for (const fig of bodyFigureRegions) {
    let cropY = fig.y;
    let cropBot = fig.bottom;
    for (const pl of proseLines) {
      if (pl.bottom <= fig.y + 12 && pl.bottom > cropY - 4) {
        cropY = Math.max(cropY, pl.bottom + 2);
      }
      if (pl.y >= fig.bottom - 10 && pl.y < cropBot + 4) {
        cropBot = Math.min(cropBot, pl.y - 2);
      }
    }
    const cropH = Math.max(20, cropBot - cropY);
    const dataUrl = cropCanvasRegion(canvas, fig.x, cropY, fig.w, cropH, 1);
    if (dataUrl) {
      pageItems.push({
        sortY: cropY,
        sortZone: 0,
        type: 'figure',
        source: '',
        translated: '',
        imageUrl: dataUrl,
        bbox: { x: fig.x, y: cropY, w: fig.w, h: cropH }
      });
    }
  }

  // Native reconstructed HTML tables
  for (const tbl of nativeTableBlocks) {
    pageItems.push({
      sortY: tbl.y,
      sortZone: 0,
      type: 'table',
      source: tbl.source,
      translated: tbl.source,
      bbox: { x: tbl.x, y: tbl.y, w: tbl.right - tbl.x, h: tbl.bottom - tbl.y }
    });
  }

  // Compute page median body font size so title detection scales accurately at any DPI/scale
  const bodyFontSizes = mergedMetaGrouped
    .filter((g) => g.text.length > 35 && !g.isBold)
    .map((g) => g.fontSize)
    .sort((a, b) => a - b);
  const medianBodySize = bodyFontSizes.length
    ? bodyFontSizes[Math.floor(bodyFontSizes.length / 2)]
    : Math.max(12, viewport.scale * 10);

  // Text blocks (Titles, Tags, Authors, Affiliations, Headings, Paragraphs, Bullets, Captions, References)
  let foundPage1Title = false;
  for (const b of mergedMetaGrouped) {
    const clean = b.text.trim();
    if (clean.length < 2) continue;

    let type = 'paragraph';
    let refNumber = '';
    let sourceText = clean;

    if (
      pageNum === 1 &&
      !foundPage1Title &&
      b.y < pageH * 0.36 &&
      (b.fontSize >= medianBodySize * 1.24 || (b.isBold && b.fontSize >= medianBodySize * 1.14)) &&
      !/^\|\s*[A-Z]{3,}/.test(clean)
    ) {
      type = 'title';
      foundPage1Title = true;
    } else if (
      /^\|\s*[A-Z]{3,}/.test(clean) ||
      /^(RESEARCH ARTICLE|ABSTRACT|KEYWORDS|ARTICLE INFORMATION|摘\s*要|关\s*键\s*词)$/i.test(clean)
    ) {
      type = 'section-tag';
    } else if (b.isInfoBar || /^(ACCEPTED:|收稿日期[:：])/i.test(clean)) {
      type = 'info-bar';
    } else if (pageNum === 1 && foundPage1Title && b.y < pageH * 0.36 && /^——/.test(clean)) {
      type = 'heading';
    } else if (
      pageNum === 1 &&
      foundPage1Title &&
      b.y < pageH * 0.38 &&
      (b.isBold || (clean.length < 48 && !/(大学|学院|研究所|University|Faculty|Department|Institute|收稿日期|摘\s*要)/i.test(clean) && /[,，、]/.test(clean))) &&
      !/Corresponding Author|^\d+\./i.test(clean)
    ) {
      type = 'authors';
    } else if (
      pageNum === 1 &&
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
      const m = clean.match(/^(\[\d{1,3}\])\s+([\s\S]+)$/);
      if (m) {
        refNumber = m[1];
        sourceText = m[2].trim();
      }
    } else if (b.isBulletStart) {
      type = 'bullet';
      sourceText = clean.replace(/^[•●▪▫◦‣⁃■□▸▹►◆◇]\s*/, '').trim();
    } else if ((b.isBold && b.lineCount <= 2 && clean.length < 130) || (b.isItalic && /^\d+\.\d+(?:\.\d+)*\.?\s+[A-Z]/.test(clean) && clean.length < 130)) {
      type = 'heading';
    } else if (/^(Funding:|Conflicts of Interest:|Publisher’s Note:|Publisher's Note:)/i.test(clean)) {
      type = 'note-line';
    }

    const skipTrans = type === 'authors' || type === 'masthead';
    pageItems.push({
      sortY: b.y,
      sortZone: b.zone || 0,
      type,
      refNumber,
      source: sourceText,
      translated: skipTrans ? sourceText : '',
      isBold: b.isBold,
      isItalic: b.isItalic,
      hasIndent: (b.firstLineIndentPx || 0) > 10,
      bbox: { x: b.x, y: b.y, w: b.width, h: b.height }
    });
  }

  // Page 1 Copyright footer
  if (copyrightLines.length > 0) {
    const copyText = copyrightLines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    pageItems.push({
      sortY: pageH,
      sortZone: 99,
      type: 'copyright',
      source: copyText,
      translated: '',
      bbox: { x: 40, y: pageH * 0.89, w: pageW - 80, h: pageH * 0.08 }
    });
  }

  pageItems.sort((a, b) => a.sortZone - b.sortZone || a.sortY - b.sortY);

  const blocks = pageItems.map((it, idx) => ({
    id: makeBlockId(pageNum, idx, docTag),
    type: it.type,
    level: it.type === 'heading' ? 2 : undefined,
    refNumber: it.refNumber || undefined,
    imageUrl: it.imageUrl || undefined,
    logoUrl: it.logoUrl || undefined,
    source: it.source,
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
      isAllCaps: it.type === 'section-tag',
      isTwoColPage: isTwoCol,
      ...(it.logoBoxPct ? { logoBoxPct: it.logoBoxPct } : {})
    }
  }));

  return {
    blocks,
    isTwoCol,
    inReferences,
    pageMeta: {
      pageNum,
      runningHeader: runningHeader || '',
      runningFooterPage: runningFooterPage || `Trang ${pageNum}`,
      isTwoCol
    }
  };
}

/**
 * Full Publication-Grade PDF Mirror Extraction Pipeline v4
 */
export async function extractPdfWithVisualLayout(file, onProgress = null) {
  const pdfjs = await ensurePdfJs();
  if (!pdfjs) throw new Error('Không thể tải thư viện PDF.js.');

  const arrayBuffer = await file.arrayBuffer();
  // Clone bytes before passing to PDF.js worker so the original arrayBuffer remains intact for cloud/IndexedDB storage!
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(arrayBuffer.slice(0)) }).promise;
  const maxPages = Math.min(pdf.numPages, 80);
  const RENDER_SCALE = pdf.numPages > 15 ? 1.5 : 1.75;

  const pages = [];
  const allBlocks = [];
  const docTag = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}`;
  let twoColCount = 0;
  let inRefs = false;
  let serifChars = 0;
  let sansChars = 0;

  for (let p = 1; p <= maxPages; p++) {
    if (onProgress) onProgress(p, maxPages);
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: RENDER_SCALE });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    await page.render({ canvasContext: ctx, viewport }).promise;

    const pagePixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const [textContent, imageRegions] = await Promise.all([
      page.getTextContent(),
      extractImageRegions(page, viewport)
    ]);

    // Tally document-wide dominant font style (Serif vs Sans)
    for (const item of textContent.items || []) {
      if (!item.str || item.str.trim().length < 2) continue;
      const fm = resolveRealFontMeta(page, item, textContent.styles?.[item.fontName] || {});
      if (fm.isSerif) serifChars += item.str.length;
      else sansChars += item.str.length;
    }

    const { blocks, isTwoCol, inReferences, pageMeta } = extractPageSemanticMirror(
      page,
      textContent,
      viewport,
      p,
      canvas,
      pagePixels,
      imageRegions,
      inRefs,
      docTag
    );
    inRefs = inReferences;
    if (isTwoCol) twoColCount++;

    const imageUrl = canvas.toDataURL('image/jpeg', 0.88);
    pages.push({
      pageNum: p,
      width: canvas.width,
      height: canvas.height,
      aspectRatio: canvas.width / canvas.height,
      imageUrl,
      ...pageMeta
    });

    allBlocks.push(...blocks);
  }

  const docFontStyle = serifChars > sansChars * 1.15 ? 'serif' : 'sans';
  const titleBlk = allBlocks.find((b) => b.type === 'title');
  const title =
    titleBlk?.source ||
    (file.name || 'Academic_Paper.pdf').replace(/\.pdf$/i, '').replace(/[+_-]+/g, ' ');

  return {
    title,
    sourceType: twoColCount >= 1 ? 'pdf-2col' : 'pdf',
    sourceMeta: {
      fileName: file.name,
      pages: pdf.numPages,
      renderedPages: maxPages,
      layout: twoColCount >= 1 ? '2-column' : 'single-column',
      docFontStyle,
      citationId: `PDF Chuẩn Xuất Bản (${pdf.numPages} trang)`,
      hasVisualPdf: true,
      hasOriginalPdf: true,
      pagesMeta: pages.map((pg) => ({
        pageNum: pg.pageNum,
        runningHeader: pg.runningHeader || '',
        runningFooterPage: pg.runningFooterPage || `Trang ${pg.pageNum}`,
        isTwoCol: Boolean(pg.isTwoCol)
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
export async function renderOriginalPdfVisualsFromBuffer(arrayBuffer, doc, onProgress = null) {
  const pdfjs = await ensurePdfJs();
  if (!pdfjs) throw new Error('Không thể tải thư viện PDF.js.');

  const pdf = await pdfjs.getDocument({ data: new Uint8Array(arrayBuffer.slice(0)) }).promise;
  const maxPages = Math.min(pdf.numPages, 80);
  const RENDER_SCALE = pdf.numPages > 15 ? 1.5 : 1.75;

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

  const visualPages = [];
  const assetsMap = new Map();

  for (let p = 1; p <= maxPages; p++) {
    if (onProgress) onProgress(p, maxPages);
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: RENDER_SCALE });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    await page.render({ canvasContext: ctx, viewport }).promise;

    const pBlocks = blocksByPage.get(p) || [];
    for (const blk of pBlocks) {
      const l = blk.pdfLayout;
      if (!l) continue;
      if (blk.type === 'figure' && l.wPct > 0 && l.hPct > 0) {
        const fx = (l.xPct / 100) * canvas.width;
        const fy = (l.yPct / 100) * canvas.height;
        const fw = (l.wPct / 100) * canvas.width;
        const fh = (l.hPct / 100) * canvas.height;
        const cropped = cropCanvasRegion(canvas, fx, fy, fw, fh, 1);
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
    const anyTwoCol = pBlocks.some((b) => b.pdfLayout?.isTwoColPage);
    visualPages.push({
      pageNum: p,
      width: canvas.width,
      height: canvas.height,
      aspectRatio: canvas.width / canvas.height,
      imageUrl: canvas.toDataURL('image/jpeg', 0.88),
      runningHeader: meta?.runningHeader || '',
      runningFooterPage: meta?.runningFooterPage || `Trang ${p}`,
      isTwoCol: meta ? Boolean(meta.isTwoCol) : anyTwoCol
    });
  }

  return { visualPages, assetsMap };
}

export function fitOverlayText() {
  // No-op kept for backward import compatibility — reflowable A4 sheets never clip or shrink text!
}
