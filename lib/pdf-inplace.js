'use strict';

/**
 * Node side of the in-place PDF export. The engine lives in public/js/pdf-inplace-core.mjs so the browser can run the very same
 * code (public/js/pdf-export-worker.js: the export then uses the reader's own computer, not this small server, which is now
 * only the fallback). This file hands the engine Node's copies of the libraries and fonts.
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const FONTS_DIR = path.join(__dirname, 'fonts');
let enginePromise = null;

function loadEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      // fontkit's Indic shaper (Devanagari) needs this global (it was compiled with Babel regenerators)
      if (typeof global.regeneratorRuntime === 'undefined') global.regeneratorRuntime = require('regenerator-runtime');
      const core = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'pdf-inplace-core.mjs')).href);
      core.configureEngine({
        pdfLib: require('pdf-lib'),
        fontkit: require('@pdf-lib/fontkit'),
        loadMuPdf: () => import('mupdf').then((m) => m.default || m),
        loadFontBytes: (name) => fs.readFileSync(path.join(FONTS_DIR, name)),
        loadHyphenator: (code) => require(`hyphen/${code}`)
      });
      return core;
    })();
  }
  return enginePromise;
}

async function generateInPlaceTranslatedPdf(originalPdfBytes, doc, options) {
  const core = await loadEngine();
  return core.generateInPlaceTranslatedPdf(originalPdfBytes, doc, options);
}

module.exports = { generateInPlaceTranslatedPdf };
