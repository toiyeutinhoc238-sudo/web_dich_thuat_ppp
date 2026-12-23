// Local OCR fallback (tesseract.js, Apache-2.0, runs in the browser): reads a picture of a damaged paragraph without any API key or
// quota. Only the library and the language data are downloaded from a CDN; the picture never leaves the browser.
const LIB_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
let workerPromise = null;

function loadLib() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = LIB_URL;
    s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('tesseract missing')));
    s.onerror = () => reject(new Error('Không tải được tesseract.js'));
    document.head.appendChild(s);
  });
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = loadLib().then((T) => T.createWorker('eng+vie')).catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

/** Text of one picture (data URL), whitespace collapsed; '' when nothing was read. */
export async function localOcrText(imageUrl) {
  const w = await getWorker();
  const { data } = await w.recognize(imageUrl);
  return String(data?.text || '').replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Same shape as transcribeMath for the paragraph items ("text" kind); equations are not handled locally. */
export async function localTranscribe(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    if (items[i].kind !== 'text') continue;
    try {
      const text = await localOcrText(items[i].imageUrl);
      if (text) out.push({ n: i + 1, text });
    } catch { /* leave this one as it is */ }
  }
  return out;
}
