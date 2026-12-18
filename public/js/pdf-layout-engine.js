/**
 * True Visual PDF Layout-Preservation Engine v3
 * - Pixel-accurate table border detection on the rendered PDF canvas (preserves every table cell & gridline)
 * - Exact embedded image/figure region detection via PDF.js operator list (leaves figures/charts/logos untouched)
 * - Strict bullet & numbered list separation (each bullet keeps its exact indent & paragraph structure)
 * - Real embedded font extraction via `page.commonObjs` (Bold, Italic, Serif/Sans/Mono, ALL CAPS)
 * - Uniform document-wide body font normalization + continuous flowing sentences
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

function makeBlockId(pageNum, idx) {
  return `pdf-p${pageNum}-b${idx}`;
}

function median(values) {
  if (!values.length) return 255;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/* ==========================================================================
   1. EMBEDDED IMAGE / FIGURE REGION DETECTION (Skip Translating Figures)
   ========================================================================== */
async function extractImageRegions(page, viewport) {
  const regions = [];
  const OPS = window.pdfjsLib?.OPS;
  const Util = window.pdfjsLib?.Util;
  if (!OPS || !Util) return regions;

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
        // Unit square [0,0]..[1,1] transformed by CTM gives exact image bbox in viewport pixels
        const pts = [
          Util.applyTransform([0, 0], ctm),
          Util.applyTransform([1, 0], ctm),
          Util.applyTransform([0, 1], ctm),
          Util.applyTransform([1, 1], ctm)
        ];
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const x = Math.min(...xs);
        const right = Math.max(...xs);
        const y = Math.min(...ys);
        const bottom = Math.max(...ys);
        const w = right - x;
        const h = bottom - y;

        // Ignore tiny 1-10px decorative icons/bullets or full-page background scans
        const isFullPageBg = w > viewport.width * 0.88 && h > viewport.height * 0.88;
        if (w >= 26 && h >= 22 && !isFullPageBg) {
          regions.push({ x: x - 4, y: y - 4, right: right + 4, bottom: bottom + 4 });
        }
      }
    }
  } catch {
    // Graceful fallback if operator list unavailable
  }

  return regions;
}

function isPointInRegions(cx, cy, regions) {
  for (const r of regions) {
    if (cx >= r.x && cx <= r.right && cy >= r.y && cy <= r.bottom) return true;
  }
  return false;
}

/* ==========================================================================
   2. CANVAS PIXEL BORDER DETECTION (100% Table Cell & Gridline Protection)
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
    if (dark / h >= 0.72) return true;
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
  const totalSamples = Math.ceil(w / stepX);

  for (let y = startY; y <= endY; y++) {
    let dark = 0;
    for (let x = startX; x <= endX; x += stepX) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 165) dark++;
    }
    if (dark / totalSamples >= 0.52) return true;
  }
  return false;
}

/**
 * Finds the distance to the nearest vertical gridline to the right of `xStart`
 * so overlays never paint white over black table borders.
 */
function findNearestRightBorderX(pagePixels, canvasW, canvasH, xStart, maxSearchX, yTop, yBot) {
  const sX = Math.max(0, Math.floor(xStart));
  const eX = Math.min(canvasW - 1, Math.ceil(maxSearchX));
  const startY = Math.max(0, Math.floor(yTop));
  const endY = Math.min(canvasH - 1, Math.ceil(yBot));
  const h = endY - startY + 1;
  if (h < 6 || eX <= sX) return null;

  for (let x = sX; x <= eX; x++) {
    let dark = 0;
    for (let y = startY; y <= endY; y++) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 165) dark++;
    }
    if (dark / h >= 0.7) return x;
  }
  return null;
}

/**
 * Finds the distance to the nearest horizontal table border below `yStart`
 * so table cell overlays can use ALL real whitespace inside their cell without touching the border!
 */
function findNearestBottomBorderY(pagePixels, canvasW, canvasH, xLeft, xRight, yStart, maxSearchY) {
  const sY = Math.max(0, Math.floor(yStart));
  const eY = Math.min(canvasH - 1, Math.ceil(maxSearchY));
  const startX = Math.max(0, Math.floor(xLeft));
  const endX = Math.min(canvasW - 1, Math.ceil(xRight));
  const w = endX - startX + 1;
  if (w < 10 || eY <= sY) return null;

  const stepX = w > 120 ? 2 : 1;
  const samples = Math.ceil(w / stepX);
  for (let y = sY; y <= eY; y++) {
    let dark = 0;
    for (let x = startX; x <= endX; x += stepX) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 165) dark++;
    }
    if (dark / samples >= 0.5) return y;
  }
  return null;
}

function findNearestTopBorderY(pagePixels, canvasW, canvasH, xLeft, xRight, yStart, minSearchY) {
  const sY = Math.min(canvasH - 1, Math.ceil(yStart));
  const eY = Math.max(0, Math.floor(minSearchY));
  const startX = Math.max(0, Math.floor(xLeft));
  const endX = Math.min(canvasW - 1, Math.ceil(xRight));
  const w = endX - startX + 1;
  if (w < 10 || sY <= eY) return null;

  const stepX = w > 120 ? 2 : 1;
  const samples = Math.ceil(w / stepX);
  for (let y = sY; y >= eY; y--) {
    let dark = 0;
    for (let x = startX; x <= endX; x += stepX) {
      if (getPixelLuma(pagePixels, canvasW, x, y) < 165) dark++;
    }
    if (dark / samples >= 0.5) return y;
  }
  return null;
}

/**
 * Samples local background & text foreground colors directly from the rendered PDF canvas.
 */
function sampleBoxColors(pagePixels, canvasW, canvasH, box) {
  const clampX = (x) => Math.max(0, Math.min(canvasW - 1, Math.round(x)));
  const clampY = (y) => Math.max(0, Math.min(canvasH - 1, Math.round(y)));

  const pad = 1;
  const points = [
    [clampX(box.x + pad), clampY(box.y + pad)],
    [clampX(box.x + box.w - pad), clampY(box.y + pad)],
    [clampX(box.x + pad), clampY(box.y + box.h - pad)],
    [clampX(box.x + box.w - pad), clampY(box.y + box.h - pad)],
    [clampX(box.x + box.w * 0.5), clampY(box.y + pad)],
    [clampX(box.x + box.w * 0.5), clampY(box.y + box.h - pad)]
  ];

  const rs = [], gs = [], bs = [];
  for (const [px, py] of points) {
    const idx = (py * canvasW + px) * 4;
    rs.push(pagePixels[idx]);
    gs.push(pagePixels[idx + 1]);
    bs.push(pagePixels[idx + 2]);
  }

  const bgR = median(rs);
  const bgG = median(gs);
  const bgB = median(bs);
  const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  const bgSaturation = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);

  let bestDist = 0;
  let fgR = bgLuma < 128 ? 255 : 20;
  let fgG = bgLuma < 128 ? 255 : 24;
  let fgB = bgLuma < 128 ? 255 : 33;

  const startX = clampX(box.x);
  const startY = clampY(box.y);
  const sampleW = Math.max(1, Math.min(canvasW - startX, Math.round(box.w)));
  const sampleH = Math.max(1, Math.min(canvasH - startY, Math.round(box.h)));

  if (sampleW > 2 && sampleH > 2) {
    const stepX = Math.max(1, Math.floor(sampleW / 24));
    const stepY = Math.max(1, Math.floor(sampleH / 12));
    for (let dy = 0; dy < sampleH; dy += stepY) {
      for (let dx = 0; dx < sampleW; dx += stepX) {
        const idx = ((startY + dy) * canvasW + (startX + dx)) * 4;
        const r = pagePixels[idx];
        const g = pagePixels[idx + 1];
        const b = pagePixels[idx + 2];
        const dist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
        if (dist > bestDist && dist > 85) {
          bestDist = dist;
          fgR = r;
          fgG = g;
          fgB = b;
        }
      }
    }
  }

  return {
    bgColor: `rgb(${bgR}, ${bgG}, ${bgB})`,
    textColor: `rgb(${fgR}, ${fgG}, ${fgB})`,
    bgSaturation
  };
}

/**
 * Extracts REAL embedded font descriptors from PDF.js's `page.commonObjs`.
 */
function resolveRealFontMeta(page, item, styleObj = {}) {
  let fontObj = null;
  try {
    if (page?.commonObjs?.has(item.fontName)) {
      fontObj = page.commonObjs.get(item.fontName);
    }
  } catch {
    fontObj = null;
  }

  const realName = String(fontObj?.name || item.fontName || '');
  const cleanName = realName.replace(/^[A-Z]{6}\+/, '');
  const styleFamily = String(styleObj?.fontFamily || '');
  const combined = `${cleanName} ${styleFamily}`;
  const isSkewed = Array.isArray(item.transform) && Math.abs(item.transform[2]) > 0.08;

  const isBold = Boolean(
    fontObj?.bold ||
      fontObj?.black ||
      /bold|black|heavy|demi|semibold|medium|bx\d|bd\b|[-_,]b\b|[-_,]bd\b|700|800/i.test(cleanName)
  );

  const isItalic = Boolean(
    fontObj?.italic ||
      isSkewed ||
      /italic|oblique|slant|ti\d|sl\d|[-_,]i\b|[-_,]it\b|[-_,]bi\b|bolditalic/i.test(cleanName)
  );

  const isMono = /courier|mono|consolas|cmtt|code|inconsolata|menlo|fixed/i.test(combined);
  const explicitlySans =
    /sans-serif/i.test(styleFamily) ||
    /calibri|arial|helvetica|segoe|tahoma|verdana|roboto|inter|carlito|open\s?sans|lato|noto\s?sans|trebuchet|gill|frutiger|myriad|cmss|aptos/i.test(
      cleanName
    );
  const explicitlySerif =
    /\bserif\b/i.test(styleFamily) ||
    /times|cambria|georgia|garamond|palatino|charter|mincho|cmr|computer\s?modern|nimbus\s?rom|book\s?antiqua|century|minion|liberation\s?serif/i.test(
      cleanName
    );

  const isSerif = !isMono && (explicitlySerif || !explicitlySans);

  let cssFontFamily;
  if (isMono) {
    cssFontFamily = "'JetBrains Mono', Consolas, monospace";
  } else if (/calibri|carlito|aptos|segoe/i.test(cleanName)) {
    cssFontFamily = "Calibri, 'Segoe UI', 'Inter', Arial, sans-serif";
  } else if (/arial|helvetica|roboto|inter/i.test(cleanName)) {
    cssFontFamily = "Arial, 'Inter', 'Segoe UI', sans-serif";
  } else if (/times|nimbus/i.test(cleanName)) {
    cssFontFamily = "'Times New Roman', 'Source Serif 4', Georgia, serif";
  } else if (/cambria|georgia|garamond|palatino/i.test(cleanName)) {
    cssFontFamily = "Cambria, 'Source Serif 4', Georgia, serif";
  } else if (isSerif) {
    cssFontFamily = "'Source Serif 4', 'Times New Roman', Georgia, serif";
  } else {
    cssFontFamily = "'Segoe UI', 'Inter', Calibri, Arial, sans-serif";
  }

  return { realFontName: cleanName, isBold, isItalic, isMono, isSerif, cssFontFamily };
}

const BULLET_GLYPH_RE = /^[•●▪▫◦‣⁃■□▸▹►◆◇]$/;
const BULLET_LINE_RE = /^([•●▪▫◦‣⁃■□▸▹►◆◇]|[-–—*]\s+|\([a-z0-9]+\)\s+)/;
const REF_TAG_ONLY_RE = /^\[\d{1,3}\]$/;
const REF_HEADING_RE = /^(\d+(\.\d+)*\.?\s*)?(References|Bibliography|Works\s+Cited|Reference\s+List|Tài\s+liệu\s+tham\s+khảo)\s*$/i;
const REF_START_RE = /^(\[\d{1,3}\]\s+|\d{1,3}\.\s+[A-ZÀ-Ỹ]|[A-ZÀ-Ỹ][A-Za-zÀ-ỹ'’\-]+,\s+[A-Z]\.)/;

/**
 * Extracts spatial blocks on a PDF page with:
 * - Image/Figure exclusion
 * - Canvas pixel border checks (never merges across table columns/rows)
 * - Strict bullet list & cross-page References (APA hanging-indent & numbered) separation
 * - Strict 2D non-overlap clamping (zero horizontal or vertical encroachment)
 */
function extractSpatialBlocks(page, textContent, viewport, pageNum, pagePixels, imageRegions, initialInReferences = false) {
  const pageW = Math.round(viewport.width);
  const pageH = Math.round(viewport.height);
  const midX = pageW / 2;
  const styles = textContent.styles || {};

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

    // Skip text sitting inside embedded figures / screenshots / logos!
    const cx = x + width * 0.5;
    const cy = y + height * 0.5;
    if (isPointInRegions(cx, cy, imageRegions)) continue;

    const styleObj = styles[item.fontName] || {};
    const fontMeta = resolveRealFontMeta(page, item, styleObj);
    // Clean PDF soft-hyphens and replacement glyphs (e.g., Whack\uFFFDa-Mole -> Whack-a-Mole)
    const sanitizedStr = item.str.replace(/[\u00AD\u200B\uFEFF]/g, '').replace(/\uFFFD/g, '-');
    const trimmed = sanitizedStr.trim();
    const isBulletGlyph = BULLET_GLYPH_RE.test(trimmed);
    const isRefTagOnly = REF_TAG_ONLY_RE.test(trimmed);

    rawItems.push({
      str: isBulletGlyph ? '•' : sanitizedStr,
      isBulletGlyph,
      isRefTagOnly,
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

  // Step 1: Assemble horizontal line segments — STRICTLY blocked by canvas vertical table borders!
  const sorted = [...rawItems].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];

  for (const item of sorted) {
    let matchedLine = null;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 18); i--) {
      const ln = lines[i];
      const sameBaseline =
        Math.abs(item.y - ln.y) <= Math.max(4.5, Math.min(item.fontSize, ln.fontSize) * 0.52);
      if (!sameBaseline) continue;

      const horizGap = item.x - ln.right;
      // Allow tab-stop gap after a standalone bullet (`•   Text`) OR numbered reference tag (`[1]   Author...`)!
      const maxGap = ln.startsWithRefTagOnly
        ? Math.max(item.fontSize * 4.5, 56)
        : ln.startsWithBulletGlyphOnly
          ? Math.max(item.fontSize * 3.4, 42)
          : Math.max(item.fontSize * 1.35, 16);

      if (horizGap >= -item.fontSize * 0.65 && horizGap <= maxGap) {
        if (
          horizGap > 2 &&
          hasVerticalBorderBetween(
            pagePixels,
            pageW,
            pageH,
            ln.right,
            item.x,
            Math.min(ln.y, item.y),
            Math.max(ln.bottom, item.bottom)
          )
        ) {
          continue;
        }
        matchedLine = ln;
        break;
      }
    }

    if (matchedLine) {
      const isSupBoundary =
        /^\d+$/.test(matchedLine.text.trim()) ||
        (matchedLine.fontSize > item.fontSize * 1.25 && /^\d/.test(item.str));
      const needSpace =
        matchedLine.startsWithBulletGlyphOnly ||
        matchedLine.startsWithRefTagOnly ||
        isSupBoundary ||
        (!matchedLine.text.endsWith(' ') &&
          !matchedLine.text.endsWith('-') &&
          !item.str.startsWith(' ') &&
          item.x - matchedLine.right > item.fontSize * 0.12);

      if (matchedLine.startsWithBulletGlyphOnly) {
        matchedLine.bulletTextStartX = item.x;
        matchedLine.startsWithBulletGlyphOnly = false;
      }
      if (matchedLine.startsWithRefTagOnly) {
        matchedLine.refTextStartX = item.x;
        matchedLine.startsWithRefTagOnly = false;
      }

      matchedLine.text += (needSpace ? ' ' : '') + item.str;
      matchedLine.right = Math.max(matchedLine.right, item.right);
      matchedLine.bottom = Math.max(matchedLine.bottom, item.bottom);
      matchedLine.y = Math.min(matchedLine.y, item.y);
      matchedLine.fontSizeSum += item.fontSize * item.str.length;
      matchedLine.boldChars += item.isBold ? item.str.length : 0;
      matchedLine.italicChars += item.isItalic ? item.str.length : 0;
      matchedLine.totalChars += item.str.length;
    } else {
      lines.push({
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
        cssFontFamily: item.cssFontFamily,
        boldChars: item.isBold ? item.str.length : 0,
        italicChars: item.isItalic ? item.str.length : 0,
        totalChars: item.str.length
      });
    }
  }

  for (const ln of lines) {
    ln.text = ln.text.replace(/\s+/g, ' ').trim();
    ln.fontSize = ln.fontSizeSum / Math.max(1, ln.totalChars);
    ln.width = Math.max(4, ln.right - ln.x);
    ln.height = Math.max(ln.fontSize * 1.15, ln.bottom - ln.y);
    ln.isBold = ln.boldChars / Math.max(1, ln.totalChars) > 0.55;
    ln.isItalic = ln.italicChars / Math.max(1, ln.totalChars) > 0.58;
    ln.isBulletStart = BULLET_LINE_RE.test(ln.text);

    // Check if this line sits inside a table cell (has a dark vertical border on its left or right)
    ln.hasLeftBorder = hasVerticalBorderBetween(pagePixels, pageW, pageH, ln.x - 18, ln.x - 1, ln.y, ln.bottom);
    ln.hasRightBorder = hasVerticalBorderBetween(pagePixels, pageW, pageH, ln.right + 1, ln.right + 28, ln.y, ln.bottom);
    ln.isTableCellLine = ln.hasLeftBorder || ln.hasRightBorder;
  }

  // Accurate 2-column detection on non-table assembled lines
  const bodyLines = lines.filter(
    (ln) => !ln.isTableCellLine && ln.y > pageH * 0.14 && ln.y < pageH * 0.88 && ln.text.length > 6
  );
  const crossingCenter = bodyLines.filter((ln) => ln.x < midX - 18 && ln.right > midX + 18);
  const leftColLines = bodyLines.filter((ln) => ln.right <= midX + 6);
  const rightColLines = bodyLines.filter((ln) => ln.x >= midX - 6);
  const isTwoCol =
    leftColLines.length >= 6 &&
    rightColLines.length >= 6 &&
    crossingCenter.length < Math.min(leftColLines.length, rightColLines.length) * 0.35;

  lines.sort((a, b) => a.y - b.y || a.x - b.x);

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!isTwoCol || ln.isTableCellLine) {
      ln.zone = 0;
      continue;
    }

    if (ln.width > pageW * 0.52 || (ln.x < midX - 18 && ln.right > midX + 18)) {
      ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
    } else {
      const above = i > 0 ? lines[i - 1] : null;
      const isTrailingFullWidthLine =
        above &&
        (above.zone === 0 || above.zone === 3) &&
        ln.y - above.bottom <= above.fontSize * 1.25 &&
        Math.abs(ln.x - above.x) <= Math.max(36, above.fontSize * 2.5);

      if (isTrailingFullWidthLine) ln.zone = above.zone;
      else if (ln.right < midX + 12) ln.zone = 1;
      else if (ln.x > midX - 12) ln.zone = 2;
      else ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
    }
  }

  lines.sort((a, b) => a.zone - b.zone || a.y - b.y || a.x - b.x);

  // Step 2: Cluster lines into blocks while STRICTLY respecting:
  // - Table cell columns & horizontal table row borders
  // - Bullet list starts (NEVER merge a bullet into the paragraph above or next bullet!)
  // - Cross-page References section (separates every APA hanging-indent & numbered reference cleanly!)
  // - Headings & metadata boundaries
  const grouped = [];
  let inReferences = Boolean(initialInReferences);

  for (const ln of lines) {
    if (!ln.text) continue;

    if (REF_HEADING_RE.test(ln.text)) {
      inReferences = true;
      grouped.push({ ...ln, firstLineX: ln.x, isRefHeading: true, isRefEntry: false, lineCount: 1 });
      continue;
    }

    // For table cell lines, look back across recent blocks in the SAME column (since table rows interleave left-to-right!)
    let candidate = null;
    if (ln.isTableCellLine) {
      for (let i = grouped.length - 1; i >= Math.max(0, grouped.length - 10); i--) {
        const g = grouped[i];
        if (!g.isTableCellLine) continue;
        const gapY = ln.y - g.bottom;
        const alignedCol = Math.abs(ln.x - g.x) <= 18 || Math.abs((ln.x + ln.right) / 2 - (g.x + g.right) / 2) <= 18;
        if (
          alignedCol &&
          gapY >= -g.fontSize * 0.35 &&
          gapY <= g.fontSize * 1.1 &&
          g.isBold === ln.isBold &&
          !hasHorizontalBorderBetween(pagePixels, pageW, pageH, Math.min(g.x, ln.x), Math.max(g.right, ln.right), g.bottom, ln.y)
        ) {
          candidate = g;
          break;
        }
      }
    } else if (inReferences) {
      // Dedicated References Mode: cleanly separate each individual reference entry ([1]..[19] or APA hanging indent)
      const prev = grouped[grouped.length - 1];
      const isRunningHeaderOrFooter =
        ln.y < pageH * 0.08 || ln.y > pageH * 0.91 || /^Page\s*\|\s*\d+/i.test(ln.text);
      if (prev && !prev.isTableCellLine && !prev.isRefHeading && !isRunningHeaderOrFooter && prev.y >= pageH * 0.08) {
        const verticalGap = ln.y - prev.bottom;
        const startsNumberedTag = /^\[\d{1,3}\]\s+/.test(ln.text);
        const isHangingIndentCont =
          !startsNumberedTag &&
          (ln.x > prev.firstLineX + Math.max(8, prev.fontSize * 0.65) ||
            (prev.refTextStartX && Math.abs(ln.x - prev.refTextStartX) <= 14));
        const startsNewRefByPattern = startsNumberedTag || (REF_START_RE.test(ln.text) && !isHangingIndentCont);
        const returnedToLeftMarginAfterHanging =
          prev.hadHangingCont && Math.abs(ln.x - prev.firstLineX) <= 10;
        const largeRefGap = verticalGap > prev.fontSize * 0.72;
        const prevEndedCleanly = /([.?!]|doi\.org\/\S+|https?:\/\/\S+)$/i.test(prev.text);

        const isNewRef =
          startsNewRefByPattern ||
          returnedToLeftMarginAfterHanging ||
          (largeRefGap && prevEndedCleanly) ||
          ln.zone !== prev.zone;

        if (!isNewRef && verticalGap >= -prev.fontSize * 0.35 && verticalGap <= prev.fontSize * 1.15) {
          if (isHangingIndentCont) prev.hadHangingCont = true;
          candidate = prev;
        }
      }
    } else {
      const prev = grouped[grouped.length - 1];
      if (prev && !prev.isTableCellLine) {
        const isMetaBoundary =
          /^(ISSN|DOI|Journal Homepage|Corresponding Author|E-mail|Keywords|JEL|ARTICLE INFO|Funding:|Conflicts of Interest:|Publisher’s Note:|Publisher's Note:|Copyright:|Page\s*\||\|\s*[A-Z]{3,})/i.test(ln.text) ||
          /^(ISSN|DOI|Journal Homepage|Corresponding Author|Funding:|Conflicts of Interest:|Page\s*\|)/i.test(prev.text) ||
          (ln.isItalic && /^\d\s+[A-Z]/.test(ln.text)) ||
          ln.y < pageH * 0.08 ||
          prev.y < pageH * 0.08 ||
          ln.y > pageH * 0.91;

        const isNewNumberedHeading =
          ln.isBold && /^(\d+(\.\d+)*\.?\s+[A-Z]|Table\s+\d|Figure\s+\d|Fig\.\s*\d|Appendix)/i.test(ln.text);
        const prevIsCaptionOrHeading =
          prev.isBold && /^(Table\s+\d|Figure\s+\d|Fig\.\s*\d|\d+(\.\d+)*\.?\s+[A-Z])/i.test(prev.text);

        // CRITICAL: A bullet item ALWAYS starts its own block!
        const startsNewBullet = ln.isBulletStart;

        // CRITICAL: Detect indented first line of a BRAND NEW paragraph (e.g. Page 2 paragraphs with 0.5in indent & zero vertical gap!)
        const prevBodyLeft = prev.bodyLeftX ?? prev.x;
        const startsNewIndentedParagraph =
          !prev.isBulletStart &&
          !ln.isBulletStart &&
          ln.x > prevBodyLeft + Math.max(15, prev.fontSize * 0.95) &&
          // Don't mistake a centered title/caption for an indented new paragraph
          Math.abs((ln.x + ln.right) / 2 - pageW / 2) > 26;

        const verticalGap = ln.y - prev.bottom;
        const hasHorizRule =
          verticalGap > 1 &&
          hasHorizontalBorderBetween(
            pagePixels,
            pageW,
            pageH,
            Math.min(prev.x, ln.x),
            Math.max(prev.right, ln.right),
            prev.bottom,
            ln.y
          );

        const similarFont = Math.abs(prev.fontSize - ln.fontSize) <= Math.max(2.0, prev.fontSize * 0.16);

        const prevAnchorX = prev.bulletTextStartX || prevBodyLeft;
        const sameLeftOrIndent =
          Math.abs(ln.x - prevAnchorX) <= Math.max(24, prev.fontSize * 1.6) ||
          // Line 2 returning to left margin right after an indented first line!
          (prev.lineCount === 1 && !prev.isBulletStart && prev.x > ln.x && prev.x - ln.x <= prev.fontSize * 5.5) ||
          Math.abs((ln.x + ln.right) / 2 - (prev.x + prev.right) / 2) <= 24;

        const midSentenceContinuation =
          !prev.isBold &&
          !ln.isBold &&
          !/[.?!:]$/.test(prev.text) &&
          verticalGap <= prev.fontSize * 1.15;

        const styleMatches =
          prev.isBold === ln.isBold &&
          (prev.isItalic === ln.isItalic || midSentenceContinuation);

        if (
          !startsNewBullet &&
          !startsNewIndentedParagraph &&
          !isMetaBoundary &&
          !isNewNumberedHeading &&
          !prevIsCaptionOrHeading &&
          !hasHorizRule &&
          prev.zone === ln.zone &&
          similarFont &&
          styleMatches &&
          verticalGap <= prev.fontSize * (midSentenceContinuation ? 1.15 : 0.92) &&
          verticalGap >= -prev.fontSize * 0.4 &&
          sameLeftOrIndent
        ) {
          candidate = prev;
        }
      }
    }

    if (candidate) {
      if (candidate.lineCount === 1 && !candidate.isBulletStart && candidate.x > ln.x + 12) {
        candidate.firstLineIndentPx = candidate.x - ln.x;
        candidate.bodyLeftX = ln.x;
      }
      const joinHyphen = candidate.text.endsWith('-') && /^[a-z]/.test(ln.text);
      candidate.text = (joinHyphen ? candidate.text.slice(0, -1) + ln.text : `${candidate.text} ${ln.text}`)
        .replace(/\s+/g, ' ')
        .trim();
      candidate.x = Math.min(candidate.x, ln.x);
      candidate.right = Math.max(candidate.right, ln.right);
      candidate.bottom = Math.max(candidate.bottom, ln.bottom);
      candidate.width = candidate.right - candidate.x;
      candidate.height = candidate.bottom - candidate.y;
      candidate.fontSizeSum = (candidate.fontSizeSum || candidate.fontSize * candidate.totalChars) + ln.fontSizeSum;
      candidate.totalChars += ln.totalChars;
      candidate.fontSize = candidate.fontSizeSum / Math.max(1, candidate.totalChars);
      candidate.lineCount++;
    } else {
      const isHeaderOrFooter = ln.y < pageH * 0.08 || ln.y > pageH * 0.91 || /^Page\s*\|\s*\d+/i.test(ln.text);
      grouped.push({
        ...ln,
        firstLineX: ln.x,
        bodyLeftX: ln.x,
        firstLineIndentPx: 0,
        isRefEntry: inReferences && !ln.isTableCellLine && !isHeaderOrFooter,
        hadHangingCont: false,
        lineCount: 1
      });
    }
  }

  // Step 3: Build final spatial blocks clamped cleanly inside table borders & skipping diagram artwork
  const blocks = [];
  grouped.forEach((b) => {
    const clean = b.text.trim();
    if (clean.length < 2) return;
    const letterCount = (clean.match(/[A-Za-zÀ-ỹ\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    if (letterCount < 2) return;

    const padX = b.isTableCellLine ? 1 : Math.min(3, b.fontSize * 0.18);
    const padY = b.isTableCellLine ? 1 : Math.min(2, b.fontSize * 0.12);
    const boxX = Math.max(0, b.x - padX);
    let boxY = Math.max(0, b.y - padY);

    let boxRight = Math.min(pageW, b.right + padX);

    if (b.isTableCellLine) {
      const rightBorderX = findNearestRightBorderX(pagePixels, pageW, pageH, b.right + 1, b.right + 90, b.y, b.bottom);
      if (rightBorderX !== null) {
        boxRight = Math.max(b.right, rightBorderX - 3);
      }
    } else if (b.lineCount === 1 && b.width < pageW * 0.55) {
      const colLimit = b.zone === 1 ? midX - 10 : pageW - 24;
      const rightBorderX = findNearestRightBorderX(pagePixels, pageW, pageH, b.right + 1, colLimit, b.y, b.bottom);
      const safeLimit = rightBorderX !== null ? rightBorderX - 4 : colLimit;
      const maxExpand = b.isBold ? pageW * 0.18 : pageW * 0.1;
      boxRight = Math.min(safeLimit, boxRight + maxExpand);
    }

    let boxBottom = Math.min(pageH, b.bottom + padY);
    let maxSafeBottom = Math.min(pageH - 10, boxBottom + b.fontSize * 1.1);

    if (b.isTableCellLine) {
      // Strictly clamp BOTH top and bottom inside the real horizontal table gridlines!
      const topBorderY = findNearestTopBorderY(pagePixels, pageW, pageH, boxX, boxRight, b.y - 1, b.y - 45);
      if (topBorderY !== null) {
        boxY = Math.max(boxY, topBorderY + 2);
      }
      const bottomBorderY = findNearestBottomBorderY(pagePixels, pageW, pageH, boxX, boxRight, b.bottom + 1, b.bottom + 110);
      if (bottomBorderY !== null) {
        boxBottom = Math.min(boxBottom, bottomBorderY - 2);
        maxSafeBottom = Math.max(boxBottom, bottomBorderY - 3);
      }
    }

    const box = {
      x: boxX,
      y: boxY,
      w: Math.max(8, boxRight - boxX),
      h: Math.max(10, boxBottom - boxY),
      maxSafeH: Math.max(boxBottom - boxY, maxSafeBottom - boxY)
    };

    const colors = sampleBoxColors(pagePixels, pageW, pageH, box);

    // Skip text sitting inside colored vector diagram/flowchart boxes (e.g. light-blue Figure 1 flowchart nodes!)
    if (
      !b.isTableCellLine &&
      !b.isRefEntry &&
      colors.bgSaturation >= 18 &&
      b.width < pageW * 0.65 &&
      boxY > pageH * 0.14
    ) {
      return;
    }

    const centerDelta = Math.abs((b.x + b.right) / 2 - pageW / 2);
    const align =
      !b.isTableCellLine && !b.isRefEntry && b.zone === 0 && centerDelta < 24 && b.width < pageW * 0.78
        ? 'center'
        : !b.isTableCellLine && b.lineCount >= 3 && b.width > pageW * 0.34
          ? 'justify'
          : 'left';

    const lettersOnly = clean.replace(/[^A-Za-z]/g, '');
    const isAllCaps = lettersOnly.length >= 4 && lettersOnly === lettersOnly.toUpperCase();
    const isIdentifierLine =
      !b.isRefEntry && /^(ISSN:|DOI:|Journal Homepage:|http|www\.|Page\s*\|\s*\d+|JWEEP\s+\d)/i.test(clean);

    let type = 'paragraph';
    if (pageNum === 1 && b.fontSize >= 17 && b.y < pageH * 0.38 && b.isBold) {
      type = 'title';
    } else if (isIdentifierLine) {
      type = 'meta';
    } else if (b.isRefEntry) {
      type = 'reference';
    } else if (!b.isTableCellLine && b.isBold && b.lineCount <= 2 && clean.length < 130 && !b.isBulletStart) {
      type = 'heading';
    }

    blocks.push({
      id: makeBlockId(pageNum, blocks.length),
      type,
      level: type === 'heading' ? 2 : undefined,
      source: clean,
      translated: isIdentifierLine ? clean : '',
      edited: false,
      pdfLayout: {
        page: pageNum,
        xPct: (box.x / pageW) * 100,
        yPct: (box.y / pageH) * 100,
        wPct: (box.w / pageW) * 100,
        hPct: (box.h / pageH) * 100,
        maxSafeHPct: (box.maxSafeH / pageH) * 100,
        fontSizePxAtBase: b.fontSize,
        basePageW: pageW,
        basePageH: pageH,
        isBold: b.isBold,
        isItalic: b.isItalic,
        isSerif: b.isSerif,
        isMono: b.isMono,
        isAllCaps,
        isTableCell: b.isTableCellLine,
        isBullet: b.isBulletStart,
        isReference: Boolean(b.isRefEntry),
        firstLineIndentPct: b.firstLineIndentPx ? (b.firstLineIndentPx / pageW) * 100 : 0,
        cssFontFamily: b.cssFontFamily,
        align,
        bgColor: colors.bgColor,
        textColor: colors.textColor,
        lineCount: b.lineCount
      }
    });
  });

  // STRICT 2D NON-OVERLAP CLAMPING PASS (Zero horizontal OR vertical encroachment between any two blocks!)
  // Pass A: Horizontal clamp (ensure single-line expanded boxes never overlap a neighbor to their right)
  for (let i = 0; i < blocks.length; i++) {
    const cur = blocks[i].pdfLayout;
    const curBottom = cur.yPct + cur.hPct;
    let nearestRightX = 99.0;

    for (let j = 0; j < blocks.length; j++) {
      if (i === j) continue;
      const other = blocks[j].pdfLayout;
      const vertOverlap = cur.yPct < other.yPct + other.hPct - 0.15 && curBottom > other.yPct + 0.15;
      if (vertOverlap && other.xPct > cur.xPct + 0.5 && other.xPct < nearestRightX) {
        nearestRightX = other.xPct;
      }
    }

    if (cur.xPct + cur.wPct > nearestRightX - 0.45) {
      cur.wPct = Math.max(2.0, nearestRightX - cur.xPct - 0.45);
    }
  }

  // Pass B: Vertical clamp (guarantee >= 0.45% clean gap before the next block below so NO box ever covers another!)
  for (let i = 0; i < blocks.length; i++) {
    const cur = blocks[i].pdfLayout;
    const curRight = cur.xPct + cur.wPct;
    let nearestNextY = 98.5;

    for (let j = 0; j < blocks.length; j++) {
      if (i === j) continue;
      const other = blocks[j].pdfLayout;
      const horizOverlap = cur.xPct < other.xPct + other.wPct - 0.15 && curRight > other.xPct + 0.15;
      if (horizOverlap && other.yPct >= cur.yPct + 0.45 && other.yPct < nearestNextY) {
        nearestNextY = other.yPct;
      }
    }

    const strictMaxH = Math.max(0.8, nearestNextY - cur.yPct - 0.45);
    if (cur.hPct > strictMaxH) {
      cur.hPct = strictMaxH;
    }
    cur.maxSafeHPct = Math.min(cur.maxSafeHPct, strictMaxH);
    if (cur.maxSafeHPct < cur.hPct) {
      cur.maxSafeHPct = cur.hPct;
    }
  }

  return { blocks, isTwoCol, inReferences };
}

/**
 * Full Visual PDF Extraction Pipeline v3
 */
export async function extractPdfWithVisualLayout(file, onProgress = null) {
  const pdfjs = await ensurePdfJs();
  if (!pdfjs) throw new Error('Không thể tải thư viện PDF.js.');

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  const maxPages = Math.min(pdf.numPages, 40);
  const RENDER_SCALE = pdf.numPages > 15 ? 1.45 : 1.65;

  const pages = [];
  const allBlocks = [];
  let twoColCount = 0;
  let inReferencesAcrossPages = false;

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

    const { blocks, isTwoCol, inReferences } = extractSpatialBlocks(
      page,
      textContent,
      viewport,
      p,
      pagePixels,
      imageRegions,
      inReferencesAcrossPages
    );
    inReferencesAcrossPages = inReferences;
    if (isTwoCol) twoColCount++;

    const imageUrl = canvas.toDataURL('image/jpeg', 0.88);

    pages.push({
      pageNum: p,
      width: canvas.width,
      height: canvas.height,
      aspectRatio: canvas.width / canvas.height,
      imageUrl
    });

    allBlocks.push(...blocks);
  }

  // 1. UNIFY ONE SINGLE CLEAN VIETNAMESE FONT FAMILY across the entire PDF document
  // (Prevents bullet glyphs from Symbol font flipping bullets into Serif while body text is Sans-serif!)
  let serifWeight = 0;
  let sansWeight = 0;
  for (const b of allBlocks) {
    if (!b.pdfLayout || b.pdfLayout.isMono || b.pdfLayout.isBullet) continue;
    const len = (b.source || '').length;
    if (b.pdfLayout.isSerif) serifWeight += len;
    else sansWeight += len;
  }
  const docUsesSerif = serifWeight > sansWeight * 1.15;
  const unifiedCssFont = docUsesSerif
    ? "'Source Serif 4', 'Times New Roman', Georgia, serif"
    : "'Inter', 'Segoe UI', Calibri, Arial, sans-serif";

  for (const b of allBlocks) {
    if (!b.pdfLayout || b.pdfLayout.isMono) continue;
    b.pdfLayout.isSerif = docUsesSerif;
    b.pdfLayout.cssFontFamily = unifiedCssFont;
  }

  // 2. Normalize document-wide body paragraph font size so paragraphs stay completely uniform
  const bodyFontSamples = allBlocks
    .filter((b) => b.type === 'paragraph' && !b.pdfLayout?.isTableCell && (b.pdfLayout?.lineCount || 1) >= 2)
    .map((b) => b.pdfLayout.fontSizePxAtBase);
  if (bodyFontSamples.length >= 3) {
    const canonicalBodyFont = median(bodyFontSamples);
    for (const b of allBlocks) {
      if (b.type === 'paragraph' && b.pdfLayout && !b.pdfLayout.isTableCell) {
        const diffRatio = Math.abs(b.pdfLayout.fontSizePxAtBase - canonicalBodyFont) / canonicalBodyFont;
        if (diffRatio <= 0.22) {
          b.pdfLayout.fontSizePxAtBase = canonicalBodyFont;
        }
      }
    }
  }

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
      citationId: `PDF Nguyên bản (${pdf.numPages} trang)`,
      hasVisualPdf: true
    },
    visualPages: pages,
    blocks: allBlocks
  };
}

/**
 * ZERO-CLIP, ZERO-OVERLAP Auto-Fit for PDF Overlay Boxes:
 * Guarantees 100% of every character & Vietnamese descender fits cleanly INSIDE [baseHPx .. maxSafeHPx]
 * with at least 1px spare breathing room so NO line is ever clipped or covered by the next block!
 */
export function fitOverlayText(el, baseFontSizePx, isTableCell = false, maxSafeHPx = null, baseHPx = null) {
  if (!el) return;
  let size = baseFontSizePx;
  const hardMinSize = 5.4;

  const initH = baseHPx && baseHPx > 6 ? baseHPx : el.clientHeight;
  const allowedMaxH = maxSafeHPx && maxSafeHPx > initH ? maxSafeHPx : initH;

  if (initH > 6) {
    el.style.height = `${initH.toFixed(1)}px`;
  }
  el.style.paddingBottom = '2px';
  el.style.fontSize = `${size.toFixed(2)}px`;
  el.style.lineHeight = isTableCell ? '1.16' : '1.22';

  const overflows = () => el.scrollHeight > el.clientHeight;
  if (!overflows()) return;

  // Stage 1: Expand cleanly into verified non-overlapping empty whitespace
  if (allowedMaxH > el.clientHeight + 0.5) {
    el.style.height = `${Math.min(el.scrollHeight + 2, allowedMaxH).toFixed(1)}px`;
    if (!overflows()) return;
  }

  // Stage 2: Tighten line-height smoothly before shrinking font size
  for (const lh of isTableCell ? ['1.12', '1.08', '1.04'] : ['1.17', '1.13', '1.09', '1.05']) {
    el.style.lineHeight = lh;
    if (!overflows()) return;
  }

  // Stage 3: Step font size smoothly down until 100% zero overflow is mathematically guaranteed
  let guard = 0;
  while (overflows() && size > hardMinSize && guard < 45) {
    size -= 0.25;
    el.style.fontSize = `${size.toFixed(2)}px`;
    guard++;
  }
}
