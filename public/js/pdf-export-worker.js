/**
 * Web Worker (classic) that builds the translated PDF on the reader's own computer, with the very same engine the server uses
 * (pdf-inplace-core.mjs). The libraries come from jsDelivr, pinned to the versions the server has; MuPDF's WASM is downloaded on
 * the first export and then comes from the browser cache. The page stays responsive while this thread works.
 *
 * Messages in:  { id, cmd: 'build', pdf, doc, options } · { id, cmd: 'spread', original, translated, doc }
 * Messages out: { id, type: 'progress', value, stage } · { id, type: 'done', result } · { id, type: 'error', message, statusCode }
 */
'use strict';

const CDN = 'https://cdn.jsdelivr.net/npm/';
const SCRIPTS = [
  `${CDN}regenerator-runtime@0.14.1/runtime.js`, // fontkit's Devanagari shaper needs it
  `${CDN}pdf-lib@1.17.1/dist/pdf-lib.min.js`,
  `${CDN}@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js`
];
const MUPDF_URL = `${CDN}mupdf@1.28.6/dist/mupdf.js`;
const HYPHEN = `${CDN}hyphen@1.14.1/`;
// hyphenation module code used by the engine -> [pattern file, global suffix]
const PATTERNS = {
  'en-us': ['en-us', 'EnUs'], de: ['de-1996', 'De1996'], fr: ['fr', 'Fr'], es: ['es', 'Es'], it: ['it', 'It'],
  pt: ['pt', 'Pt'], ru: ['ru', 'Ru'], id: ['id', 'Id'], tr: ['tr', 'Tr'], 'el-monoton': ['el-monoton', 'ElMonoton']
};

let enginePromise = null;

async function loadFont(name) {
  const res = await fetch(new URL(`../assets/fonts/${name}`, self.location.href));
  if (!res.ok) throw new Error(`Không tải được phông ${name} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

function loadHyphenator(code) {
  const [file, suffix] = PATTERNS[code];
  if (!self.createHyphenator) importScripts(`${HYPHEN}hyphen.js`);
  if (!self[`hyphenationPatterns${suffix}`]) importScripts(`${HYPHEN}patterns/${file}.js`);
  return { hyphenateSync: self.createHyphenator(self[`hyphenationPatterns${suffix}`]) };
}

function loadEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      importScripts(...SCRIPTS);
      const [core, mupdf] = await Promise.all([
        import('./pdf-inplace-core.mjs'),
        import(MUPDF_URL).then((m) => m.default || m)
      ]);
      core.configureEngine({
        pdfLib: self.PDFLib,
        fontkit: self.fontkit,
        loadMuPdf: () => mupdf,
        loadFontBytes: loadFont,
        loadHyphenator
      });
      return core;
    })().catch((err) => {
      enginePromise = null; // a dropped connection must not break every later export
      throw err;
    });
  }
  return enginePromise;
}

async function handle({ id, cmd, pdf, doc, options, original, translated }) {
  const progress = (value, stage) => self.postMessage({ id, type: 'progress', value, stage });
  progress(0.02, 'load');
  const core = await loadEngine();
  if (cmd === 'spread') {
    const bytes = await core.makeBilingualSpread(new Uint8Array(original), new Uint8Array(translated));
    return { result: { bytes, filename: core.inPlaceFileName(doc, true) }, transfer: [bytes.buffer] };
  }
  const out = await core.generateInPlaceTranslatedPdf(new Uint8Array(pdf), doc, { ...options, onProgress: progress });
  return { result: out, transfer: [out.bytes.buffer] };
}

self.onmessage = async (event) => {
  const { id } = event.data;
  try {
    const { result, transfer } = await handle(event.data);
    self.postMessage({ id, type: 'done', result }, transfer);
  } catch (err) {
    self.postMessage({ id, type: 'error', message: String(err?.message || err), statusCode: err?.statusCode || 0 });
  }
};
