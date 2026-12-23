'use strict';
// Repairs slightly damaged PDFs (missing trailer/xref, wrong object generations, bad stream lengths...) by letting MuPDF read them with its
// lenient parser and write a clean copy. pdf.js is stricter and either fails or finds no text in such files.
let mupdfPromise = null;
const getMuPdf = () => (mupdfPromise ||= import('mupdf').then((m) => m.default || m));

/**
 * @returns {Promise<Buffer|null>} the rewritten file, or null when MuPDF cannot open it, it needs a password, or it has no pages.
 */
async function repairPdf(bytes) {
  if (!bytes || bytes.length < 50) return null;
  try {
    const mupdf = await getMuPdf();
    const doc = mupdf.Document.openDocument(Buffer.from(bytes), 'application/pdf');
    if (doc.needsPassword() && !doc.authenticatePassword('')) return null;
    const pdf = doc.asPDF();
    if (!pdf || pdf.countPages() < 1) return null;
    return Buffer.from(pdf.saveToBuffer('decrypt,garbage=compact,compress').asUint8Array());
  } catch {
    return null;
  }
}

module.exports = { repairPdf };
