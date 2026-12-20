/**
 * Client-Side Academic Document Extractor
 * - Extracts real text from PDF files (with 2-column reading order awareness) via PDF.js CDN
 * - Extracts real text from DOCX files via JSZip CDN (word/document.xml)
 * - Reads TXT / MD / TEX directly
 */

let pdfJsPromise = null;
let jsZipPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

async function ensurePdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  if (!pdfJsPromise) {
    pdfJsPromise = loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js').then(() => {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      }
      return window.pdfjsLib;
    });
  }
  return pdfJsPromise;
}

async function ensureJsZip() {
  if (window.JSZip) return window.JSZip;
  if (!jsZipPromise) {
    jsZipPromise = loadScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js').then(
      () => window.JSZip
    );
  }
  return jsZipPromise;
}

/**
 * Extracts text from a PDF ArrayBuffer, preserving 2-column academic reading order
 * (reads left column top-to-bottom, then right column top-to-bottom on each page).
 */
export async function extractPdfFile(file) {
  const pdfjs = await ensurePdfJs();
  if (!pdfjs) throw new Error('Không thể tải thư viện đọc PDF.');

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer, cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/', cMapPacked: true, standardFontDataUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/' }).promise;
  const maxPages = Math.min(pdf.numPages, 80);
  let twoColVotes = 0;
  const pageTexts = [];

  for (let p = 1; p <= maxPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const midX = viewport.width / 2;
    const textContent = await page.getTextContent();

    const items = textContent.items
      .filter((it) => it.str && it.str.trim())
      .map((it) => ({
        str: it.str,
        x: it.transform[4],
        y: it.transform[5],
        width: it.width || 0
      }));

    // Detect if page has 2-column academic layout
    const leftItems = items.filter((it) => it.x + it.width * 0.5 < midX - 8);
    const rightItems = items.filter((it) => it.x > midX - 8);
    const isTwoCol = leftItems.length > 20 && rightItems.length > 20;
    if (isTwoCol) twoColVotes++;

    const groupLines = (list) => {
      const sorted = [...list].sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const item of sorted) {
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - item.y) < 5) {
          last.text += (last.text.endsWith('-') ? '' : ' ') + item.str;
        } else {
          lines.push({ y: item.y, text: item.str });
        }
      }
      return lines.map((l) => l.text.replace(/\s+/g, ' ').trim()).filter(Boolean);
    };

    if (isTwoCol) {
      // Top full-width title/abstract area on page 1 + 2-column body
      const topFull = p === 1 ? items.filter((it) => it.y > viewport.height * 0.72) : [];
      const topSet = new Set(topFull);
      const colLeft = leftItems.filter((it) => !topSet.has(it));
      const colRight = rightItems.filter((it) => !topSet.has(it));

      const sections = [
        ...groupLines(topFull),
        '',
        ...groupLines(colLeft),
        '',
        ...groupLines(colRight)
      ];
      pageTexts.push(sections.join('\n'));
    } else {
      pageTexts.push(groupLines(items).join('\n'));
    }
  }

  // Merge wrapped lines into coherent academic paragraphs
  const raw = pageTexts
    .join('\n\n')
    .replace(/([a-z,])\n([a-z])/g, '$1 $2');

  return {
    plainText: raw,
    pages: pdf.numPages,
    layout: twoColVotes >= 1 ? '2-column' : 'single-column'
  };
}

/**
 * Extracts real paragraphs from a .docx Word file using JSZip.
 */
export async function extractDocxFile(file) {
  const JSZip = await ensureJsZip();
  if (!JSZip) throw new Error('Không thể tải thư viện đọc DOCX.');

  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) throw new Error('File DOCX không hợp lệ.');

  const xmlText = await docXmlFile.async('string');
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
  const paragraphs = [...xmlDoc.getElementsByTagName('w:p')];

  const lines = paragraphs
    .map((p) => {
      const texts = [...p.getElementsByTagName('w:t')].map((t) => t.textContent || '');
      return texts.join('').trim();
    })
    .filter(Boolean);

  return {
    plainText: lines.join('\n\n'),
    pages: Math.max(1, Math.ceil(lines.join(' ').length / 2400)),
    layout: 'single-column'
  };
}
