/**
 * True Visual PDF Layout-Preservation Engine v2
 * - Renders original PDF pages at high DPI via PDF.js <canvas>
 * - Extracts REAL embedded PDF font metadata via `page.commonObjs.get(fontName)`
 *   (true Bold, true Italic, true Serif vs Sans-Serif vs Mono, exact font stack with Vietnamese support)
 * - Samples true local background & foreground colors directly from the rendered PDF canvas
 * - Separates Bold titles, Bold authors, Italic affiliations, and single-line headings cleanly
 * - Auto-fits translated text inside original bounding boxes with safe single-line heading headroom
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

  let bestDist = 0;
  let fgR = bgLuma < 128 ? 255 : 20;
  let fgG = bgLuma < 128 ? 255 : 24;
  let fgB = bgLuma < 128 ? 255 : 33;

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

/**
 * Extracts REAL embedded font descriptors (name, bold, italic, serif/sans/mono)
 * from PDF.js's loaded `page.commonObjs` font table instead of opaque `g_d0_f1` IDs.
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
  // Strip subset prefix like "ABCDEF+"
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

  // Pick a crisp Vietnamese-complete web/system font matching the PDF's real typeface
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

  return {
    realFontName: cleanName,
    isBold,
    isItalic,
    isMono,
    isSerif,
    cssFontFamily
  };
}

/**
 * Groups PDF.js text items on a page into clean spatial blocks
 * preserving exact Bold/Italic transitions, columns, headings, and affiliations.
 */
function extractSpatialBlocks(page, textContent, viewport, pageNum, canvasCtx) {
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
    const y = tx[5] - fontSize * 0.88;

    if (y < -10 || y > pageH + 10 || x < -10 || x > pageW + 10) continue;

    const styleObj = styles[item.fontName] || {};
    const fontMeta = resolveRealFontMeta(page, item, styleObj);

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

  // Step 1: Assemble horizontal line segments FIRST (before column detection!)
  // Two spans merge into the same line if they share baseline & have normal word spacing (not a wide column gutter)
  const sorted = [...rawItems].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];

  for (const item of sorted) {
    let matchedLine = null;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 16); i--) {
      const ln = lines[i];
      const sameBaseline =
        Math.abs(item.y - ln.y) <= Math.max(4.5, Math.min(item.fontSize, ln.fontSize) * 0.5);
      const horizGap = item.x - ln.right;
      // Normal word spacing is <= 1.4x fontSize; a true 2-column gutter is wider (>= 1.8x fontSize / ~24px)
      const maxGap = Math.max(item.fontSize * 1.5, 19);
      if (sameBaseline && horizGap >= -item.fontSize * 0.7 && horizGap <= maxGap) {
        matchedLine = ln;
        break;
      }
    }

    if (matchedLine) {
      // Detect superscript affiliation digits next to words (e.g. "1" + "Faculty" -> "1 Faculty")
      const isSupBoundary =
        /^\d+$/.test(matchedLine.text.trim()) ||
        (matchedLine.fontSize > item.fontSize * 1.25 && /^\d/.test(item.str));
      const needSpace =
        isSupBoundary ||
        (!matchedLine.text.endsWith(' ') &&
          !matchedLine.text.endsWith('-') &&
          !item.str.startsWith(' ') &&
          item.x - matchedLine.right > item.fontSize * 0.12);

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
    // Character-weighted average font size (prevents 1 tall glyph from inflating the whole line!)
    ln.fontSize = ln.fontSizeSum / Math.max(1, ln.totalChars);
    ln.width = Math.max(4, ln.right - ln.x);
    ln.height = Math.max(ln.fontSize * 1.15, ln.bottom - ln.y);
    ln.isBold = ln.boldChars / Math.max(1, ln.totalChars) > 0.55;
    ln.isItalic = ln.italicChars / Math.max(1, ln.totalChars) > 0.58;
  }

  // Accurate 2-column detection on ASSEMBLED LINES (not raw word spans!)
  // Single-column papers have lines crossing the center `midX`, whereas true 2-column papers have an empty center gutter.
  const bodyLines = lines.filter((ln) => ln.y > pageH * 0.14 && ln.y < pageH * 0.88 && ln.text.length > 6);
  const crossingCenter = bodyLines.filter((ln) => ln.x < midX - 18 && ln.right > midX + 18);
  const leftColLines = bodyLines.filter((ln) => ln.right <= midX + 6);
  const rightColLines = bodyLines.filter((ln) => ln.x >= midX - 6);
  const isTwoCol =
    leftColLines.length >= 6 &&
    rightColLines.length >= 6 &&
    crossingCenter.length < Math.min(leftColLines.length, rightColLines.length) * 0.35;

  // Sort top-to-bottom first so short last lines of full-width paragraphs inherit their parent's zone!
  lines.sort((a, b) => a.y - b.y || a.x - b.x);

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!isTwoCol) {
      ln.zone = 0;
      continue;
    }

    if (ln.width > pageW * 0.52 || (ln.x < midX - 18 && ln.right > midX + 18)) {
      ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
    } else {
      // Check if this short line is actually the trailing last line of a full-width paragraph right above it!
      const above = i > 0 ? lines[i - 1] : null;
      const isTrailingFullWidthLine =
        above &&
        (above.zone === 0 || above.zone === 3) &&
        ln.y - above.bottom <= above.fontSize * 1.25 &&
        Math.abs(ln.x - above.x) <= Math.max(36, above.fontSize * 2.5);

      if (isTrailingFullWidthLine) {
        ln.zone = above.zone;
      } else if (ln.right < midX + 12) {
        ln.zone = 1;
      } else if (ln.x > midX - 12) {
        ln.zone = 2;
      } else {
        ln.zone = ln.y < pageH * 0.45 ? 0 : 3;
      }
    }
  }

  lines.sort((a, b) => a.zone - b.zone || a.y - b.y || a.x - b.x);

  // Step 2: Cluster adjacent lines into continuous flowing paragraphs
  // Handles first-line indents, mid-sentence continuations, and prevents random awkward line splits!
  const grouped = [];
  for (const ln of lines) {
    if (!ln.text) continue;
    const prev = grouped[grouped.length - 1];

    const isMetaBoundary =
      /^(ISSN|DOI|Journal Homepage|Corresponding Author|E-mail|Keywords|JEL|ARTICLE INFO|\|\s*[A-Z]{3,})/i.test(ln.text) ||
      /^(ISSN|DOI|Journal Homepage|Corresponding Author)/i.test(prev?.text || '') ||
      (ln.isItalic && /^\d\s+[A-Z]/.test(ln.text));

    const isNewNumberedHeading =
      ln.isBold && /^(\d+(\.\d+)*\.?\s+[A-Z]|Table\s+\d|Figure\s+\d|Appendix)/i.test(ln.text);

    const verticalGap = prev ? ln.y - prev.bottom : 999;
    const similarFont = prev && Math.abs(prev.fontSize - ln.fontSize) <= Math.max(2.0, prev.fontSize * 0.16);
    const sameLeftOrIndentedFirstLine =
      prev &&
      (Math.abs(ln.x - prev.x) <= Math.max(36, prev.fontSize * 2.6) ||
        // Classic academic first-line paragraph indent (line 1 starts slightly right of line 2)
        (prev.lineCount === 1 && prev.x > ln.x && prev.x - ln.x <= prev.fontSize * 5.2) ||
        Math.abs((ln.x + ln.right) / 2 - (prev.x + prev.right) / 2) <= 26);

    // Mid-sentence continuation: previous line did NOT end with period/question/exclamation/colon
    const midSentenceContinuation =
      prev &&
      !prev.isBold &&
      !ln.isBold &&
      !/[.?!:]$/.test(prev.text) &&
      verticalGap <= prev.fontSize * 1.15;

    const styleMatches =
      prev &&
      prev.isBold === ln.isBold &&
      (prev.isItalic === ln.isItalic || midSentenceContinuation);

    const canMerge =
      prev &&
      !isMetaBoundary &&
      !isNewNumberedHeading &&
      prev.zone === ln.zone &&
      similarFont &&
      styleMatches &&
      verticalGap <= prev.fontSize * (midSentenceContinuation ? 1.15 : 0.92) &&
      verticalGap >= -prev.fontSize * 0.4 &&
      sameLeftOrIndentedFirstLine &&
      !(prev.width < pageW * 0.22 && ln.width < pageW * 0.22 && Math.abs(ln.x - prev.x) > 16);

    if (canMerge) {
      const joinHyphen = prev.text.endsWith('-') && /^[a-z]/.test(ln.text);
      prev.text = (joinHyphen ? prev.text.slice(0, -1) + ln.text : `${prev.text} ${ln.text}`).replace(/\s+/g, ' ').trim();
      prev.x = Math.min(prev.x, ln.x);
      prev.right = Math.max(prev.right, ln.right);
      prev.bottom = Math.max(prev.bottom, ln.bottom);
      prev.width = prev.right - prev.x;
      prev.height = prev.bottom - prev.y;
      prev.fontSizeSum = (prev.fontSizeSum || prev.fontSize * prev.totalChars) + ln.fontSizeSum;
      prev.totalChars += ln.totalChars;
      prev.fontSize = prev.fontSizeSum / Math.max(1, prev.totalChars);
      prev.lineCount++;
    } else {
      grouped.push({
        ...ln,
        lineCount: 1
      });
    }
  }

  // Step 3: Build spatial blocks with true colors, headroom for 1-line headings, and clean semantic tags
  const blocks = [];
  grouped.forEach((b) => {
    const clean = b.text.trim();
    if (clean.length < 2) return;
    const letterCount = (clean.match(/[A-Za-zÀ-ỹ\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    if (letterCount < 2) return;

    const padX = Math.min(4, b.fontSize * 0.22);
    const padY = Math.min(3, b.fontSize * 0.16);
    const boxX = Math.max(0, b.x - padX);
    const boxY = Math.max(0, b.y - padY);

    // Give single-line blocks safe horizontal headroom (up to nearest sibling on the same row or column margin)
    // so short headings or standalone captions never clip onto a second hidden line
    let extraW = 0;
    if (b.lineCount === 1 && b.width < pageW * 0.55) {
      const colLimit = b.zone === 1 ? midX - 10 : pageW - 24;
      const maxExpand = b.isBold ? pageW * 0.18 : pageW * 0.12;
      extraW = Math.min(maxExpand, Math.max(0, colLimit - (b.right + padX)));
    }

    const box = {
      x: boxX,
      y: boxY,
      w: Math.min(pageW - boxX, b.width + padX * 2 + extraW),
      h: Math.min(pageH - boxY, b.height + padY * 2)
    };

    const colors = sampleBoxColors(canvasCtx, pageW, pageH, {
      x: boxX,
      y: boxY,
      w: Math.min(pageW - boxX, b.width + padX * 2),
      h: box.h
    });

    const centerDelta = Math.abs((b.x + b.right) / 2 - pageW / 2);
    const align =
      b.zone === 0 && centerDelta < 24 && b.width < pageW * 0.78
        ? 'center'
        : b.lineCount >= 3 && b.width > pageW * 0.34
          ? 'justify'
          : 'left';

    const lettersOnly = clean.replace(/[^A-Za-z]/g, '');
    const isAllCaps = lettersOnly.length >= 4 && lettersOnly === lettersOnly.toUpperCase();

    // Detect non-translatable metadata lines (ISSN, DOI, URL, pure author/email)
    const isIdentifierLine = /^(ISSN:|DOI:|Journal Homepage:|http|www\.)/i.test(clean);

    let type = 'paragraph';
    if (pageNum === 1 && b.fontSize >= 17 && b.y < pageH * 0.38 && b.isBold) {
      type = 'title';
    } else if (isIdentifierLine) {
      type = 'meta';
    } else if (b.isBold && b.lineCount <= 2 && clean.length < 130) {
      type = 'heading';
    } else if (b.y > pageH * 0.92) {
      type = 'meta';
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
        fontSizePxAtBase: b.fontSize,
        basePageW: pageW,
        basePageH: pageH,
        isBold: b.isBold,
        isItalic: b.isItalic,
        isSerif: b.isSerif,
        isMono: b.isMono,
        isAllCaps,
        cssFontFamily: b.cssFontFamily,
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
 * Full Visual PDF Extraction Pipeline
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

  for (let p = 1; p <= maxPages; p++) {
    if (onProgress) onProgress(p, maxPages);
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: RENDER_SCALE });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // Rendering first ensures PDF.js populates `page.commonObjs` with all real embedded font descriptors!
    await page.render({ canvasContext: ctx, viewport }).promise;

    const textContent = await page.getTextContent();
    const { blocks, isTwoCol } = extractSpatialBlocks(page, textContent, viewport, p, ctx);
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

  // Normalize document-wide body paragraph font size so paragraphs NEVER look weirdly big/small next to each other
  const bodyFontSamples = allBlocks
    .filter((b) => b.type === 'paragraph' && (b.pdfLayout?.lineCount || 1) >= 2)
    .map((b) => b.pdfLayout.fontSizePxAtBase);
  if (bodyFontSamples.length >= 3) {
    const canonicalBodyFont = median(bodyFontSamples);
    for (const b of allBlocks) {
      if (b.type === 'paragraph' && b.pdfLayout) {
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
 * Harmonized auto-fit for PDF overlay boxes:
 * - First tightens line-height smoothly (1.22 -> 1.12) while preserving exact uniform font size
 * - Caps font shrinkage at a gentle 85% floor so neighboring paragraphs never look inconsistently huge vs tiny!
 */
export function fitOverlayText(el, baseFontSizePx) {
  if (!el) return;
  let size = baseFontSizePx;
  const minSize = Math.max(7.5, baseFontSizePx * 0.84);
  el.style.fontSize = `${size.toFixed(2)}px`;
  el.style.lineHeight = '1.22';

  if (el.scrollHeight <= el.clientHeight + 2) return;

  // Step 1: tighten line-height gently before shrinking font size
  for (const lh of ['1.17', '1.13', '1.09']) {
    el.style.lineHeight = lh;
    if (el.scrollHeight <= el.clientHeight + 2) return;
  }

  // Step 2: subtle harmonized font-size adjustment (never below 84% of sibling paragraphs)
  let guard = 0;
  while (el.scrollHeight > el.clientHeight + 2 && size > minSize && guard < 12) {
    size -= 0.35;
    el.style.fontSize = `${size.toFixed(2)}px`;
    guard++;
  }
}
