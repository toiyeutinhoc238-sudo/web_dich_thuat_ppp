/**
 * In-place PDF export on the reader's computer. The file is built in a Web Worker as soon as a translation is finished (and again
 * after an edit), then kept, so clicking "PDF" is a download rather than a wait. The server export is only the fallback, for a
 * browser that cannot run the worker (old browser, blocked CDN, out of memory).
 */

const STALL_MS = 90_000; // no progress for this long = the worker is stuck (the first run also downloads MuPDF)
const MAX_KEPT_FILES = 4;
const MAX_KEPT_BYTES = 80 * 1024 * 1024;

/** Changes whenever anything that shows up in the PDF changes: the translation, the figure labels, the layout, the font. */
export function exportKey(doc, fontStyle = null) {
  const s = JSON.stringify([
    doc?.id, doc?.title, doc?.targetLang, fontStyle || '',
    (doc?.sourceMeta?.pagesMeta || []).map((p) => p?.viewRotation || 0),
    (doc?.blocks || []).map((b) => [b.id, b.type, b.translated, b.figTexts, b.pdfLayout])
  ]);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${(h >>> 0).toString(36)}-${s.length}`;
}

/** The part of a document the PDF engine reads (the big picture data URLs stay behind). */
function snapshot(doc) {
  return {
    id: doc.id,
    title: doc.title,
    targetLang: doc.targetLang,
    sourceMeta: { pagesMeta: doc.sourceMeta?.pagesMeta, docFontStyle: doc.sourceMeta?.docFontStyle },
    blocks: (doc.blocks || []).map(({ imageUrl, logoUrl, glyphCrop, ...block }) => block)
  };
}

/**
 * @param {object} deps
 * @param {(docId:string)=>Promise<ArrayBuffer|null>} deps.getPdfBytes   the original upload (browser copy or cloud)
 * @param {(doc:object)=>Promise<Record<string,string>>} deps.composeFigures  block id -> translated figure data URL
 * @param {(doc:object, opts:object)=>Promise<{blob:Blob, filename:string, blocksPlaced?:number}>} [deps.serverExport]
 * @param {()=>Worker} [deps.makeWorker]
 * @param {number} [deps.stallMs]
 */
export function createPdfExporter({ getPdfBytes, composeFigures, serverExport, makeWorker, stallMs = STALL_MS }) {
  const kept = new Map(); // key -> finished file
  const running = new Map(); // key -> { promise, listeners, background }
  const waiting = new Map(); // message id -> handlers of the call in the worker
  let worker = null;
  let active = null; // the job the worker is busy with
  let tail = Promise.resolve();
  let seq = 0;

  function dropWorker(reason) {
    worker?.terminate();
    worker = null;
    for (const call of waiting.values()) {
      clearTimeout(call.timer);
      call.reject(reason);
    }
    waiting.clear();
  }

  function getWorker() {
    if (worker) return worker;
    worker = makeWorker ? makeWorker() : new Worker(new URL('./pdf-export-worker.js', import.meta.url));
    worker.onmessage = ({ data }) => {
      const call = waiting.get(data.id);
      if (!call) return;
      if (data.type === 'progress') {
        call.arm();
        call.onProgress?.(data.value, data.stage);
        return;
      }
      clearTimeout(call.timer);
      waiting.delete(data.id);
      if (data.type === 'done') call.resolve(data.result);
      else call.reject(Object.assign(new Error(data.message), { statusCode: data.statusCode }));
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      dropWorker(new Error(event.message || 'Trình tạo PDF trong trình duyệt bị lỗi'));
    };
    return worker;
  }

  function callWorker(message, transfer, onProgress) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const call = { resolve, reject, onProgress, timer: null };
      call.arm = () => {
        clearTimeout(call.timer);
        call.timer = setTimeout(() => dropWorker(new Error('Tạo PDF quá lâu')), stallMs);
      };
      waiting.set(id, call);
      call.arm();
      try {
        getWorker().postMessage({ ...message, id }, transfer);
      } catch (err) {
        clearTimeout(call.timer);
        waiting.delete(id);
        reject(err);
      }
    });
  }

  function keep(key, file) {
    kept.delete(key);
    kept.set(key, file);
    let total = [...kept.values()].reduce((n, f) => n + (f.blob?.size || 0), 0);
    for (const [k, f] of kept) {
      if (kept.size <= 1 || (kept.size <= MAX_KEPT_FILES && total <= MAX_KEPT_BYTES)) break;
      kept.delete(k);
      total -= f.blob?.size || 0;
    }
  }

  /** One job per key, one job in the worker at a time; a click never waits behind a background build of something else. */
  function shared(key, { background, onProgress }, job) {
    if (kept.has(key)) return Promise.resolve(kept.get(key));
    let entry = running.get(key);
    if (!entry) {
      if (!background && active?.background && active.key !== key) {
        active.cancelled = true;
        dropWorker(new Error('superseded'));
      }
      entry = { key, background, cancelled: false, listeners: new Set() };
      const report = (value, stage) => entry.listeners.forEach((fn) => fn(value, stage));
      const start = async () => {
        active = entry;
        try {
          const file = await job(report, entry);
          keep(key, file);
          return file;
        } finally {
          active = null;
          running.delete(key);
        }
      };
      entry.promise = tail.then(start, start);
      tail = entry.promise.catch(() => {});
      running.set(key, entry);
    } else if (!background) {
      entry.background = false;
    }
    if (onProgress) entry.listeners.add(onProgress);
    return entry.promise;
  }

  async function originalBytes(doc) {
    const pdf = await getPdfBytes(doc.id);
    if (!pdf || !pdf.byteLength) {
      throw Object.assign(new Error('Không còn file PDF gốc. Hãy mở lại tài liệu và gắn file PDF gốc rồi xuất lại.'), { statusCode: 422 });
    }
    return new Uint8Array(pdf).slice(); // a copy: transferring it to the worker detaches it
  }

  function buildMono(doc, { fontStyle, background, onProgress }) {
    const key = exportKey(doc, fontStyle);
    const frozen = snapshot(doc);
    return shared(key, { background, onProgress }, async (report, entry) => {
      report(0.01, 'figures');
      const [pdf, translatedFigures] = await Promise.all([originalBytes(doc), composeFigures(doc)]);
      if (entry.cancelled) throw new Error('superseded'); // a click for something else arrived meanwhile
      const out = await callWorker(
        { cmd: 'build', pdf: pdf.buffer, doc: frozen, options: { fontStyle, translatedFigures } },
        [pdf.buffer],
        report
      );
      return { blob: new Blob([out.bytes], { type: 'application/pdf' }), filename: out.filename, blocksPlaced: out.blocksPlaced };
    });
  }

  function build(doc, { bilingual = false, fontStyle = null, background = false, onProgress } = {}) {
    const mono = buildMono(doc, { fontStyle, background, onProgress });
    if (!bilingual) return mono;
    return shared(`${exportKey(doc, fontStyle)}|bi`, { background, onProgress }, async (report) => {
      const translated = await mono;
      const original = await originalBytes(doc);
      const copy = new Uint8Array(await translated.blob.arrayBuffer());
      const out = await callWorker(
        { cmd: 'spread', original: original.buffer, translated: copy.buffer, doc: { title: doc.title } },
        [original.buffer, copy.buffer],
        report
      );
      return { blob: new Blob([out.bytes], { type: 'application/pdf' }), filename: out.filename, blocksPlaced: translated.blocksPlaced };
    });
  }

  return {
    /** True when a click would download immediately. */
    isReady: (doc, { bilingual = false, fontStyle = null } = {}) => kept.has(exportKey(doc, fontStyle) + (bilingual ? '|bi' : '')),

    /** Build ahead of the click; failures stay silent (the click will try again and can use the server). */
    prepare(doc, { fontStyle = null } = {}) {
      return build(doc, { fontStyle, background: true }).then(() => true, () => false);
    },

    /** The file for a click: kept one, running one, or a new one; the server when the browser cannot. */
    async exportPdf(doc, { bilingual = false, fontStyle = null, onProgress } = {}) {
      try {
        return await build(doc, { bilingual, fontStyle, onProgress });
      } catch (err) {
        if (err.statusCode === 422 || !serverExport) throw err;
        console.warn('[pdf-export] the browser could not build the file, asking the server:', err);
        onProgress?.(null, 'server');
        const file = await serverExport(doc, { bilingual, fontStyle, translatedFigures: await composeFigures(doc) });
        keep(exportKey(doc, fontStyle) + (bilingual ? '|bi' : ''), file);
        return file;
      }
    }
  };
}
