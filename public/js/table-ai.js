/**
 * Table AI: a small table-structure model (SLANet_plus from PaddleOCR / PaddlePaddle, Apache-2.0, ONNX, ~7.8 MB) that runs in the browser
 * through onnxruntime-web. Given the picture of ONE table it returns the grid of cells (a box per cell, spans included).
 *
 * The PDF engine already finds table regions and reads their words from the PDF text layer; what it cannot do reliably is decide which
 * words belong to the same cell (a wrapped cell with two or three lines, a header split over several lines). Here the model's cells
 * are used for exactly that: every word group inside one cell becomes ONE label, so a cell is translated as a unit and drawn back
 * in its own place (see regroupTableTexts and "Table AI" in extractPdfWithVisualLayout).
 *
 * Cost: first use downloads the model once (Cache API afterwards); about 0.5-1 s per table on the CPU (WASM). Setting the layout AI
 * selector to "off" also turns this off.
 */
import { isLowMemoryDevice } from './device-profile.mjs';
import { loadOrt, ORT_BASE, getLayoutAiMode } from './layout-ai.js';

const MODEL_URLS = [
  (typeof window !== 'undefined' && window.PPP_TABLE_MODEL_URL) ||
    'https://huggingface.co/PaddlePaddle/SLANet_plus_onnx/resolve/main/inference.onnx',
  'https://hf-mirror.com/PaddlePaddle/SLANet_plus_onnx/resolve/main/inference.onnx'
];
const MODEL_URL = MODEL_URLS[0];
const CACHE_NAME = 'ppp-table-model-v1';
const SIZE = 488;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/* Structure tokens of the model: 'sos', these, '<td></td>' (replaces '<td>'), 'eos' (see PaddleOCR TableLabelDecode, merge_no_span_structure) */
const TOKENS = (() => {
  const t = ['sos', '<thead>', '</thead>', '<tbody>', '</tbody>', '<tr>', '</tr>', '<td', '>', '</td>'];
  for (let n = 2; n <= 20; n++) t.push(` colspan="${n}"`);
  for (let n = 2; n <= 20; n++) t.push(` rowspan="${n}"`);
  t.push('<td></td>', 'eos');
  return t;
})();
const CELL_TOKENS = new Set(['<td', '<td></td>']);

async function fetchModelBytes() {
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(MODEL_URL);
    if (hit) return await hit.arrayBuffer();
  } catch {
    /* Cache API unavailable (private mode): download every time */
  }
  let res = null;
  let lastErr = null;
  for (const url of MODEL_URLS) {
    try {
      const r = await fetch(url);
      if (r.ok) {
        res = r;
        break;
      }
      lastErr = new Error(`table model download failed (${r.status})`);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!res) throw lastErr || new Error('table model download failed');
  const buf = await res.arrayBuffer();
  try {
    if (cache) await cache.put(MODEL_URL, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }));
  } catch {
    /* quota: fine, just not cached */
  }
  return buf;
}

/**
 * Decodes the model outputs: structure probabilities [1,L,V] and cell corners [1,L,8] (4 normalised x,y pairs in the 488x488 padded input).
 * @returns {{cells: Array<{x0:number,y0:number,x1:number,y1:number}>, rows:number}}  boxes in the units of `scale` (crop pixels)
 */
export function decodeTableStructure(probs, loc, scale) {
  const [, L, V] = probs.dims;
  const cells = [];
  let rows = 0;
  for (let t = 0; t < L; t++) {
    let best = 0;
    let bv = -1;
    for (let v = 0; v < V; v++) {
      const p = probs.data[t * V + v];
      if (p > bv) {
        bv = p;
        best = v;
      }
    }
    const tk = TOKENS[best];
    if (tk === undefined || tk === 'eos') break;
    if (tk === '<tr>') rows++;
    if (CELL_TOKENS.has(tk)) {
      const xs = [0, 2, 4, 6].map((i) => loc.data[t * 8 + i] * scale);
      const ys = [1, 3, 5, 7].map((i) => loc.data[t * 8 + i] * scale);
      cells.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }
  }
  return { cells, rows };
}

/**
 * @returns {Promise<null | ((canvas: HTMLCanvasElement, rect: {x:number,y:number,w:number,h:number}) => Promise<Array<{x0,y0,x1,y1}> | null>)>}
 *   a per-table analyser (cell boxes relative to the rect's top-left corner), or null when off / unavailable
 */
export async function createTableProvider({ mode = getLayoutAiMode(), onStatus = null } = {}) {
  if (mode === 'off' || (mode === 'auto' && isLowMemoryDevice())) return null;
  let sessPromise = null;
  const getSession = () => {
    if (!sessPromise) {
      sessPromise = (async () => {
        const ort = await loadOrt();
        ort.env.wasm.wasmPaths = ORT_BASE;
        const bytes = await fetchModelBytes();
        const sess = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
        return { ort, sess };
      })().catch((e) => {
        sessPromise = null;
        console.warn('[table-ai] unavailable:', e && e.message);
        return null;
      });
    }
    return sessPromise;
  };
  if (onStatus) onStatus('');

  const analyse = async (canvas, rect) => {
    const cw = Math.round(rect.w);
    const ch = Math.round(rect.h);
    if (cw < 40 || ch < 20) return null;
    const lib = await getSession();
    if (!lib) return null;
    const { ort, sess } = lib;
    const ratio = SIZE / Math.max(cw, ch);
    const rw = Math.max(1, Math.round(cw * ratio));
    const rh = Math.max(1, Math.round(ch * ratio));
    const c = document.createElement('canvas');
    c.width = rw;
    c.height = rh;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, rw, rh);
    g.drawImage(canvas, rect.x, rect.y, cw, ch, 0, 0, rw, rh);
    const d = g.getImageData(0, 0, rw, rh).data;
    c.width = c.height = 0;
    const plane = SIZE * SIZE;
    const f = new Float32Array(3 * plane); // zero = the padding the model was trained with (bottom / right)
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const i = (y * rw + x) * 4;
        // the model expects BGR channel order
        f[y * SIZE + x] = (d[i + 2] / 255 - MEAN[0]) / STD[0];
        f[plane + y * SIZE + x] = (d[i + 1] / 255 - MEAN[1]) / STD[1];
        f[2 * plane + y * SIZE + x] = (d[i] / 255 - MEAN[2]) / STD[2];
      }
    }
    const out = await sess.run({ [sess.inputNames[0]]: new ort.Tensor('float32', f, [1, 3, SIZE, SIZE]) });
    const outs = sess.outputNames.map((n) => out[n]);
    const probs = outs.find((t) => t.dims.length === 3 && t.dims[2] === TOKENS.length);
    const loc = outs.find((t) => t.dims.length === 3 && t.dims[2] === 8);
    if (!probs || !loc) return null;
    // the boxes are fractions of the padded square: x * max(cw, ch) gives crop pixels in both directions
    const { cells } = decodeTableStructure(probs, loc, Math.max(cw, ch));
    return cells.length >= 2 ? cells : null;
  };

  let busy = Promise.resolve();
  return (canvas, rect) => {
    const run = busy.then(() => Promise.race([analyse(canvas, rect), new Promise((res) => setTimeout(() => res(null), 25000))]));
    busy = run.catch(() => {});
    return run.catch(() => null);
  };
}

/**
 * Regroups the words of a table picture by the model's cells: every cell becomes one label (so a wrapped / multi-line cell is
 * translated as one piece and drawn in its own place). Returns null when the model's grid does not fit the words, so the caller
 * keeps its own grouping.
 * @param {Array<{x:number,y:number,w:number,h:number,text:string,fs?:number,bold?:boolean,italic?:boolean,align?:string}>} texts the RAW text-line pieces of the table (image pixels)
 * @param {Array<{x0:number,y0:number,x1:number,y1:number}>} cells model cells in the same pixels
 */
export function regroupTableTexts(texts, cells) {
  if (!Array.isArray(texts) || texts.length < 2 || !Array.isArray(cells) || cells.length < 2) return null;
  const MARGIN = 4;
  const cellOf = (t) => {
    const cx = t.x + t.w / 2;
    const cy = t.y + t.h / 2;
    let best = -1;
    let bestArea = Infinity;
    cells.forEach((c, i) => {
      if (cx >= c.x0 - MARGIN && cx <= c.x1 + MARGIN && cy >= c.y0 - MARGIN && cy <= c.y1 + MARGIN) {
        const area = (c.x1 - c.x0) * (c.y1 - c.y0);
        if (area < bestArea) {
          bestArea = area;
          best = i;
        }
      }
    });
    return best;
  };
  const owner = texts.map(cellOf);
  const unassigned = owner.filter((o) => o < 0).length;
  // a label that reaches well into a neighbouring cell on its own row means the grid and the words disagree
  let straddle = 0;
  texts.forEach((t, k) => {
    if (owner[k] < 0) return;
    cells.forEach((c, i) => {
      if (i === owner[k]) return;
      const ox = Math.min(t.x + t.w, c.x1) - Math.max(t.x, c.x0);
      const oy = Math.min(t.y + t.h, c.y1) - Math.max(t.y, c.y0);
      if (ox > Math.min(t.w, c.x1 - c.x0) * 0.4 && oy > Math.min(t.h, c.y1 - c.y0) * 0.5) straddle++;
    });
  });
  if (unassigned + straddle > Math.max(1, texts.length * 0.15)) return null;

  const groups = new Map();
  texts.forEach((t, k) => {
    const key = owner[k] >= 0 ? `c${owner[k]}` : `u${k}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  });
  // pieces of one cell that differ in type size / weight are ONLY split when they are vertically separated
  // (e.g. a bold header row strictly above body lines). Inline bold/italic/size-variant words on the same
  // lines of a paragraph MUST stay merged in one cell box so they never produce overlapping text overlays!
  const styled = [];
  for (const g of groups.values()) {
    const subs = [];
    for (const t of g) {
      const fs = t.fs || t.h;
      const sub = subs.find((s) => Boolean(s.bold) === Boolean(t.bold) && Boolean(s.italic) === Boolean(t.italic) && Math.abs(s.fs - fs) <= Math.max(1.5, s.fs * 0.1));
      if (sub) sub.items.push(t);
      else subs.push({ bold: t.bold, italic: t.italic, fs, items: [t] });
    }
    if (subs.length <= 1) {
      for (const s of subs) styled.push(s.items);
      continue;
    }
    // Check vertical intervals of each style subgroup; merge any subgroups whose vertical ranges overlap
    const ranges = subs.map((s) => ({
      items: [...s.items],
      y0: Math.min(...s.items.map((t) => t.y)),
      y1: Math.max(...s.items.map((t) => t.y + t.h))
    }));
    ranges.sort((a, b) => a.y0 - b.y0);
    const merged = [ranges[0]];
    for (let i = 1; i < ranges.length; i++) {
      const cur = ranges[i];
      const prev = merged[merged.length - 1];
      if (cur.y0 < prev.y1 - 2) {
        // Vertically overlapping style runs inside the same cell -> keep as ONE unified label
        prev.items.push(...cur.items);
        prev.y0 = Math.min(prev.y0, cur.y0);
        prev.y1 = Math.max(prev.y1, cur.y1);
      } else {
        merged.push(cur);
      }
    }
    for (const m of merged) styled.push(m.items);
  }
  const out = [];
  for (const g of styled) {
    if (g.length === 1) {
      out.push({ ...g[0], align: 'center' });
      continue;
    }
    // reading order inside the cell: text lines top to bottom, the pieces of one line left to right
    const lineTol = Math.max(3, Math.min(...g.map((t) => t.fs || t.h)) * 0.5);
    const byY = [...g].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
    const rowsInCell = [];
    for (const t of byY) {
      const row = rowsInCell.find((r) => Math.abs(r.cy - (t.y + t.h / 2)) <= lineTol);
      if (row) row.items.push(t);
      else rowsInCell.push({ cy: t.y + t.h / 2, items: [t] });
    }
    g.length = 0;
    for (const r of rowsInCell) g.push(...r.items.sort((a, b) => a.x - b.x));
    const rowStarts = rowsInCell.map((r) => r.items[0].x);
    const x = Math.min(...g.map((t) => t.x));
    const y = Math.min(...g.map((t) => t.y));
    const right = Math.max(...g.map((t) => t.x + t.w));
    const bottom = Math.max(...g.map((t) => t.y + t.h));
    const text = g
      .map((t) => t.text.trim())
      .reduce((acc, cur) => (acc.endsWith('-') && /^[a-z]/.test(cur) ? acc.slice(0, -1) + cur : `${acc} ${cur}`.trim()), '')
      .replace(/\s+/g, ' ');
    const first = g[0];
    const leftAligned = rowStarts.length >= 2 && rowStarts.every((sx) => Math.abs(sx - x) <= 3);
    out.push({
      x,
      y,
      w: right - x,
      h: bottom - y,
      text,
      fs: first.fs,
      bold: Boolean(first.bold),
      italic: Boolean(first.italic),
      align: leftAligned ? 'left' : 'center'
    });
  }
  // keep the reading order (rows top to bottom, then left to right)
  out.sort((a, b) => a.y - b.y || a.x - b.x);
  return out;
}
