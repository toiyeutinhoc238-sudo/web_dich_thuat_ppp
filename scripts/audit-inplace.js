#!/usr/bin/env node
// Residual-text audit for an in-place translated PDF.
// usage: node scripts/audit-inplace.js <translated.pdf> <source-lang> [original.pdf]
// Lists lines of the OUTPUT pdf that still contain source-language letters (diacritics / scripts the target does not use),
// i.e. original text that was neither redacted nor translated. Also lists glyphs that came out as notdef / U+FFFD.
const fs = require('fs');
const SCRIPTS = {
  vi: /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/,
  zh: /[\u4e00-\u9fff]/, ja: /[\u3040-\u30ff\u4e00-\u9fff]/, ko: /[\uac00-\ud7af]/,
  ru: /[\u0400-\u04ff]/, ar: /[\u0600-\u06ff]/, hi: /[\u0900-\u097f]/, th: /[\u0e00-\u0e7f]/, el: /[\u0370-\u03ff]/
};
(async () => {
  const [, , pdfPath, srcLang = 'vi'] = process.argv;
  const re = SCRIPTS[srcLang];
  if (!pdfPath || !re) { console.error('usage: audit-inplace.js <pdf> <vi|zh|ja|ko|ru|ar|hi|th|el>'); process.exit(2); }
  const mupdf = (await import('mupdf')).default || (await import('mupdf'));
  const doc = mupdf.Document.openDocument(fs.readFileSync(pdfPath), 'application/pdf');
  let bad = 0;
  for (let p = 0; p < doc.countPages(); p++) {
    const st = doc.loadPage(p).toStructuredText('preserve-whitespace').asJSON();
    const j = JSON.parse(st);
    const W = doc.loadPage(p).getBounds();
    const pw = W[2] - W[0], ph = W[3] - W[1];
    for (const blk of j.blocks || []) for (const ln of blk.lines || []) {
      const text = ln.text || '';
      if (re.test(text) || /\uFFFD/.test(text)) {
        bad++;
        console.log(`p${p + 1} y=${((ln.bbox.y / ph) * 100).toFixed(1)}% x=${((ln.bbox.x / pw) * 100).toFixed(1)}%  ${JSON.stringify(text.slice(0, 90))}`);
      }
    }
  }
  console.log(bad ? `\n${bad} line(s) still contain ${srcLang} text` : `OK: no ${srcLang} text left`);
  process.exit(bad ? 1 : 0);
})();
