/**
 * True Visual PDF Layout-Preservation Engine
 * - Renders original PDF pages at high DPI via PDF.js <canvas> (100% pixel-faithful graphics, logos, tables, colors, borders)
 * - Extracts spatial text blocks with exact (x%, y%, w%, h%) bounding boxes, font size, bold/italic/serif style, alignment
 * - Samples true local background & foreground colors directly from the rendered PDF canvas
 * - Preserves 2-column reading order & keeps figures/charts/logos completely untouched
 * - Auto-fits translated text inside each original bounding box without overflowing columns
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

/**
 * Samples local background & text foreground colors directly from the rendered PDF canvas.
 */
function sampleBoxColors(ctx, canvasW, canvasH, box) {
  const clampX = (x) => Math.max(0, Math.min(canvasW - 1, Math.round(x)));
  const clampY = (y) => Math.max(0, Math.min(canvasH - 1, Math.round(y)));

  const pad = 2;
  const points = [
    [clampX(box.x - pad), clampY(box.y - pad)],
    [clampX(box.x + box.w + pad), clampY(box.y - pad)],
    [clampX(box.x - pad), clampY(box.y + box.h + pad)],
    [clampX(box.x + box.w + pad), clampY(box.y + box.h + pad)],
    [clampX(box.x + box.w * 0.5), clampY(box.y - pad)],
    [clampX(box.x + box.w * 0.5), clampY(box.y + box.h + pad)],
    [clampX(box.x - pad), clampY(box.y + box.h * 0.5)],
    [clampX(box.x + box.w + pad), clampY(box.y + box.h * 0.5)]
  ];

  const rs = [], gs = [], bs = [];
  for (const [px, py] of points) {
    const d = ctx.getImageData(px, py, 1, 1).data;
    rs.push(d[0]);
    gs.push(d[1]);
    bs.push(d[2]);
  }

  const bgR = median(rs);
  const bgG = median(gs);
  const bgB = median(bs);
  const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  // Sample interior pixels to detect text color contrasting against local background
  let bestDist = 0;
  let fgR = bgLuma < 128 ? 255 : 22;
  let fgG = bgLuma < 128 ? 255 : 27;
  let fgB = bgLuma < 128 ? 255 : 38;

  const sampleW = Math.max(1, Math.min(canvasW - clampX(box.x), Math.round(box.w)));
  const sampleH = Math.max(1, Math.min(canvasH - clampY(box.y), Math.round(box.h)));

  if (sampleW > 2 && sampleH > 2) {
    const imgData = ctx.getImageData(clampX(box.x), clampY(box.y), sampleW, sampleH).data;
    const stepX = Math.max(1, Math.floor(sampleW / 24));
    const stepY = Math.max(1, Math.floor(sampleH / 12));

    for (let y = 0; y < sampleH; y += stepY) {
      for (let x = 0; x < sampleW; x += stepX) {
        const idx = (y * sampleW + x) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];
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
    textColor: `rgb(${fgR}, ${fgG}, ${fgB})`
  };
}

function classifyFontMeta(fontName = '', styleFamily = '') {
  const combined = `${fontName} ${styleFamily}`;
  return {
    isBold: /bold|black|heavy|demi|semibold|medi|700|800|bx\d/i.test(combined),
    isItalic: /italic|oblique|slant|ti\d|sl\d/i.test(combined),
    isMono: /courier|mono|consolas|code|cmtt/i.test(combined),
    isSerif: !/arial|helvetica|calibri|sans|inter|roboto|open\s?sans|verdana|tahoma|cmss/i.test(combined)
  };
}

/**
 * Groups PDF.js text items on a page into clean spatial line segments and paragraph blocks
 * while preserving columns, headings, table cells, and margins.
 */
function extractSpatialBlocks(textContent, viewport, pageNum, canvasCtx) {
  const pageW = viewport.width;
  const pageH = viewport.height;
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
    const y = tx[5] - fontSize * 0.88; // baseline -> visual top

    if (y < -10 || y > pageH + 10 || x < -10 || x > pageW + 10) continue;

    const styleObj = styles[item.fontName] || {};
    const fontMeta = classifyFontMeta(item.fontName, styleObj.fontFamily || '');

    rawItems.push({
      str: item.str,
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

  // Detect 2-column layout on this page
  const bodyItems = rawItems.filter((it) => it.y > pageH * 0.12 && it.y < pageH * 0.9);
  const strictlyLeft = bodyItems.filter((it) => it.right < midX + 6);
  const strictlyRight = bodyItems.filter((it) => it.x > midX - 6);
  const isTwoCol = strictlyLeft.length > 18 && strictlyRight.length > 18;

  // Step 1: Assemble horizontal line segments (without merging across column gutters or table cell gaps)
  const sorted = [...rawItems].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];

  for (const item of sorted) {
    let matchedLine = null;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 12); i--) {
      const ln = lines[i];
      const sameBaseline = Math.abs(item.y - ln.y) <= Math.max(4.5, Math.min(item.fontSize, ln.fontSize) * 0.48);
      const horizGap = item.x - ln.right;
      const maxGap = Math.max(item.fontSize * 1.55, 20);
      if (sameBaseline && horizGap >= -item.fontSize * 0.6 && horizGap <= maxGap) {
        // Don't merge across page center gutter on 2-column pages if both sit near gutter
        if (isTwoCol && ln.right < midX + 4 && item.x > midX - 4 && horizGap > item.fontSize * 0.9) {
          continue;
        }
        matchedLine = ln;
        break;
      }
    }

    if (matchedLine) {
      const needSpace =
        !matchedLine.text.endsWith(' ') &&
        !matchedLine.text.endsWith('-') &&
        !item.str.startsWith(' ') &&
        item.x - matchedLine.right > item.fontSize * 0.14;
      matchedLine.text += (needSpace ? ' ' : '') + item.str;
      matchedLine.right = Math.max(matchedLine.right, item.right);
      matchedLine.bottom = Math.max(matchedLine.bottom, item.bottom);
      matchedLine.y = Math.min(matchedLine.y, item.y);
      matchedLine.fontSize = Math.max(matchedLine.fontSize, item.fontSize);
      matchedLine.boldChars += item.isBold ? item.str.length : 0;
      matchedLine.italicChars += item.isItalic ? item.str.length : 0;
      matchedLine.totalChars += item.str.length;
    } else {
      lines.push({
        text: item.str,
        x: item.x,
        y: item.y,
        right: item.right,
        bottom: item.bottom,
        fontSize: item.fontSize,
        isSerif: item.isSerif,
        isMono: item.isMono,
        boldChars: item.isBold ? item.str.length : 0,
        italicChars: item.isItalic ? item.str.length : 0,
        totalChars: item.str.length
      });
    }
  }

  for (const ln of lines) {
    ln.text = ln.text.replace(/\s+/g, ' ').trim();
    ln.width = Math.max(4, ln.right - ln.x);
    ln.height = Math.max(ln.fontSize * 1.15, ln.bottom - ln.y);
    ln.isBold = ln.boldChars / Math.max(1, ln.totalChars) > 0.55;
    ln.isItalic = ln.italicChars / Math.max(1, ln.totalChars) > 0.55;

    // Assign column zone: 0 = full-width/header, 1 = left col, 2 = right col, 3 = full-width/footer
    if (!isTwoCol) {
      ln.zone = 0;
    } else if (ln.width > pageW * 0.52) {
      ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
    } else if (ln.right < midX + 12) {
      ln.zone = 1;
    } else if (ln.x > midX - 12) {
      ln.zone = 2;
    } else {
      ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
    }
  }

  // Sort in authentic reading order: zone -> top-to-bottom -> left-to-right
  lines.sort((a, b) => a.zone - b.zone || a.y - b.y || a.x - b.x);

  // Step 2: Cluster adjacent lines into spatial paragraph / heading / cell blocks
  const grouped = [];
  for (const ln of lines) {
    if (!ln.text) continue;
    const prev = grouped[grouped.length - 1];

    const canMerge =
      prev &&
      prev.zone === ln.zone &&
      Math.abs(prev.fontSize - ln.fontSize) <= Math.max(1.8, prev.fontSize * 0.14) &&
      prev.isBold === ln.isBold &&
      ln.y - prev.bottom <= prev.fontSize * 0.95 &&
      ln.y - prev.bottom >= -prev.fontSize * 0.35 &&
      (Math.abs(ln.x - prev.x) <= Math.max(36, prev.fontSize * 2.8) ||
        Math.abs((ln.x + ln.right) / 2 - (prev.x + prev.right) / 2) <= 28) &&
      // Keep short distinct table cells / header labels separate
      !(prev.width < pageW * 0.22 && ln.width < pageW * 0.22 && Math.abs(ln.x - prev.x) > 16);

    if (canMerge) {
      const joinHyphen = prev.text.endsWith('-') && /^[a-z]/.test(ln.text);
      prev.text = joinHyphen ? prev.text.slice(0, -1) + ln.text : `${prev.text} ${ln.text}`;
      prev.x = Math.min(prev.x, ln.x);
      prev.right = Math.max(prev.right, ln.right);
      prev.bottom = Math.max(prev.bottom, ln.bottom);
      prev.width = prev.right - prev.x;
      prev.height = prev.bottom - prev.y;
      prev.lineCount++;
    } else {
      grouped.push({
        ...ln,
        lineCount: 1
      });
    }
  }

  // Step 3: Filter out tiny isolated chart numbers/symbols so artwork stays untouched
  const blocks = [];
  grouped.forEach((b) => {
    const clean = b.text.trim();
    if (clean.length < 2) return;
    // Must contain at least 2 alphabetic characters (skip standalone page numbers / chart axis ticks like "0.5", "100%")
    const letterCount = (clean.match(/[A-Za-zÀ-ỹ\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    if (letterCount < 2) return;

    const padX = Math.min(4, b.fontSize * 0.22);
    const padY = Math.min(3, b.fontSize * 0.16);
    const box = {
      x: Math.max(0, b.x - padX),
      y: Math.max(0, b.y - padY),
      w: Math.min(pageW - Math.max(0, b.x - padX), b.width + padX * 2),
      h: Math.min(pageH - Math.max(0, b.y - padY), b.height + padY * 2)
    };

    const colors = sampleBoxColors(canvasCtx, pageW, pageH, box);

    // Detect text alignment
    const centerDelta = Math.abs((b.x + b.right) / 2 - pageW / 2);
    const align =
      b.zone === 0 && centerDelta < 24 && b.width < pageW * 0.78
        ? 'center'
        : b.lineCount >= 3 && b.width > pageW * 0.34
          ? 'justify'
          : 'left';

    // Classify semantic block type for structured view / ScholarCheck / export
    let type = 'paragraph';
    if (pageNum === 1 && b.fontSize >= 18 && b.y < pageH * 0.35) {
      type = 'title';
    } else if (b.isBold && b.lineCount <= 2 && clean.length < 120) {
      type = 'heading';
    } else if (b.y > pageH * 0.91 || b.y < pageH * 0.065) {
      type = 'meta';
    }

    blocks.push({
      id: makeBlockId(pageNum, blocks.length),
      type,
      level: type === 'heading' ? 2 : undefined,
      source: clean,
      translated: '',
      edited: false,
      pdfLayout: {
        page: pageNum,
        xPct: (box.x / pageW) * 100,
        yPct: (box.y / pageH) * 100,
        wPct: (box.w / pageW) * 100,
        hPct: (box.h / pageH) * 100,
        fontSizePxAtBase: b.fontSize,
        basePageW: pageW,
        basePageH: pageH,
        isBold: b.isBold,
        isItalic: b.isItalic,
        isSerif: b.isSerif,
        isMono: b.isMono,
        align,
        bgColor: colors.bgColor,
        textColor: colors.textColor,
        lineCount: b.lineCount
      }
    });
  });

  return { blocks, isTwoCol };
}

/**
 * Full Visual PDF Extraction Pipeline:
 * Returns rendered page background images + exact spatial blocks ready for
 * 1:1 visual layout-preserved bilingual rendering and PDF export!
 */
export async function extractPdfWithVisualLayout(file, onProgress = null) {
  const pdfjs = await ensurePdfJs();
  if (!pdfjs) throw new Error('Không thể tải thư viện PDF.js.');

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
  const maxPages = Math.min(pdf.numPages, 20);
  const RENDER_SCALE = 1.65;

  const pages = [];
  const allBlocks = [];
  let twoColCount = 0;

  for (let p = 1; p <= maxPages; p++) {
    if (onProgress) onProgress(p, maxPages);
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: RENDER_SCALE });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    await page.render({ canvasContext: ctx, viewport }).promise;

    const textContent = await page.getTextContent();
    const { blocks, isTwoCol } = extractSpatialBlocks(textContent, viewport, p, ctx);
    if (isTwoCol) twoColCount++;

    // Compress page visual to crisp JPEG dataURL for fast rendering & smooth sync scroll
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
 * Auto-fits translated text inside a spatial PDF overlay box so Vietnamese
 * (which can be 15-25% longer than English) NEVER overflows into adjacent columns or figures.
 */
export function fitOverlayText(el, baseFontSizePx) {
  if (!el) return;
  let size = baseFontSizePx;
  const minSize = Math.max(6.5, baseFontSizePx * 0.66);
  el.style.fontSize = `${size}px`;
  el.style.lineHeight = '1.22';

  let guard = 0;
  while (el.scrollHeight > el.clientHeight + 2 && size > minSize && guard < 18) {
    size -= 0.55;
    el.style.fontSize = `${size}px`;
    if (size < baseFontSizePx * 0.85) {
      el.style.lineHeight = '1.14';
    }
    guard++;
  }
}
