// In-place .docx translation: read the paragraphs of a Word file, translate them, and write the
// translation back into the ORIGINAL file (styles, fonts, tables, images, headers, numbering stay).
// Formatting inside one paragraph (bold / italic / colour runs) is carried through the translator
// as protected ⟦F1⟧ ⟦F2⟧ … markers, one per formatted segment.

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_SEGMENTS = 12;
const MARK_RE = /⟦F(\d+)⟧/g;

let jsZipPromise = null;
async function getJsZip() {
  if (typeof window !== 'undefined' && window.JSZip) return window.JSZip;
  if (!jsZipPromise) {
    jsZipPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
      s.onload = () => resolve(window.JSZip);
      s.onerror = () => reject(new Error('Không tải được thư viện đọc DOCX.'));
      document.head.appendChild(s);
    });
  }
  return jsZipPromise;
}

const isW = (n, name) => n.nodeType === 1 && n.localName === name && n.namespaceURI === W_NS;
const childrenW = (n, name) => Array.from(n.childNodes).filter((c) => isW(c, name));

function partsOf(zip) {
  return Object.keys(zip.files)
    .filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n))
    .sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
}

/** Run formatting signature (ignores language / proofing / revision ids). */
function fmtKey(run) {
  const rPr = childrenW(run, 'rPr')[0];
  if (!rPr) return '';
  return Array.from(rPr.childNodes)
    .filter((c) => c.nodeType === 1 && !['lang', 'noProof', 'rFonts'].includes(c.localName))
    .map((c) => c.localName + ':' + Array.from(c.attributes).map((a) => `${a.localName}=${a.value}`).join(','))
    .sort()
    .join('|');
}

/** Visit the runs of a paragraph in order, without entering nested paragraphs or fallback copies. */
function collectRuns(p) {
  const runs = [];
  const walk = (node) => {
    for (const c of Array.from(node.childNodes)) {
      if (c.nodeType !== 1) continue;
      if (c.localName === 'p' && c.namespaceURI === W_NS) continue;
      if (c.localName === 'Fallback') continue;
      if (isW(c, 'r')) runs.push(c);
      else if (c.localName !== 'pPr') walk(c);
    }
  };
  walk(p);
  return runs;
}

/** Segments = consecutive text of equal formatting, split also at tabs / line breaks. */
function paragraphSegments(p) {
  const segs = [];
  let breakCount = 0;
  let cur = null;
  for (const run of collectRuns(p)) {
    const key = fmtKey(run);
    for (const c of Array.from(run.childNodes)) {
      if (isW(c, 'tab') || isW(c, 'br') || isW(c, 'cr') || isW(c, 'ptab')) {
        breakCount++;
        cur = null;
      } else if (isW(c, 't')) {
        const full = `${key}#${breakCount}`;
        if (!cur || cur.key !== full) {
          cur = { key: full, nodes: [], text: '' };
          segs.push(cur);
        }
        cur.nodes.push(c);
        cur.text += c.textContent;
      }
    }
  }
  // whitespace-only segments belong to the previous segment
  const merged = [];
  for (const s of segs) {
    if (!s.text.trim() && merged.length) {
      const prev = merged[merged.length - 1];
      prev.nodes.push(...s.nodes);
      prev.text += s.text;
    } else merged.push(s);
  }
  return merged;
}

function paragraphKind(p) {
  const pPr = childrenW(p, 'pPr')[0];
  if (!pPr) return 'paragraph';
  const st = childrenW(pPr, 'pStyle')[0]?.getAttributeNS(W_NS, 'val') || '';
  if (/^(title|tiêu\s*đề\s*chính)$/i.test(st)) return 'title';
  if (/^(heading\s*\d|tiêu\s*đề\s*\d|subtitle)/i.test(st)) return 'heading';
  if (childrenW(pPr, 'outlineLvl').length) return 'heading';
  return 'paragraph';
}

function loadPart(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('XML của file DOCX không hợp lệ.');
  return doc;
}

/** Translatable paragraphs of one part: [{p, segs, text}] in document order. */
function partParagraphs(doc) {
  const out = [];
  const all = doc.getElementsByTagNameNS(W_NS, 'p');
  for (const p of Array.from(all)) {
    const segs = paragraphSegments(p);
    const text = segs.map((s) => s.text).join('');
    if (!/\p{L}/u.test(text)) continue;
    out.push({ p, segs, text });
  }
  return out;
}

function sourceWithMarks(segs) {
  if (segs.length < 2 || segs.length > MAX_SEGMENTS) return segs.map((s) => s.text).join('');
  return segs.map((s, i) => `⟦F${i + 1}⟧${s.text}`).join('');
}

/**
 * @returns {{title:string, blocks:object[], paragraphs:number}}
 * Block ids look like dx_<part>_<n> and are the only link back to the file.
 */
export async function parseDocxForTranslation(arrayBuffer, fileName = '') {
  const JSZip = await getJsZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const names = partsOf(zip);
  if (!names.includes('word/document.xml')) throw new Error('File không phải DOCX hợp lệ.');
  const blocks = [];
  for (let pi = 0; pi < names.length; pi++) {
    const doc = loadPart(await zip.file(names[pi]).async('string'));
    partParagraphs(doc).forEach((para, n) => {
      blocks.push({
        id: `dx_${pi}_${n}`,
        type: pi === 0 ? paragraphKind(para.p) : 'paragraph',
        source: sourceWithMarks(para.segs).trim() ? sourceWithMarks(para.segs) : para.text,
        translated: '',
        edited: false
      });
    });
  }
  const first = blocks.find((b) => b.type === 'title') || blocks.find((b) => b.type === 'heading');
  const title =
    (first?.source || '').replace(MARK_RE, '').trim().slice(0, 120) || fileName.replace(/\.[^.]+$/, '') || 'Tài liệu Word';
  return { title, blocks, paragraphs: blocks.length };
}

/** Cut `text` into n pieces whose sizes follow `weights`, cutting at spaces where possible. */
function splitProportional(text, weights) {
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const pieces = [];
  let pos = 0;
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i];
    if (i === weights.length - 1) {
      pieces.push(text.slice(pos));
      break;
    }
    let cut = Math.round((acc / total) * text.length);
    if (cut <= pos) cut = pos;
    else {
      // snap to the nearest space within 12 chars
      let best = -1;
      for (let d = 0; d <= 12; d++) {
        if (text[cut + d] === ' ') { best = cut + d; break; }
        if (cut - d > pos && text[cut - d] === ' ') { best = cut - d; break; }
      }
      if (best >= 0) cut = best + 1;
    }
    pieces.push(text.slice(pos, cut));
    pos = cut;
  }
  return pieces;
}

function setNodeText(node, text) {
  node.textContent = text;
  if (/^\s|\s$|\s\s/.test(text)) node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
}

function writeSegment(seg, text) {
  seg.nodes.forEach((n, i) => setNodeText(n, i === 0 ? text : ''));
}

function applyParagraph(para, translated) {
  const { segs } = para;
  const text = String(translated || '');
  if (!text.trim()) return false;
  if (segs.length === 1 || segs.length > MAX_SEGMENTS) {
    const clean = text.replace(MARK_RE, '').replace(/[ ]{2,}/g, ' ');
    if (segs.length === 1) {
      writeSegment(segs[0], clean);
    } else {
      const pieces = splitProportional(clean, segs.map((s) => s.text.length || 1));
      segs.forEach((s, i) => writeSegment(s, pieces[i]));
    }
    return true;
  }
  // tagged: ⟦F1⟧a⟦F2⟧b …
  const found = [];
  let m;
  const re = /⟦F(\d+)⟧/g;
  while ((m = re.exec(text))) found.push({ n: Number(m[1]), at: m.index, end: m.index + m[0].length });
  const inOrder = found.length === segs.length && found.every((f, i) => f.n === i + 1);
  if (inOrder) {
    const lead = text.slice(0, found[0].at).trim();
    found.forEach((f, i) => {
      const piece = text.slice(f.end, i + 1 < found.length ? found[i + 1].at : text.length);
      writeSegment(segs[i], i === 0 && lead ? `${lead} ${piece}` : piece);
    });
    return true;
  }
  const clean = text.replace(MARK_RE, '').replace(/[ ]{2,}/g, ' ');
  const pieces = splitProportional(clean, segs.map((s) => s.text.length || 1));
  segs.forEach((s, i) => writeSegment(s, pieces[i]));
  return true;
}

const W = (doc, name) => doc.createElementNS(W_NS, 'w:' + name);
const SCRIPTS = {
  ar: { lang: 'ar-SA', rtl: true, cs: 'Arial' },
  hi: { lang: 'hi-IN', cs: 'Nirmala UI' },
  th: { lang: 'th-TH', cs: 'Tahoma' },
  zh: { lang: 'zh-CN', ea: 'Microsoft YaHei' },
  'zh-tw': { lang: 'zh-TW', ea: 'PMingLiU' },
  ja: { lang: 'ja-JP', ea: 'Yu Gothic' },
  ko: { lang: 'ko-KR', ea: 'Malgun Gothic' }
};
function scriptFor(code) {
  const c = String(code || '').toLowerCase().replace('_', '-');
  if (SCRIPTS[c]) return { ...SCRIPTS[c], key: c };
  if (/^zh-(tw|hk|hant)/.test(c)) return { ...SCRIPTS['zh-tw'], key: 'zh-tw' };
  const base = c.split('-')[0];
  return SCRIPTS[base] ? { ...SCRIPTS[base], key: base } : null;
}
/** Language tag, complex-script/East Asian fonts and right-to-left flags for a translated paragraph. */
function tagParagraph(para, sc) {
  const doc = para.p.ownerDocument;
  const attr = (el, k, v) => el.setAttributeNS(W_NS, 'w:' + k, v);
  if (sc.rtl) {
    let pPr = childrenW(para.p, 'pPr')[0];
    if (!pPr) { pPr = W(doc, 'pPr'); para.p.insertBefore(pPr, para.p.firstChild); }
    if (!childrenW(pPr, 'bidi').length) {
      // schema order: ... tabs, suppressAutoHyphens, ..., bidi, adjustRightInd, snapToGrid, spacing ...
      const after = ['spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'jc', 'textDirection', 'textAlignment', 'outlineLvl', 'rPr', 'sectPr']
        .map((n) => childrenW(pPr, n)[0]).filter(Boolean)[0];
      pPr.insertBefore(W(doc, 'bidi'), after || null);
    }
  }
  const seen = new Set();
  for (const seg of para.segs) for (const t of seg.nodes) {
    const run = t.parentNode;
    if (seen.has(run) || !isW(run, 'r')) continue;
    seen.add(run);
    let rPr = childrenW(run, 'rPr')[0];
    if (!rPr) { rPr = W(doc, 'rPr'); run.insertBefore(rPr, run.firstChild); }
    let fonts = childrenW(rPr, 'rFonts')[0];
    if (!fonts) {
      fonts = W(doc, 'rFonts');
      const first = childrenW(rPr, 'rStyle')[0];
      rPr.insertBefore(fonts, first ? first.nextSibling : rPr.firstChild);
    }
    if (sc.ea) { attr(fonts, 'eastAsia', sc.ea); attr(fonts, 'hint', 'eastAsia'); }
    if (sc.cs) attr(fonts, 'cs', sc.cs);
    if (sc.rtl && !childrenW(rPr, 'rtl').length) {
      const lang0 = childrenW(rPr, 'lang')[0];
      const anchor = ['eastAsianLayout', 'specVanish', 'oMath'].map((n) => childrenW(rPr, n)[0]).filter(Boolean)[0] || lang0 || null;
      rPr.insertBefore(W(doc, 'rtl'), anchor);
    }
    let lang = childrenW(rPr, 'lang')[0];
    if (!lang) {
      lang = W(doc, 'lang');
      const anchor = ['eastAsianLayout', 'specVanish', 'oMath'].map((n) => childrenW(rPr, n)[0]).filter(Boolean)[0] || null;
      rPr.insertBefore(lang, anchor);
    }
    if (sc.ea) attr(lang, 'eastAsia', sc.lang);
    else if (sc.cs) attr(lang, 'bidi', sc.lang);
    else attr(lang, 'val', sc.lang);
  }
}

/**
 * Writes the translations into the original docx.
 * @param {ArrayBuffer} arrayBuffer original file
 * @param {{id:string, translated?:string}[]} blocks blocks produced by parseDocxForTranslation
 * @returns {Promise<{blob:Blob, replaced:number, total:number}>}
 */
export async function buildTranslatedDocx(arrayBuffer, blocks, opts = {}) {
  const script = scriptFor(opts.targetLang);
  const JSZip = await getJsZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const names = partsOf(zip);
  const map = new Map();
  for (const b of blocks || []) if (/^dx_\d+_\d+$/.test(b.id || '')) map.set(b.id, b.translated || '');
  let replaced = 0;
  let total = 0;
  for (let pi = 0; pi < names.length; pi++) {
    const doc = loadPart(await zip.file(names[pi]).async('string'));
    let changed = false;
    partParagraphs(doc).forEach((para, n) => {
      total++;
      const tr = map.get(`dx_${pi}_${n}`);
      if (tr && applyParagraph(para, tr)) {
        replaced++;
        changed = true;
        if (script) tagParagraph(para, script);
      }
    });
    if (changed) {
      let xml = new XMLSerializer().serializeToString(doc);
      if (!/^<\?xml/.test(xml)) xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + xml;
      zip.file(names[pi], xml);
    }
  }
  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: DOCX_MIME,
    compression: 'DEFLATE'
  });
  return { blob, replaced, total };
}

export { DOCX_MIME };
