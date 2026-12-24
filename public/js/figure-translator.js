/**
 * Figure text translation: keeps the figure image (its artwork, colours, layout) and only replaces the
 * label text. Text positions come from the PDF text layer (figTexts, in image pixel coordinates).
 *  1. translateFigureTexts(): sends the labels through the same translator as the document body.
 *  2. composeTranslatedFigure(): paints each original label over with its sampled background colour and
 *     draws the translation at the same position, with the same size / weight / colour, fitted to the box.
 */

const LETTER_RE = /\p{L}{2,}/u;
const VI_DIACRITIC_RE = /[ăâđêôơưàáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i;
const EN_COMMON_WORDS_RE = /\b(?:the|and|for|with|from|that|this|using|model|models|data|dataset|abstract|article|info|keywords|history|received|accepted|available|online|classification|learning|study|results|method|methods|pulmonary|disease|images|accuracy)\b/i;

// Clean academic table-header glossary for short standalone VI->EN labels that free MT often mistranslates out of context
const VI_TO_EN_TABLE_GLOSS = new Map([
  ['tác giả', 'Author'],
  ['tổng hợp', 'Total'],
  ['tổng cộng', 'Total'],
  ['tổng số', 'Total'],
  ['hiệu quả', 'Performance'],
  ['phương pháp', 'Method'],
  ['mô hình', 'Model'],
  ['dữ liệu', 'Dataset'],
  ['bộ dữ liệu', 'Dataset'],
  ['nguồn dữ liệu', 'Data source'],
  ['kết quả', 'Results'],
  ['độ chính xác', 'Accuracy'],
  ['ghi chú', 'Notes'],
  ['năm', 'Year'],
  ['stt', 'No.'],
  ['thông tin bài báo', 'ARTICLE INFO'],
  ['tóm tắt', 'ABSTRACT'],
  ['từ khóa', 'Keywords'],
  ['từ khóa:', 'Keywords:'],
  ['lịch sử bài báo:', 'Article history:'],
  ['ngày nhận:', 'Received:'],
  ['ngày chấp nhận:', 'Accepted:'],
  ['bình thường', 'Normal'],
  ['viêm phổi', 'Pneumonia'],
  ['lao phổi', 'Pulmonary tuberculosis']
]);

function isAlreadyEnglishLabel(text) {
  const t = String(text || '').trim();
  if (!t || VI_DIACRITIC_RE.test(t)) return false;
  // Pure ASCII with English academic words or multi-word ASCII prose (e.g. English Abstract in a Vietnamese paper)
  if (EN_COMMON_WORDS_RE.test(t)) return true;
  const words = t.split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w));
  return words.length >= 4 && /^[\x00-\x7F\u2010-\u2027\u2200-\u22FF°±×÷%]+$/.test(t);
}

export function isTranslatableFigureText(text, opts = null) {
  const t = String(text || '').trim();
  if (!LETTER_RE.test(t)) return false; // numbers, axis ticks, symbols, single letters stay as is
  if (t.includes('\uFFFD') || /\(cid:\d+\)/i.test(t)) return false; // broken subset-font glyphs: preserve original image pixels untouched!
  if (/^[A-Za-z]{1,3}\d*$/.test(t) && t === t.toUpperCase()) return false; // codes like "N", "SD", "R2"
  if (opts && opts.sourceLang === 'vi' && opts.targetLang === 'en' && isAlreadyEnglishLabel(t)) return false;
  return true;
}

/**
 * Translate all figTexts of every figure block using deduplication + bounded multi-worker concurrency.
 * translateFn(blocks) => Promise<blocks with .translated>
 */
export async function translateFigureTexts(blocks, translateFn, chunkSize = 30, concurrency = 3, langOpts = null) {
  const jobs = [];
  const uniqueOrder = [];
  const uniqueSet = new Set();
  const translatedByText = new Map();
  const isViToEn = langOpts && langOpts.sourceLang === 'vi' && langOpts.targetLang === 'en';
  for (const b of blocks) {
    if (b.type !== 'figure' || !Array.isArray(b.figTexts)) continue;
    // If an entire figure/table box is already in English inside a VI->EN paper (e.g. English ARTICLE INFO / ABSTRACT),
    // skip the ENTIRE block so stray 2-letter words like "to" never get mistranslated as Vietnamese ("big")!
    if (isViToEn) {
      const combined = b.figTexts.map((ft) => String(ft.text || '').trim()).join(' ');
      if (combined.length >= 40 && !VI_DIACRITIC_RE.test(combined) && EN_COMMON_WORDS_RE.test(combined)) {
        continue;
      }
    }
    b.figTexts.forEach((ft, i) => {
      const norm = String(ft.text || '').normalize('NFC').replace(/\s+/g, ' ').trim();
      if (!isTranslatableFigureText(norm, langOpts)) return;
      jobs.push({ b, i, key: norm });
      if (isViToEn) {
        const gloss = VI_TO_EN_TABLE_GLOSS.get(norm.toLowerCase());
        if (gloss) {
          translatedByText.set(norm, gloss);
          return;
        }
      }
      if (!uniqueSet.has(norm)) {
        uniqueSet.add(norm);
        uniqueOrder.push(norm);
      }
    });
  }
  if (!jobs.length) return blocks;

  const chunks = [];
  for (let s = 0; s < uniqueOrder.length; s += chunkSize) {
    chunks.push(uniqueOrder.slice(s, s + chunkSize));
  }

  let nextIdx = 0;
  let fatalErr = null;
  const worker = async () => {
    while (!fatalErr) {
      const ci = nextIdx++;
      if (ci >= chunks.length) break;
      const slice = chunks[ci];
      const fake = slice.map((text, k) => ({
        id: `figtxt_${ci}_${k}`,
        type: 'paragraph',
        source: text,
        translated: ''
      }));
      try {
        const res = await translateFn(fake);
        (res || []).forEach((r, k) => {
          const t = String(r?.translated || '').replace(/\s+/g, ' ').trim();
          if (t) translatedByText.set(slice[k], t);
        });
      } catch (err) {
        if (err?.status === 401) {
          fatalErr = err;
          return;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  if (fatalErr) throw fatalErr;

  const byBlock = new Map();
  jobs.forEach((j) => {
    const t = translatedByText.get(j.key);
    if (!t) return;
    if (!byBlock.has(j.b)) byBlock.set(j.b, j.b.figTexts.map((f) => ({ ...f })));
    byBlock.get(j.b)[j.i].translated = t;
  });
  return blocks.map((b) => (byBlock.has(b) ? { ...b, figTexts: byBlock.get(b) } : b));
}

/**
 * Translate the cells of native tables (type 'table', source {headers, rows}) using deduplication + parallel workers.
 * The grid, numbers and units stay as they are; only cells that contain words are sent to the translator.
 */
export async function translateTableCells(blocks, translateFn, chunkSize = 40, concurrency = 3, langOpts = null) {
  const isTable = (b) => b.type === 'table' && b.source && Array.isArray(b.source.headers);
  const cellOf = (c) => String(c == null ? '' : c);
  const isViToEn = langOpts && langOpts.sourceLang === 'vi' && langOpts.targetLang === 'en';
  const texts = new Map(); // normalized text -> original text
  const done = new Map();
  for (const b of blocks) {
    if (!isTable(b)) continue;
    const all = [...b.source.headers, ...(b.source.rows || []).flat()];
    for (const c of all) {
      const t = cellOf(c).normalize('NFC').replace(/\s+/g, ' ').trim();
      if (!t || !isTranslatableFigureText(t, langOpts)) continue;
      if (isViToEn) {
        const gloss = VI_TO_EN_TABLE_GLOSS.get(t.toLowerCase());
        if (gloss) {
          done.set(t, gloss);
          continue;
        }
      }
      if (!texts.has(t)) texts.set(t, t);
    }
  }
  if (!texts.size && !done.size) return blocks;

  const list = [...texts.keys()];
  const chunks = [];
  for (let s = 0; s < list.length; s += chunkSize) {
    chunks.push(list.slice(s, s + chunkSize));
  }
  let nextIdx = 0;
  let fatalErr = null;
  const worker = async () => {
    while (!fatalErr) {
      const ci = nextIdx++;
      if (ci >= chunks.length) break;
      const slice = chunks[ci];
      const fake = slice.map((t, k) => ({ id: `tblcell_${ci}_${k}`, type: 'paragraph', source: t, translated: '' }));
      try {
        const res = await translateFn(fake);
        (res || []).forEach((r, k) => {
          const t = String(r?.translated || '').replace(/\s+/g, ' ').trim();
          if (t) done.set(slice[k], t);
        });
      } catch (err) {
        if (err?.status === 401) {
          fatalErr = err;
          return;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  if (fatalErr) throw fatalErr;
  if (!done.size) return blocks;

  const tr = (c) => {
    const k = cellOf(c).normalize('NFC').replace(/\s+/g, ' ').trim();
    return done.has(k) ? done.get(k) : c;
  };
  return blocks.map((b) =>
    isTable(b)
      ? { ...b, translated: { headers: b.source.headers.map(tr), rows: (b.source.rows || []).map((r) => r.map(tr)) } }
      : b
  );
}

/** OCR raster figures (no PDF text layer) via ocrFn(imageUrl) => [{text, box, lines, bold}] using bounded concurrency. */
export async function ocrRasterFigures(blocks, getImageUrl, ocrFn, concurrency = 3, maxFigures = 16) {
  const todo = blocks.filter((b) => b.type === 'figure' && !b.figOcr && !(b.figTexts && b.figTexts.length)).slice(0, maxFigures);
  const out = new Map();
  let cursor = 0;
  const worker = async () => {
    while (cursor < todo.length) {
      const b = todo[cursor++];
      const url = getImageUrl(b);
      if (!url) continue;
      try {
        const img = await loadImage(url);
        const W = img.naturalWidth;
        const H = img.naturalHeight;
        if (W < 120 || H < 60 || W * H < 45000) continue; // tiny images are almost always logos / icons
        const items = await ocrFn(url);
        const figTexts = items.map((it) => {
          const [y0, x0, y1, x1] = it.box;
          const x = (x0 / 1000) * W;
          const y = (y0 / 1000) * H;
          const w = Math.max(4, ((x1 - x0) / 1000) * W);
          const h = Math.max(4, ((y1 - y0) / 1000) * H);
          return {
            x: Math.round(x),
            y: Math.round(y),
            w: Math.round(w),
            h: Math.round(h),
            text: it.text,
            fs: Math.round((h / (it.lines * 1.15)) * 0.85 * 10) / 10,
            bold: it.bold,
            italic: false,
            align: it.lines >= 2 ? 'left' : 'center'
          };
        });
        out.set(b.id, { figOcr: true, figTexts: figTexts.length ? figTexts : undefined });
      } catch (err) {
        if (err?.status === 401) throw err;
        if (err?.noOcr || err?.status === 429) {
          cursor = todo.length; // OCR unavailable (no key anywhere): stop asking
          return;
        }
        // leave unmarked so a later run can retry
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  return blocks.map((b) => (out.has(b.id) ? { ...b, ...out.get(b.id) } : b));
}

export function figureNeedsComposition(block) {
  return (
    block?.type === 'figure' &&
    Array.isArray(block.figTexts) &&
    block.figTexts.some((f) => f.translated && f.translated !== f.text)
  );
}

export function figureCacheKey(block) {
  return `${block.id}|${(block.figTexts || []).map((f) => f.translated || '').join('¦')}`;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function medianColor(data, w, h, x0, y0, x1, y1, pad, tableMode = false) {
  // Sample local background colour around the label box.
  // In tableMode, prioritize left/right flanks strictly within [y0+1, y1-1] so shaded table headers
  // (e.g. light-blue header bands) sample their own row shading instead of white cells above/below!
  const rs = [];
  const gs = [];
  const bs = [];
  const push = (x, y, rejectDark = false) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    if (rejectDark && 0.299 * r + 0.587 * g + 0.114 * b < 85) return; // skip black borders / glyph strokes
    rs.push(r);
    gs.push(g);
    bs.push(b);
  };
  if (tableMode) {
    const innerTop = Math.min(y1, y0 + 1);
    const innerBot = Math.max(innerTop, y1 - 1);
    for (let y = innerTop; y <= innerBot; y += 2) {
      for (let d = 1; d <= pad + 2; d++) {
        push(x0 - d, y, true);
        push(x1 + d, y, true);
      }
    }
    if (rs.length < 6) {
      // Fallback: sample light/background pixels inside the box itself (avoiding dark ink strokes)
      for (let y = innerTop; y <= innerBot; y += 2) {
        for (let x = x0; x <= x1; x += 3) {
          push(x, y, true);
        }
      }
    }
  }
  if (!rs.length) {
    for (let x = x0 - pad; x <= x1 + pad; x += 2) {
      push(x, y0 - pad, tableMode);
      push(x, y1 + pad, tableMode);
    }
    for (let y = y0; y <= y1; y += 2) {
      push(x0 - pad, y, tableMode);
      push(x1 + pad, y, tableMode);
    }
  }
  if (!rs.length) return [255, 255, 255];
  const med = (a) => a.sort((p, q) => p - q)[Math.floor(a.length / 2)];
  return [med(rs), med(gs), med(bs)];
}

function textColor(data, w, h, x0, y0, x1, y1, bg) {
  // Most distant pixels from the background inside the label box = the glyph colour
  const px = [];
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const o = (y * w + x) * 4;
      const d = Math.abs(data[o] - bg[0]) + Math.abs(data[o + 1] - bg[1]) + Math.abs(data[o + 2] - bg[2]);
      px.push([d, data[o], data[o + 1], data[o + 2]]);
    }
  }
  if (!px.length) return [0, 0, 0];
  px.sort((a, b) => b[0] - a[0]);
  const top = px.slice(0, Math.max(1, Math.floor(px.length * 0.08)));
  if (top[0][0] < 90) {
    // low contrast: pick black/white against the background
    const lum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
    return lum > 140 ? [20, 20, 20] : [255, 255, 255];
  }
  const avg = (i) => Math.round(top.reduce((s, p) => s + p[i], 0) / top.length);
  return [avg(1), avg(2), avg(3)];
}

function wrapLines(ctx, text, maxW) {
  const words = text.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (cur && ctx.measureText(test).width > maxW) {
      lines.push(cur);
      cur = w;
    } else cur = test;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Longer translations (Vietnamese is ~20% longer than English) are first squeezed horizontally by up to 20% - like the PDF Tz
 *  operator - and only then made smaller. Returns { lines, sx, fits } for text drawn at font size fs inside maxW x boxH. */
const MIN_SQUEEZE = 0.8;
function fitSqueezed(ctx, text, maxW, boxH, fs) {
  const lineH = fs * 1.14;
  const maxLines = Math.max(boxH * 1.05, lineH);
  let best = null;
  for (let sx = 1; sx >= MIN_SQUEEZE - 1e-6; sx -= 0.05) {
    const lines = wrapLines(ctx, text, maxW / sx);
    const fits = lines.length * lineH <= maxLines && lines.every((l) => ctx.measureText(l).width * sx <= maxW + 0.5);
    best = { lines, sx: Math.max(MIN_SQUEEZE, Math.round(sx * 100) / 100), fits };
    if (fits) return best;
  }
  return best;
}

/**
 * Table images: labels may use the free space up to the neighbouring cell, keep the column's alignment (left or centred),
 * and share one font size per column so the table stays tidy after translation.
 */
function drawTableLabels(ctx, prepared, allTexts, W, fontFamily, stats = null) {
  const tol = Math.max(6, W * 0.012);
  const boxes = allTexts.map((f) => ({ ref: f, x0: f.x, x1: f.x + f.w, y0: f.y, y1: f.y + f.h, cx: f.x + f.w / 2 }));
  const info = prepared.map((p) => {
    const { f, x0, y0, x1, y1 } = p;
    const cx = (x0 + x1) / 2;
    const boxW = Math.max(8, x1 - x0);
    const boxH = Math.max(8, y1 - y0);
    const baseFs = Math.max(6, f.fs || boxH * 0.8);
    let leftCount = 0;
    let centerCount = 0;
    for (const b of boxes) {
      if (Math.abs(b.x0 - x0) <= tol) leftCount++;
      if (Math.abs(b.cx - cx) <= tol) centerCount++;
    }
    const multiLine = boxH > baseFs * 1.9;
    const align = f.align === 'left' && multiLine ? 'left' : leftCount > centerCount ? 'left' : 'center';
    let rn = W - 2;
    let ln = 2;
    for (const b of boxes) {
      if (b.ref === f) continue;
      const ov = Math.min(b.y1, y1) - Math.max(b.y0, y0);
      if (ov < 0.4 * Math.min(y1 - y0, b.y1 - b.y0)) continue;
      if (b.x0 >= x1 - 2) rn = Math.min(rn, b.x0);
      else if (b.x1 <= x0 + 2) ln = Math.max(ln, b.x1);
    }
    const gap = Math.max(12, baseFs * 1.1);
    const sidePad = Math.max(8, baseFs * 0.65);
    let maxW;
    if (multiLine) {
      maxW = Math.min(boxW + 2, Math.max(boxW * 0.85, rn - x0 - sidePad));
    } else if (align === 'left') {
      const avail = rn - x0 - gap;
      maxW = avail > 12 ? Math.min(Math.max(boxW + 2, avail), avail) : boxW;
    } else {
      const availCentered = 2 * Math.min(cx - ln - sidePad, rn - cx - sidePad);
      const availTotal = rn - ln - gap;
      maxW = availCentered > 12 ? Math.min(availCentered, availTotal) : Math.max(8, Math.min(boxW, availTotal));
    }
    const anchor = align === 'left' ? x0 : cx;
    return { p, f, x0, y0, x1, y1, cx, boxW, boxH, baseFs, align, maxW: Math.min(maxW, W - 4), anchor, multiLine, weight: f.bold ? 'bold ' : '', style: f.italic ? 'italic ' : '' };
  });
  const fitFs = (it, startFs) => {
    let fs = startFs;
    let lines = [];
    const minFs = it.baseFs * 0.55;
    for (;;) {
      ctx.font = `${it.style}${it.weight}${fs}px ${fontFamily}`;
      const r = fitSqueezed(ctx, it.f.translated, it.maxW, it.boxH, fs);
      if (r.fits || fs <= minFs) break;
      fs -= 0.5;
    }
    return fs;
  };
  for (const it of info) it.fs = fitFs(it, it.baseFs);
  // one font size per column (same alignment, same anchor position, same base size)
  const groups = new Map();
  for (const it of info) {
    const key = `${it.align}|${Math.round(it.anchor / tol)}|${Math.round(it.baseFs)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  for (const g of groups.values()) {
    const common = Math.min(...g.map((it) => it.fs));
    for (const it of g) it.fs = it.multiLine ? it.fs : common;
  }
  for (const it of info) {
    ctx.font = `${it.style}${it.weight}${it.fs}px ${fontFamily}`;
    const fit = fitSqueezed(ctx, it.f.translated, it.maxW, it.boxH, it.fs);
    const lines = fit.lines;
    const lineH = it.fs * 1.14;
    if (stats) stats.push({ kind: 'table', ratio: it.fs / it.baseFs, over: !fit.fits, sx: fit.sx, text: it.f.translated.slice(0, 40) });
    const startY = it.y0 + it.boxH / 2 - (lines.length * lineH) / 2;
    const { fg } = it.p;
    ctx.fillStyle = `rgb(${fg[0]},${fg[1]},${fg[2]})`;
    ctx.textBaseline = 'top';
    ctx.textAlign = it.align;
    const half = it.maxW / 2;
    const drawX = it.align === 'left' ? Math.max(1, it.x0) : Math.min(W - 1 - half, Math.max(half + 1, it.cx));
    ctx.save();
    ctx.translate(drawX, 0);
    ctx.scale(fit.sx, 1);
    lines.forEach((l, i) => ctx.fillText(l, 0, startY + i * lineH));
    ctx.restore();
  }
}

/**
 * Edge-aware gradient/grid inpainting for erasing original text labels inside diagrams, charts & shaded figures.
 * Rejects dark border/arrow outlier pixels around the box so nearby flowchart strokes never smear across the fill,
 * and smoothly interpolates gradients/shaded bands when the local background is non-uniform.
 */
function eraseLabelEdgeAware(ctx, data, W, H, x0, y0, x1, y1, bg, tableMode = false) {
  const pad = tableMode ? 0 : 1;
  const rx0 = Math.max(0, x0 - pad);
  const ry0 = Math.max(0, y0 - pad);
  const rx1 = Math.min(W - 1, x1 + pad);
  const ry1 = Math.min(H - 1, y1 + pad);
  const rw = rx1 - rx0 + 1;
  const rh = ry1 - ry0 + 1;
  if (rw <= 0 || rh <= 0) return;

  // In tableMode, trim top/bottom rows that are continuous horizontal table borders so rules stay crisp
  let eraseY0 = ry0;
  let eraseY1 = ry1;
  if (tableMode && rh > 4) {
    const isRuleRow = (y) => {
      let dark = 0;
      const step = Math.max(1, Math.floor(rw / 24));
      let count = 0;
      for (let x = rx0; x <= rx1; x += step) {
        const o = (y * W + x) * 4;
        const lum = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
        if (lum < 120) dark++;
        count++;
      }
      return count > 0 && dark / count >= 0.72;
    };
    while (eraseY0 < eraseY1 - 2 && isRuleRow(eraseY0)) eraseY0++;
    while (eraseY1 > eraseY0 + 2 && isRuleRow(eraseY1)) eraseY1--;
  }
  const effH = eraseY1 - eraseY0 + 1;

  const sampleEdge = (x, y) => {
    const cx = Math.max(0, Math.min(W - 1, x));
    const cy = Math.max(0, Math.min(H - 1, y));
    const o = (cy * W + cx) * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    // Reject dark border strokes / arrows far from the median background color
    const dist = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
    return dist > 85 ? bg : [r, g, b];
  };

  // Measure whether the surrounding ring actually has a noticeable gradient / colour variation
  const topRow = [];
  const botRow = [];
  let maxDiff = 0;
  if (!tableMode) {
    for (let dx = 0; dx < rw; dx++) {
      const tc = sampleEdge(rx0 + dx, eraseY0 - 1);
      const bc = sampleEdge(rx0 + dx, eraseY1 + 1);
      topRow.push(tc);
      botRow.push(bc);
      const d = Math.abs(tc[0] - bc[0]) + Math.abs(tc[1] - bc[1]) + Math.abs(tc[2] - bc[2]);
      if (d > maxDiff) maxDiff = d;
    }
  }

  // Uniform solid background (and shaded table cells) -> fast exact fillRect with sampled cell colour
  if (tableMode || maxDiff < 18 || rw * effH > 160000) {
    ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
    ctx.fillRect(rx0, eraseY0, rw, effH);
    return;
  }

  // Gradient / shaded plot background -> smooth bilinear edge interpolation
  const leftCol = [];
  const rightCol = [];
  for (let dy = 0; dy < effH; dy++) {
    leftCol.push(sampleEdge(rx0 - 1, eraseY0 + dy));
    rightCol.push(sampleEdge(rx1 + 1, eraseY0 + dy));
  }

  const patch = ctx.createImageData(rw, effH);
  const out = patch.data;
  const invW = rw > 1 ? 1 / (rw - 1) : 0;
  const invH = effH > 1 ? 1 / (effH - 1) : 0;

  for (let dy = 0; dy < effH; dy++) {
    const ty = dy * invH;
    const lc = leftCol[dy];
    const rc = rightCol[dy];
    for (let dx = 0; dx < rw; dx++) {
      const tx = dx * invW;
      const tc = topRow[dx];
      const bc = botRow[dx];
      const o = (dy * rw + dx) * 4;
      for (let c = 0; c < 3; c++) {
        const horiz = lc[c] * (1 - tx) + rc[c] * tx;
        const vert = tc[c] * (1 - ty) + bc[c] * ty;
        out[o + c] = Math.round((horiz + vert) * 0.5);
      }
      out[o + 3] = 255;
    }
  }
  ctx.putImageData(patch, rx0, eraseY0);
}

/**
 * Deduplicate overlapping figTexts (Non-Maximum Suppression by area):
 * Prevents legacy/corrupted documents that stored both a full paragraph box and overlapping inline word boxes
 * from painting garbled text on top of each other.
 */
export function dedupeOverlappingFigTexts(items) {
  if (!Array.isArray(items) || items.length <= 1) return items || [];
  const sorted = [...items].sort((a, b) => (b.w * b.h) - (a.w * a.h));
  const kept = [];
  for (const cand of sorted) {
    const cArea = Math.max(1, cand.w * cand.h);
    const overlapsLarger = kept.some((k) => {
      const ix = Math.min(cand.x + cand.w, k.x + k.w) - Math.max(cand.x, k.x);
      const iy = Math.min(cand.y + cand.h, k.y + k.h) - Math.max(cand.y, k.y);
      if (ix <= 0 || iy <= 0) return false;
      return (ix * iy) / cArea > 0.3;
    });
    if (!overlapsLarger) kept.push(cand);
  }
  // Restore top-to-bottom, left-to-right reading order
  kept.sort((a, b) => a.y - b.y || a.x - b.x);
  return kept;
}

function isEchoNoiseOverlay(f) {
  const src = String(f?.text || '').trim();
  const tr = String(f?.translated || '').trim();
  if (!src || !tr) return false;
  // Detect corrupted single-word echo translations like "people" -> "people. people" or "die" -> "die. die"
  const m = tr.match(/^([A-Za-zÀ-ỹ]{2,20})[.,;:!?\s]+\1\.?$/i);
  if (m && src.split(/\s+/).length === 1) return true;
  return false;
}

export async function composeTranslatedFigure(imageUrl, figTexts, fontFamily = 'Arial, "Segoe UI", sans-serif', opts = {}) {
  const img = await loadImage(imageUrl);
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, W, H).data; // pristine copy for sampling

  const tableMode = Boolean(opts && opts.tableMode);
  const allBoxes = Array.isArray(figTexts) ? figTexts : [];
  const rawItems = allBoxes.filter((f) => {
    if (!f.translated || f.translated === f.text) return false;
    if (isEchoNoiseOverlay(f)) return false;
    // Never overwrite a tiny 1-word fragment that sits inside a LARGER UNTRANSLATED box (e.g. "to"->"big" inside an English Abstract!)
    const fArea = Math.max(1, f.w * f.h);
    const insideLargerUntranslated = allBoxes.some((other) => {
      if (other === f || (other.translated && other.translated !== other.text)) return false;
      const oArea = Math.max(1, other.w * other.h);
      if (oArea <= fArea * 2.5) return false;
      const ix = Math.min(f.x + f.w, other.x + other.w) - Math.max(f.x, other.x);
      const iy = Math.min(f.y + f.h, other.y + other.h) - Math.max(f.y, other.y);
      return ix > 0 && iy > 0 && (ix * iy) / fArea > 0.35;
    });
    if (insideLargerUntranslated) return false;
    // Never overwrite misplaced horizontal boxes derived from rotated vertical Y-axis labels on older extractions
    if (!tableMode && /^(?:Intensity|Transmittance|Absorbance|Magnetization|Reflectance|Conductivity)\b/i.test(String(f.text || '').trim()) && f.w > f.h * 2.2) {
      return false;
    }
    return true;
  });
  const items = dedupeOverlappingFigTexts(rawItems);

  // Pass 1: erase every original label using edge-aware background/gradient inpainting
  const prepared = items.map((f) => {
    const x0 = Math.floor(f.x);
    const y0 = Math.floor(f.y);
    const x1 = Math.ceil(f.x + f.w);
    const y1 = Math.ceil(f.y + f.h);
    const bg = medianColor(data, W, H, x0, y0, x1, y1, 2, tableMode);
    const fg = textColor(data, W, H, x0, y0, x1, y1, bg);
    eraseLabelEdgeAware(ctx, data, W, H, x0, y0, x1, y1, bg, tableMode);
    return { f, bg, fg, x0, y0, x1, y1 };
  });

  if (tableMode) {
    drawTableLabels(ctx, prepared, items, W, fontFamily, opts.fitStats || null);
    return takeImage(canvas);
  }

  // Pass 2: draw translations with same weight/style/colour/rotation, fitted to the original box
  for (const { f, fg, x0, y0, x1, y1 } of prepared) {
    const boxW = Math.max(8, x1 - x0);
    const boxH = Math.max(8, y1 - y0);
    const explicitAngle = Number(f.angle) || 0;
    const inferredVertical = !explicitAngle && boxH > boxW * 2.5 && String(f.text || '').trim().length >= 4 && (f.fs || 12) <= boxW * 1.15;
    const angleDeg = Math.abs(explicitAngle) >= 20 ? explicitAngle : inferredVertical ? -90 : 0;
    const isRotated = Math.abs(angleDeg) >= 20;

    const spanW = isRotated && Math.abs(angleDeg) >= 60 ? boxH : boxW;
    const spanH = isRotated && Math.abs(angleDeg) >= 60 ? boxW : boxH;
    const baseFs = Math.max(6, f.fs || spanH * 0.8);
    const weight = f.bold ? 'bold ' : '';
    const style = f.italic ? 'italic ' : '';
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const align = isRotated ? 'center' : f.align === 'left' ? 'left' : 'center';
    const maxW = isRotated
      ? Math.min(Math.max(W, H) - 4, Math.max(spanW * 1.15, spanW + 10))
      : Math.min(W - 4, align === 'left' || spanH > baseFs * 1.9 ? spanW + 2 : Math.max(spanW * 1.25, spanW + 12));

    let fs = baseFs;
    let lines = [];
    const minFs = Math.max(4.5, baseFs * 0.42);
    let fitSx = 1;
    for (;;) {
      ctx.font = `${style}${weight}${fs}px ${fontFamily}`;
      const r = fitSqueezed(ctx, f.translated, maxW, spanH, fs);
      lines = r.lines;
      fitSx = r.sx;
      if (r.fits || fs <= minFs) break;
      fs -= 0.5;
    }
    const lineH = fs * 1.14;
    const totalH = lines.length * lineH;
    ctx.fillStyle = `rgb(${fg[0]},${fg[1]},${fg[2]})`;
    ctx.textBaseline = 'top';
    ctx.textAlign = align;
    ctx.font = `${style}${weight}${fs}px ${fontFamily}`;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 1);
    const squeeze = widest * fitSx > maxW ? Math.max(0.55, maxW / widest) : fitSx;
    if (opts && opts.fitStats) {
      opts.fitStats.push({
        kind: isRotated ? 'figure-rotated' : 'figure',
        ratio: fs / baseFs,
        squeeze,
        over: widest * squeeze > maxW + 0.5,
        tall: lines.length * lineH > Math.max(spanH * 1.05, lineH),
        text: f.translated.slice(0, 40)
      });
    }

    if (isRotated) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((angleDeg * Math.PI) / 180);
      if (squeeze < 1) ctx.scale(squeeze, 1);
      const localStartY = -totalH / 2;
      lines.forEach((l, i) => ctx.fillText(l, 0, localStartY + i * lineH));
      ctx.restore();
    } else {
      const startY = y0 + boxH / 2 - totalH / 2;
      const half = Math.min(maxW, W - 2) / 2;
      const drawX = align === 'left' ? Math.max(1, x0) : Math.min(W - 1 - half, Math.max(half + 1, cx));
      if (squeeze < 1) {
        ctx.save();
        ctx.translate(drawX, 0);
        ctx.scale(squeeze, 1);
        lines.forEach((l, i) => ctx.fillText(l, 0, startY + i * lineH));
        ctx.restore();
      } else {
        lines.forEach((l, i) => ctx.fillText(l, drawX, startY + i * lineH));
      }
    }
  }
  return takeImage(canvas);
}

/** The finished PNG; the canvas is freed right after (iOS caps the memory of all canvases together). */
function takeImage(canvas) {
  const url = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 0;
  return url;
}
