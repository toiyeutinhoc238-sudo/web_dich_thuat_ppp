// In-place .docx translation: read the paragraphs of a Word file, translate them, and write the
// translation back into the ORIGINAL file (styles, fonts, tables, images, headers, numbering stay).
// Formatting inside one paragraph (bold / italic / colour runs) is carried through the translator
// as protected ⟦F1⟧ ⟦F2⟧ … markers, one per formatted segment.
// Equations (Word's own and MathType / Equation Editor objects), symbols, footnote marks and inline pictures are
// "anchors": they are never rewritten and the text is put back around them where the translation has them.

import { ommlToLatex, M_NS } from './omml-latex.mjs';
import { oleEquationToLatex } from './mathtype.mjs';
import { symbolChar, mathText, textToLatex } from './math-chars.mjs';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const O_NS = 'urn:schemas-microsoft-com:office:office';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_SEGMENTS = 12;
const MARK_RE = /⟦\s*F\s*(\d+)\s*⟧/g;
const ALL_MARKS_RE = /⟦\s*[FN]\s*\d+\s*⟧/g;
// a formula in the translated text; escaped dollars inside it are part of it
const MATH_SPAN_RE = /\$(?:\\[\s\S]|[^$\\\n])+?\$/g;
// the number printed beside a displayed formula: (1), (2.3), (A.1), (4a)
const EQ_NUMBER_RE = /\(\s*((?:[A-Z]\.?)?\d+(?:[.\-–]\d+)*[a-z]?'?)\s*\)/;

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
const elems = (n) => Array.from(n.childNodes).filter((c) => c.nodeType === 1);
const childrenW = (n, name) => elems(n).filter((c) => isW(c, name));
const wAttr = (el, name) => el.getAttributeNS(W_NS, name) || el.getAttribute(`w:${name}`) || '';

function partsOf(zip) {
  return Object.keys(zip.files)
    .filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n))
    .sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
}

/**
 * MathType and Equation Editor formulas of one part: Map of <w:object> element -> LaTeX.
 * The formula itself lives in word/embeddings/oleObjectN.bin.
 */
export async function loadDocxEquations(zip, partName, doc) {
  const out = new Map();
  const objects = Array.from(doc.getElementsByTagNameNS(W_NS, 'object'));
  if (!objects.length) return out;
  const relsFile = zip.file(partName.replace(/^word\//, 'word/_rels/') + '.rels');
  if (!relsFile) return out;
  const rels = new Map();
  const relsDoc = new DOMParser().parseFromString(await relsFile.async('string'), 'application/xml');
  for (const rel of Array.from(relsDoc.getElementsByTagName('Relationship'))) rels.set(rel.getAttribute('Id'), rel.getAttribute('Target') || '');
  for (const object of objects) {
    const ole = object.getElementsByTagNameNS(O_NS, 'OLEObject')[0];
    if (!ole || !/^Equation\./i.test(ole.getAttribute('ProgID') || '')) continue;
    const target = rels.get(ole.getAttributeNS(R_NS, 'id') || ole.getAttribute('r:id'));
    if (!target) continue;
    const file = zip.file(target.startsWith('/') ? target.slice(1) : `word/${target}`);
    if (!file) continue;
    const tex = oleEquationToLatex(await file.async('uint8array'));
    if (tex) out.set(object, tex);
  }
  return out;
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

/** A picture that sits in the line of text (a floating one does not move when the text does). */
function isInlinePicture(el) {
  if (el.localName === 'drawing') return elems(el).some((c) => c.localName === 'inline');
  const shape = el.getElementsByTagName('v:shape')[0];
  return !shape || !/position\s*:\s*absolute/i.test(shape.getAttribute('style') || '');
}

/**
 * One paragraph as text slots separated by anchors: slots[i] holds the text segments (runs of equal formatting,
 * split also at tabs and line breaks) that stand between anchors[i - 1] and anchors[i].
 * Nested paragraphs (text boxes) and fallback copies are read on their own or not at all.
 */
export function readParagraph(p, equations = new Map()) {
  const slots = [[]];
  const anchors = [];
  let cur = null;
  let plain = ''; // the w:t text only: decides which paragraphs are numbered, so ids stay stable
  let mathTypeNumber = false; // MathType's "insert number": the brackets and dots are in the field code

  const breakSegment = () => { cur = null; };
  const addText = (run, node, text, virtual) => {
    const key = fmtKey(run);
    if (!cur || cur.key !== key) {
      cur = { key, run, nodes: [], virtual: [], text: '' };
      slots[slots.length - 1].push(cur);
    }
    (virtual ? cur.virtual : cur.nodes).push(node);
    cur.text += text;
  };
  const addAnchor = (anchor) => {
    anchors.push(anchor);
    slots.push([]);
    cur = null;
  };
  const inRun = (run, c, deleted) => {
    if (isW(c, 't')) {
      plain += c.textContent;
      addText(run, c, c.textContent, false);
      return;
    }
    if (deleted) return;
    if (isW(c, 'instrText')) mathTypeNumber ||= /MTPlaceRef|MTEqn/.test(c.textContent);
    else if (isW(c, 'tab') || isW(c, 'br') || isW(c, 'cr') || isW(c, 'ptab') || isW(c, 'fldChar')) breakSegment();
    else if (isW(c, 'noBreakHyphen')) addText(run, c, '\u2011', true);
    else if (isW(c, 'sym')) {
      const ch = symbolChar(wAttr(c, 'font'), wAttr(c, 'char'));
      addAnchor(ch.trim() ? { el: c, run, kind: 'symbol', token: ch } : { el: c, run, kind: 'mark' });
    } else if (isW(c, 'footnoteReference') || isW(c, 'endnoteReference')) addAnchor({ el: c, run, kind: 'mark' });
    else if (isW(c, 'object')) {
      const tex = equations.get(c);
      addAnchor(tex ? { el: c, run, kind: 'math', tex, token: `$${tex}$` } : { el: c, run, kind: 'mark' });
    } else if (isW(c, 'drawing') || isW(c, 'pict')) {
      if (isInlinePicture(c)) addAnchor({ el: c, run, kind: 'mark' });
    } else if (c.localName === 'AlternateContent') {
      const choice = elems(c).find((x) => x.localName === 'Choice');
      if (choice) for (const x of elems(choice)) inRun(run, x, deleted);
    }
  };
  const walk = (node, deleted) => {
    for (const c of elems(node)) {
      if (isW(c, 'p') || c.localName === 'Fallback' || c.localName === 'pPr') continue;
      if (c.namespaceURI === M_NS && (c.localName === 'oMath' || c.localName === 'oMathPara')) {
        const tex = deleted ? '' : ommlToLatex(c);
        if (tex) addAnchor({ el: c, run: null, kind: 'math', tex, token: `$${tex}$` });
      } else if (isW(c, 'r')) {
        for (const x of elems(c)) inRun(c, x, deleted);
      } else if (isW(c, 'fldSimple')) {
        breakSegment();
        walk(c, deleted);
        breakSegment();
      } else walk(c, deleted || isW(c, 'del') || isW(c, 'moveFrom'));
    }
  };
  walk(p, false);

  // whitespace-only segments belong to the previous segment of the same slot
  for (const slot of slots) {
    for (let i = slot.length - 1; i > 0; i--) {
      if (slot[i].text.trim()) continue;
      slot[i - 1].nodes.push(...slot[i].nodes);
      slot[i - 1].virtual.push(...slot[i].virtual);
      slot[i - 1].text += slot[i].text;
      slot.splice(i, 1);
    }
  }
  return { slots, anchors, plain, mathTypeNumber };
}

/** Is the paragraph a displayed formula: no words beside it (at most its number)? */
export function isEquationOnly({ slots, anchors }) {
  if (!anchors.some((a) => a.kind === 'math')) return false;
  return !/\p{L}/u.test(slots.flat().map((s) => s.text).join('').replace(EQ_NUMBER_RE, ''));
}

function equationNumber({ slots, mathTypeNumber }) {
  const texts = slots.flat().map((s) => s.text.trim()).filter(Boolean);
  const printed = EQ_NUMBER_RE.exec(texts.join(''))?.[1];
  if (printed) return printed;
  return mathTypeNumber && texts.every((t) => /^\d+$/.test(t)) ? texts.join('.') : '';
}

/** A displayed-equation paragraph as $$…$$, with the number printed beside it (the text refers to it). */
export function displayFormula(model) {
  const number = equationNumber(model);
  const parts = [];
  model.slots.forEach((slot, i) => {
    // anything else typed beside the formula stays with it ("= 5"); the number is added at the end
    const text = number ? '' : slot.map((s) => s.text).join('').trim();
    if (/[^\s.,;:]/.test(text)) parts.push(textToLatex(text));
    const anchor = model.anchors[i];
    if (anchor?.kind === 'math') parts.push(anchor.tex);
    else if (anchor?.kind === 'symbol') parts.push(mathText(anchor.token));
  });
  return `$$${parts.join(' \\quad ')}${number ? ` \\qquad (${number})` : ''}$$`;
}

/** The app's math block of such a paragraph (shown with KaTeX, never translated or written back). */
function mathBlock(id, model) {
  const tex = displayFormula(model);
  return { id, type: 'math', source: tex, translated: tex, eqNumber: equationNumber(model), edited: false };
}

/** The paragraph's text as sent to the translator: formatting markers, formulas and placeholder marks included. */
export function paragraphSource(model) {
  const segs = model.slots.flat();
  const marked = segs.length <= MAX_SEGMENTS && model.slots.some((s) => s.length > 1);
  // a price next to a formula would pair up with the formula's own dollar signs
  const esc = model.anchors.some((a) => a.kind === 'math') ? (t) => t.replace(/\$/g, '＄') : (t) => t;
  let out = '';
  let k = 0;
  let n = 0;
  model.slots.forEach((slot, i) => {
    for (const s of slot) out += (marked ? `⟦F${++k}⟧` : '') + esc(s.text);
    const anchor = model.anchors[i];
    if (!anchor) return;
    if (anchor.kind === 'mark') {
      anchor.n = ++n;
      anchor.token = `⟦N${anchor.n}⟧`;
    }
    if (out.endsWith('$') && anchor.token.startsWith('$')) out += ' ';
    out += anchor.token;
  });
  return out;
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

/** Paragraphs of one part in document order: the translatable ones (numbered) and the displayed formulas. */
function partParagraphs(doc, equations) {
  const out = [];
  let n = 0;
  let m = 0;
  for (const p of Array.from(doc.getElementsByTagNameNS(W_NS, 'p'))) {
    const model = readParagraph(p, equations);
    const formula = isEquationOnly(model);
    if (/\p{L}/u.test(model.plain)) out.push({ p, ...model, formula, key: String(n++) });
    else if (formula) out.push({ p, ...model, formula, key: null, mathKey: String(m++) });
  }
  return out;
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
    const equations = await loadDocxEquations(zip, names[pi], doc);
    for (const para of partParagraphs(doc, equations)) {
      if (para.formula) {
        blocks.push(mathBlock(para.key === null ? `dxm_${pi}_${para.mathKey}` : `dx_${pi}_${para.key}`, para));
        continue;
      }
      const source = paragraphSource(para);
      blocks.push({
        id: `dx_${pi}_${para.key}`,
        type: pi === 0 ? paragraphKind(para.p) : 'paragraph',
        source: source.trim() ? source : para.plain,
        translated: '',
        edited: false
      });
    }
  }
  const first = blocks.find((b) => b.type === 'title') || blocks.find((b) => b.type === 'heading');
  const title =
    (first?.source || '').replace(ALL_MARKS_RE, '').trim().slice(0, 120) || fileName.replace(/\.[^.]+$/, '') || 'Tài liệu Word';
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

const W = (doc, name) => doc.createElementNS(W_NS, 'w:' + name);

function writeSegment(seg, text) {
  if (!seg.nodes.length) {
    const t = W(seg.run.ownerDocument, 't'); // a lone non-breaking hyphen: give its run a text node
    seg.run.insertBefore(t, seg.virtual[0]);
    seg.nodes.push(t);
  }
  seg.nodes.forEach((n, i) => setNodeText(n, i === 0 ? text : ''));
  for (const v of seg.virtual) v.parentNode?.removeChild(v); // its hyphen is now part of the text
}

/** One slot's translation over its segments: by the markers when they are intact, by length otherwise. */
function writeSlot(segs, text, first) {
  if (segs.length === 1) {
    writeSegment(segs[0], text.replace(MARK_RE, '').replace(/ {2,}/g, ' '));
    return;
  }
  const found = [...text.matchAll(MARK_RE)].map((m) => ({ n: Number(m[1]), at: m.index, end: m.index + m[0].length }));
  if (found.length === segs.length && found.every((f, i) => f.n === first + i)) {
    const lead = text.slice(0, found[0].at).trim();
    found.forEach((f, i) => {
      const piece = text.slice(f.end, i + 1 < found.length ? found[i + 1].at : text.length);
      writeSegment(segs[i], i === 0 && lead ? `${lead} ${piece}` : piece);
    });
    return;
  }
  const pieces = splitProportional(text.replace(MARK_RE, '').replace(/ {2,}/g, ' '), segs.map((s) => s.text.length || 1));
  segs.forEach((s, i) => writeSegment(s, pieces[i]));
}

const formulaKey = (t) => t.replace(/\s+/g, '').replace(/^\$+|\$+$/g, '');

/** Where each anchor stands in the translated text, or null when one is missing. */
function locateAnchors(text, { slots, anchors }) {
  const spans = [...text.matchAll(MATH_SPAN_RE)].map((m) => ({ at: m.index, end: m.index + m[0].length, key: formulaKey(m[0]), used: false }));
  const found = new Array(anchors.length).fill(null);
  const take = (i, span) => {
    span.used = true;
    found[i] = span;
  };
  // the same formula first, then the rest in order (a model may re-space a formula)
  anchors.forEach((a, i) => {
    const span = a.kind === 'math' && spans.find((s) => !s.used && s.key === formulaKey(a.token));
    if (span) take(i, span);
  });
  anchors.forEach((a, i) => {
    const span = a.kind === 'math' && !found[i] && spans.find((s) => !s.used);
    if (span) take(i, span);
  });
  anchors.forEach((a, i) => {
    if (a.kind === 'mark') {
      const m = new RegExp(`⟦\\s*N\\s*${a.n}\\s*⟧`).exec(text);
      if (m) found[i] = { at: m.index, end: m.index + m[0].length };
    } else if (a.kind === 'symbol') {
      // the same occurrence of the character as in the source
      const before = slots.slice(0, i + 1).flat().map((s) => s.text).join('');
      let skip = before.split(a.token).length - 1 + anchors.slice(0, i).filter((x) => x.kind === 'symbol' && x.token === a.token).length;
      for (let at = text.indexOf(a.token); at >= 0; at = text.indexOf(a.token, at + 1)) {
        if (spans.some((s) => at >= s.at && at < s.end)) continue;
        if (!skip--) { found[i] = { at, end: at + a.token.length }; break; }
      }
    }
  });
  if (found.some((f) => !f)) return null;
  const order = found.map((f, i) => ({ i, at: f.at, end: f.end })).sort((x, y) => x.at - y.at);
  return order.every((f, k) => !k || f.at >= order[k - 1].end) ? order : null;
}

/** The element to move when an anchor changes place: the whole run when it holds nothing else. */
function movable(anchor) {
  if (!anchor.run) return anchor.el;
  const content = elems(anchor.run).filter((c) => !isW(c, 'rPr'));
  return content.length === 1 ? anchor.run : null;
}

/** Puts the anchors into the order the translation has them (formula first in one language, last in another). */
function reorderAnchors(anchors, order) {
  const units = anchors.map(movable);
  if (units.some((u) => !u) || new Set(units).size !== units.length) return false;
  const holders = units.map((u) => u.parentNode.insertBefore(u.ownerDocument.createComment('anchor'), u));
  units.forEach((u) => u.parentNode.removeChild(u));
  order.forEach((src, i) => holders[i].parentNode.insertBefore(units[src], holders[i]));
  holders.forEach((h) => h.parentNode.removeChild(h));
  return true;
}

/** A run for text that now stands where the original had none (e.g. words moved in front of a formula). */
function addRun(para, slotIndex, anchors, text) {
  const template = para.slots.flat()[0];
  const doc = para.p.ownerDocument;
  const run = W(doc, 'r');
  const rPr = template && childrenW(template.run, 'rPr')[0];
  if (rPr) run.appendChild(rPr.cloneNode(true));
  const t = run.appendChild(W(doc, 't'));
  setNodeText(t, text);
  const next = anchors[slotIndex];
  if (next) {
    const unit = next.run || next.el;
    unit.parentNode.insertBefore(run, unit);
  } else {
    const prev = anchors[slotIndex - 1];
    const unit = prev.run || prev.el;
    unit.parentNode.insertBefore(run, unit.nextSibling);
  }
  return { key: template?.key || '', run, nodes: [t], virtual: [], text };
}

function applyParagraph(para, translated) {
  const text = String(translated || '');
  if (!text.trim()) return false;
  const { slots, anchors } = para;
  const segs = slots.flat();
  if (!segs.length) return false;
  const math = anchors.some((a) => a.kind === 'math');
  // the dollar signs of anything left that looks like a formula are dropped: Word shows text, not TeX
  const clean = (t) => (math ? t.replace(MATH_SPAN_RE, (m) => m.slice(1, -1)).replace(/＄/g, '$') : t);
  const order = anchors.length ? locateAnchors(text, para) : [];
  let pieces = null;
  let placed = anchors;
  if (order) {
    pieces = [];
    let pos = 0;
    for (const f of order) {
      pieces.push(clean(text.slice(pos, f.at)));
      pos = f.end;
    }
    pieces.push(clean(text.slice(pos)));
    if (order.some((f, i) => f.i !== i)) {
      if (reorderAnchors(anchors, order.map((f) => f.i))) placed = order.map((f) => anchors[f.i]);
      else pieces = null;
    }
  }
  if (!pieces) {
    // an anchor got lost: keep every formula where it is and spread the words around them
    let rest = text;
    for (const a of anchors) if (a.token) rest = rest.replace(a.token, a.kind === 'symbol' ? '' : ' '); // the element shows it
    rest = clean(rest).replace(/⟦\s*N\s*\d+\s*⟧/g, '').replace(/ {2,}/g, ' ');
    if (!anchors.length && segs.length <= MAX_SEGMENTS) writeSlot(segs, rest, 1);
    else {
      const spread = splitProportional(rest.replace(MARK_RE, '').replace(/ {2,}/g, ' '), segs.map((s) => s.text.length || 1));
      segs.forEach((s, i) => writeSegment(s, spread[i]));
    }
    return true;
  }
  let first = 1;
  slots.forEach((slot, i) => {
    const piece = pieces[i] ?? '';
    if (slot.length) {
      if (segs.length > MAX_SEGMENTS && slot.length > 1) {
        const spread = splitProportional(piece.replace(MARK_RE, ''), slot.map((s) => s.text.length || 1));
        slot.forEach((s, k) => writeSegment(s, spread[k]));
      } else writeSlot(slot, piece, first);
      first += slot.length;
    } else if (piece.replace(MARK_RE, '').trim()) {
      slot.push(addRun(para, i, placed, piece.replace(MARK_RE, '')));
    }
  });
  return true;
}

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
  for (const seg of para.slots.flat()) for (const t of seg.nodes) {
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
    const equations = await loadDocxEquations(zip, names[pi], doc);
    let changed = false;
    for (const para of partParagraphs(doc, equations)) {
      if (para.formula) continue;
      total++;
      const tr = map.get(`dx_${pi}_${para.key}`);
      if (!tr) continue;
      paragraphSource(para); // numbers the placeholder marks the way they were sent
      if (applyParagraph(para, tr)) {
        replaced++;
        changed = true;
        if (script) tagParagraph(para, script);
      }
    }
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
