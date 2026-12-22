/**
 * Figure text translation: keeps the figure image (its artwork, colours, layout) and only replaces the
 * label text. Text positions come from the PDF text layer (figTexts, in image pixel coordinates).
 *  1. translateFigureTexts(): sends the labels through the same translator as the document body.
 *  2. composeTranslatedFigure(): paints each original label over with its sampled background colour and
 *     draws the translation at the same position, with the same size / weight / colour, fitted to the box.
 */

const LETTER_RE = /\p{L}{2,}/u;

export function isTranslatableFigureText(text) {
  const t = String(text || '').trim();
  if (!LETTER_RE.test(t)) return false; // numbers, axis ticks, symbols, single letters stay as is
  if (/^[A-Za-z]{1,3}\d*$/.test(t) && t === t.toUpperCase()) return false; // codes like "N", "SD", "R2"
  return true;
}

/** Translate all figTexts of every figure block. translateFn(blocks) => Promise<blocks with .translated> */
export async function translateFigureTexts(blocks, translateFn, chunkSize = 30) {
  const jobs = [];
  for (const b of blocks) {
    if (b.type !== 'figure' || !Array.isArray(b.figTexts)) continue;
    b.figTexts.forEach((ft, i) => {
      if (isTranslatableFigureText(ft.text)) jobs.push({ b, i, text: ft.text });
    });
  }
  if (!jobs.length) return blocks;

  const results = new Map();
  for (let s = 0; s < jobs.length; s += chunkSize) {
    const slice = jobs.slice(s, s + chunkSize);
    const fake = slice.map((j, k) => ({
      id: `figtxt_${s + k}`,
      type: 'paragraph',
      source: j.text,
      translated: ''
    }));
    try {
      const res = await translateFn(fake);
      (res || []).forEach((r, k) => {
        const t = String(r?.translated || '').replace(/\s+/g, ' ').trim();
        if (t) results.set(s + k, t);
      });
    } catch (err) {
      if (err?.status === 401) throw err;
    }
  }

  const byBlock = new Map();
  jobs.forEach((j, idx) => {
    const t = results.get(idx);
    if (!t) return;
    if (!byBlock.has(j.b)) byBlock.set(j.b, j.b.figTexts.map((f) => ({ ...f })));
    byBlock.get(j.b)[j.i].translated = t;
  });
  return blocks.map((b) => (byBlock.has(b) ? { ...b, figTexts: byBlock.get(b) } : b));
}

/**
 * Translate the cells of native tables (type 'table', source {headers, rows}). The grid, numbers and units stay as they are;
 * only cells that contain words are sent to the translator. Identical cell texts are translated once.
 * translateFn(blocks) => Promise<blocks with .translated>. Returns the blocks with table.translated rebuilt.
 */
export async function translateTableCells(blocks, translateFn, chunkSize = 40) {
  const isTable = (b) => b.type === 'table' && b.source && Array.isArray(b.source.headers);
  const cellOf = (c) => String(c == null ? '' : c);
  const texts = new Map(); // normalized text -> original text
  for (const b of blocks) {
    if (!isTable(b)) continue;
    const all = [...b.source.headers, ...(b.source.rows || []).flat()];
    for (const c of all) {
      const t = cellOf(c).replace(/\s+/g, ' ').trim();
      if (t && isTranslatableFigureText(t) && !texts.has(t)) texts.set(t, t);
    }
  }
  if (!texts.size) return blocks;

  const list = [...texts.keys()];
  const done = new Map();
  for (let s = 0; s < list.length; s += chunkSize) {
    const slice = list.slice(s, s + chunkSize);
    const fake = slice.map((t, k) => ({ id: `tblcell_${s + k}`, type: 'paragraph', source: t, translated: '' }));
    try {
      const res = await translateFn(fake);
      (res || []).forEach((r, k) => {
        const t = String(r?.translated || '').replace(/\s+/g, ' ').trim();
        if (t) done.set(slice[k], t);
      });
    } catch (err) {
      if (err?.status === 401) throw err;
    }
  }
  if (!done.size) return blocks;

  const tr = (c) => {
    const k = cellOf(c).replace(/\s+/g, ' ').trim();
    return done.has(k) ? done.get(k) : c;
  };
  return blocks.map((b) =>
    isTable(b)
      ? { ...b, translated: { headers: b.source.headers.map(tr), rows: (b.source.rows || []).map((r) => r.map(tr)) } }
      : b
  );
}

/** OCR raster figures (no PDF text layer) via ocrFn(imageUrl) => [{text, box, lines, bold}] and attach figTexts. */
export async function ocrRasterFigures(blocks, getImageUrl, ocrFn, concurrency = 1, maxFigures = 12) {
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

function medianColor(data, w, h, x0, y0, x1, y1, pad) {
  // Sample a ring of pixels just outside the label box → its local background colour
  const rs = [];
  const gs = [];
  const bs = [];
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 4;
    rs.push(data[o]);
    gs.push(data[o + 1]);
    bs.push(data[o + 2]);
  };
  for (let x = x0 - pad; x <= x1 + pad; x += 2) {
    push(x, y0 - pad);
    push(x, y1 + pad);
  }
  for (let y = y0; y <= y1; y += 2) {
    push(x0 - pad, y);
    push(x1 + pad, y);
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
    const gap = baseFs * 0.3;
    let maxW;
    if (multiLine) maxW = boxW + 2;
    else if (align === 'left') maxW = Math.max(boxW + 2, rn - x0 - gap);
    else maxW = Math.max(boxW + 2, 2 * Math.min(cx - ln - gap / 2, rn - cx - gap / 2));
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

  const items = figTexts.filter((f) => f.translated && f.translated !== f.text);

  // Pass 1: erase every original label (background colour sampled locally)
  const prepared = items.map((f) => {
    const x0 = Math.floor(f.x);
    const y0 = Math.floor(f.y);
    const x1 = Math.ceil(f.x + f.w);
    const y1 = Math.ceil(f.y + f.h);
    const bg = medianColor(data, W, H, x0, y0, x1, y1, 2);
    const fg = textColor(data, W, H, x0, y0, x1, y1, bg);
    ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
    ctx.fillRect(x0 - 1, y0 - 1, x1 - x0 + 2, y1 - y0 + 2);
    return { f, bg, fg, x0, y0, x1, y1 };
  });

  if (opts && opts.tableMode) {
    drawTableLabels(ctx, prepared, figTexts, W, fontFamily, opts.fitStats || null);
    return canvas.toDataURL('image/png');
  }

  // Pass 2: draw translations with same weight/style/colour, fitted to the original box
  for (const { f, fg, x0, y0, x1, y1 } of prepared) {
    const boxW = Math.max(8, x1 - x0);
    const boxH = Math.max(8, y1 - y0);
    const baseFs = Math.max(6, f.fs || boxH * 0.8);
    const weight = f.bold ? 'bold ' : '';
    const style = f.italic ? 'italic ' : '';
    const cx = (x0 + x1) / 2;
    const align = f.align === 'left' ? 'left' : 'center';
    // Multi-line / left-aligned cell text must stay inside its own column; short centred labels may grow a little
    const maxW = Math.min(W - 4, align === 'left' || boxH > baseFs * 1.9 ? boxW + 2 : Math.max(boxW * 1.25, boxW + 12));

    let fs = baseFs;
    let lines = [];
    const minFs = Math.max(4.5, baseFs * 0.42);
    let fitSx = 1;
    for (;;) {
      ctx.font = `${style}${weight}${fs}px ${fontFamily}`;
      const r = fitSqueezed(ctx, f.translated, maxW, boxH, fs);
      lines = r.lines;
      fitSx = r.sx;
      if (r.fits || fs <= minFs) break;
      fs -= 0.5;
    }
    const lineH = fs * 1.14;
    const totalH = lines.length * lineH;
    const startY = y0 + boxH / 2 - totalH / 2;
    ctx.fillStyle = `rgb(${fg[0]},${fg[1]},${fg[2]})`;
    ctx.textBaseline = 'top';
    ctx.textAlign = align;
    const half = Math.min(maxW, W - 2) / 2;
    const drawX = align === 'left' ? Math.max(1, x0) : Math.min(W - 1 - half, Math.max(half + 1, cx));
    // still wider than its label box at the smallest size: squeeze it horizontally (never spill over the picture)
    ctx.font = `${style}${weight}${fs}px ${fontFamily}`;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 1);
    const squeeze = widest * fitSx > maxW ? Math.max(0.55, maxW / widest) : fitSx;
    if (opts && opts.fitStats) opts.fitStats.push({ kind: 'figure', ratio: fs / baseFs, squeeze, over: widest * squeeze > maxW + 0.5, tall: lines.length * lineH > Math.max(boxH * 1.05, lineH), text: f.translated.slice(0, 40) });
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
  return canvas.toDataURL('image/png');
}
