/**
 * Layout AI: a document-layout detection model (DocLayout-YOLO, DocStructBench weights, ONNX, ~75 MB) that runs entirely in the
 * browser through onnxruntime-web. It looks at the rendered page and boxes the things the PDF's text layer cannot tell us:
 * figures (also several pictures that form one figure), tables, display formulas and their equation numbers, captions.
 * The PDF engine uses those boxes to complete / correct its own rule-based detections (see "Step 2e" in pdf-layout-engine.js).
 *
 * Costs: first use downloads the model once (kept in the Cache API afterwards). On a GPU (WebGPU) a page takes about 1 s;
 * on CPU only (WASM) about 7-15 s, so "auto" mode turns the AI on only when WebGPU is available; "on" forces it, "off" disables it.
 */
import { isLowMemoryDevice } from './device-profile.mjs';
const ORT_VERSION = '1.20.1';
export const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const MODEL_URLS = [
  (typeof window !== 'undefined' && window.PPP_LAYOUT_MODEL_URL) ||
    'https://huggingface.co/wybxc/DocLayout-YOLO-DocStructBench-onnx/resolve/main/doclayout_yolo_docstructbench_imgsz1024.onnx',
  'https://hf-mirror.com/wybxc/DocLayout-YOLO-DocStructBench-onnx/resolve/main/doclayout_yolo_docstructbench_imgsz1024.onnx'
];
const MODEL_URL = MODEL_URLS[0];
const CACHE_NAME = 'ppp-layout-model-v1';
const MODE_KEY = 'ppp_layout_ai_mode';

/** DocStructBench classes */
export const LAYOUT_CLASSES = ['title', 'text', 'abandon', 'figure', 'figure_caption', 'table', 'table_caption', 'table_footnote', 'formula', 'formula_caption'];

export function getLayoutAiMode() {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return m === 'on' || m === 'off' ? m : 'auto';
  } catch {
    return 'auto';
  }
}
export function setLayoutAiMode(m) {
  try {
    localStorage.setItem(MODE_KEY, m === 'on' || m === 'off' ? m : 'auto');
  } catch {
    /* ignore */
  }
}

let ortPromise = null;
export function loadOrt() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.ort) return Promise.resolve(window.ort);
  if (!ortPromise) {
    ortPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `${ORT_BASE}ort.webgpu.min.js`;
      s.onload = () => (window.ort ? resolve(window.ort) : reject(new Error('onnxruntime-web missing')));
      s.onerror = () => reject(new Error('onnxruntime-web failed to load'));
      document.head.appendChild(s);
    }).catch((e) => {
      ortPromise = null;
      throw e;
    });
  }
  return ortPromise;
}

async function hasWebGpu() {
  try {
    if (typeof navigator === 'undefined' || !navigator.gpu) return false;
    return Boolean(await navigator.gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function fetchModelBytes(onStatus) {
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
      if (r.ok && r.body) {
        res = r;
        break;
      }
      lastErr = new Error(`model download failed (${r.status})`);
    } catch (e) {
      lastErr = e;
    }
  }
  if (!res) throw lastErr || new Error('model download failed');
  const total = Number(res.headers.get('content-length')) || 75324598;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (onStatus) onStatus(`Đang tải mô hình bố cục AI (lần đầu): ${Math.round((got / total) * 100)}% của ${Math.round(total / 1048576)} MB`);
  }
  const bytes = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    bytes.set(c, o);
    o += c.length;
  }
  try {
    if (cache) await cache.put(MODEL_URL, new Response(bytes.buffer, { headers: { 'Content-Type': 'application/octet-stream' } }));
  } catch {
    /* quota: fine, just not cached */
  }
  return bytes.buffer;
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = ix * iy;
  return inter / ((a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter || 1);
}

/**
 * @returns {Promise<null | ((canvas: HTMLCanvasElement, pageNum: number) => Promise<Array<{cls:string,score:number,x0:number,y0:number,x1:number,y1:number}> | null>)>}
 *   a per-page detector (boxes in the canvas' own pixel coordinates), or null when the AI is off / unavailable
 */
export async function createLayoutProvider({ mode = getLayoutAiMode(), onStatus = null } = {}) {
  if (mode === 'off') return null;
  const gpu = await hasWebGpu();
  // CPU-only is too slow to run silently, and on a small device the model and its buffers cost the tab; "on" forces it
  if (mode === 'auto' && (!gpu || isLowMemoryDevice())) return null;
  try {
    if (onStatus) onStatus('Đang khởi động bộ phân tích bố cục AI...');
    const ort = await loadOrt();
    ort.env.wasm.wasmPaths = ORT_BASE;
    ort.env.wasm.proxy = !gpu; // keep the page responsive when the CPU does the work
    const bytes = await fetchModelBytes(onStatus);
    let sess = null;
    let ep = 'wasm';
    if (gpu) {
      try {
        sess = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] });
        ep = 'webgpu';
      } catch {
        sess = null;
      }
    }
    if (!sess) {
      ort.env.wasm.proxy = true;
      sess = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    }
    const inName = sess.inputNames[0];

    const detect = async (canvas) => {
      const W = canvas.width;
      const H = canvas.height;
      const r = Math.min(1024 / Math.max(W, H), 1);
      const nw = Math.max(32, Math.round(W * r));
      const nh = Math.max(32, Math.round(H * r));
      const pw = Math.ceil(nw / 32) * 32;
      const ph = Math.ceil(nh / 32) * 32;
      const lc = document.createElement('canvas');
      lc.width = pw;
      lc.height = ph;
      const lx = lc.getContext('2d', { willReadFrequently: true });
      lx.fillStyle = 'rgb(114,114,114)';
      lx.fillRect(0, 0, pw, ph);
      lx.drawImage(canvas, 0, 0, nw, nh);
      const d = lx.getImageData(0, 0, pw, ph).data;
      lc.width = lc.height = 0;
      const n = pw * ph;
      const f = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        f[i] = d[i * 4] / 255;
        f[n + i] = d[i * 4 + 1] / 255;
        f[2 * n + i] = d[i * 4 + 2] / 255;
      }
      const out = await sess.run({ [inName]: new ort.Tensor('float32', f, [1, 3, ph, pw]) });
      const t = out[sess.outputNames[0]];
      const dims = t.dims;
      if (!(dims.length === 3 && dims[2] === 6)) return null;
      const dets = [];
      for (let i = 0; i < dims[1]; i++) {
        const score = t.data[i * 6 + 4];
        if (score < 0.3) continue;
        const cls = LAYOUT_CLASSES[t.data[i * 6 + 5]];
        if (!cls) continue;
        dets.push({
          cls,
          score,
          x0: Math.max(0, t.data[i * 6] / r),
          y0: Math.max(0, t.data[i * 6 + 1] / r),
          x1: Math.min(W, t.data[i * 6 + 2] / r),
          y1: Math.min(H, t.data[i * 6 + 3] / r)
        });
      }
      // 1. Per-class NMS (remove duplicate boxes of the same class on the same spot)
      dets.sort((a, b) => b.score - a.score);
      const kept = [];
      for (const dt of dets) if (!kept.some((k) => k.cls === dt.cls && iou(k, dt) > 0.65)) kept.push(dt);

      // 2. Cross-class NMS: suppress spurious text boxes trapped completely inside a strong figure/table box (e.g. flowchart labels)
      const figTableBoxes = kept.filter((k) => (k.cls === 'figure' || k.cls === 'table') && k.score >= 0.55);
      const filtered = kept.filter((dt) => {
        if (dt.cls !== 'text') return true;
        const a = Math.max(1, (dt.x1 - dt.x0) * (dt.y1 - dt.y0));
        return !figTableBoxes.some((ft) => {
          const ix = Math.max(0, Math.min(ft.x1, dt.x1) - Math.max(ft.x0, dt.x0));
          const iy = Math.max(0, Math.min(ft.y1, dt.y1) - Math.max(ft.y0, dt.y0));
          return (ix * iy) / a > 0.72;
        });
      });

      // 3. Merge overlapping/touching figure sub-fragments (e.g. multi-box vector flowcharts) within a tight gap
      const figures = filtered.filter((d) => d.cls === 'figure' && d.score >= 0.45);
      const others = filtered.filter((d) => !(d.cls === 'figure' && d.score >= 0.45));
      const mergedFigs = [];
      for (const f of figures) {
        let merged = false;
        for (const m of mergedFigs) {
          const overlapOrTouch =
            f.x0 <= m.x1 + 10 && f.x1 >= m.x0 - 10 && f.y0 <= m.y1 + 10 && f.y1 >= m.y0 - 10;
          if (!overlapOrTouch) continue;
          const nx0 = Math.min(m.x0, f.x0);
          const ny0 = Math.min(m.y0, f.y0);
          const nx1 = Math.max(m.x1, f.x1);
          const ny1 = Math.max(m.y1, f.y1);
          // Guard: never merge across > 65% of full page area (prevents merging two distant figures)
          if ((nx1 - nx0) * (ny1 - ny0) <= W * H * 0.65) {
            m.x0 = nx0;
            m.y0 = ny0;
            m.x1 = nx1;
            m.y1 = ny1;
            m.score = Math.max(m.score, f.score);
            merged = true;
            break;
          }
        }
        if (!merged) mergedFigs.push({ ...f });
      }
      return [...mergedFigs, ...others];
    };

    let busy = Promise.resolve();
    const provider = (canvas, pageNum) => {
      // one page at a time; never longer than 40 s per page (a stuck page must not freeze the whole extraction)
      const run = busy.then(() => Promise.race([detect(canvas), new Promise((res) => setTimeout(() => res(null), 40000))]));
      busy = run.catch(() => {});
      return run.catch(() => null);
    };
    provider.executionProvider = ep;
    return provider;
  } catch (err) {
    if (onStatus) onStatus('');
    console.warn('[layout-ai] unavailable:', err && err.message);
    return null;
  }
}
