/**
 * Gemini Vision "math repair".
 *  - numbered display equations (cropped as images by the layout engine) are transcribed to LaTeX, so they can be typeset
 *    (KaTeX), edited, translated (words inside \text{}) and exported as native Word equations;
 *  - paragraphs whose PDF text layer lost symbols (private-use glyphs such as calligraphic letters) are re-read from their picture.
 * Every result is checked against the PDF text layer before it is accepted; whatever fails the checks keeps the original
 * picture / text, so this step can only improve a document.
 */

import { KATEX_MACROS } from './math-renderer.js';
import { looksShiftGarbled } from './pdf-hard-shield.js';

const FN_NAMES = 'log|ln|exp|max|min|sin|cos|tan|sec|csc|cot|arg|det|dim|lim|sup|inf|sgn|Pr|softmax|argmax|argmin|mod|var|cov|clip|mean';

/** Letters and digits of a LaTeX string, the way they would appear in the PDF text layer. */
export function texAlnum(tex) {
  let t = String(tex || '');
  t = t.replace(new RegExp(`\\\\(${FN_NAMES})\\b`, 'g'), ' $1 ');
  t = t.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|mbox|textbf|textit)\s*\{([^{}]*)\}/g, ' $1 ');
  t = t.replace(/\\[A-Za-z]+/g, ' ').replace(/\\./g, ' ');
  return t.replace(/[^A-Za-z0-9]/g, '');
}

/** ASCII letters and digits of PDF text (math alphanumerics and sub/superscripts are folded by NFKD). */
export function textAlnum(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]/g, '');
}

function bag(s) {
  const m = new Map();
  for (const ch of s) m.set(ch, (m.get(ch) || 0) + 1);
  return m;
}

/** Multiset overlap of two strings, 0..1 (1 = same letters and digits). */
export function alnumSimilarity(a, b) {
  const A = bag(a);
  const B = bag(b);
  let inter = 0;
  let union = 0;
  for (const k of new Set([...A.keys(), ...B.keys()])) {
    const x = A.get(k) || 0;
    const y = B.get(k) || 0;
    inter += Math.min(x, y);
    union += Math.max(x, y);
  }
  return union ? inter / union : 1;
}

function katexParses(tex) {
  if (typeof window === 'undefined' || !window.katex) return true; // cannot check here: rely on the text-layer comparison
  try {
    window.katex.renderToString(tex, { displayMode: true, throwOnError: true, strict: 'ignore', macros: { ...KATEX_MACROS } });
    return true;
  } catch {
    return false;
  }
}

/** Clean a LaTeX answer: no $ delimiters, no \tag / \label / \begin{equation}. */
export function cleanTex(tex) {
  let t = String(tex || '').trim();
  t = t.replace(/^\$\$|\$\$$/g, '').replace(/^\\\[|\\\]$/g, '').replace(/^\$|\$$/g, '');
  t = t.replace(/\\begin\{(equation|displaymath|align|gather|multline)\*?\}/g, (m, e) => (e === 'align' ? '\\begin{aligned}' : e === 'gather' || e === 'multline' ? '\\begin{gathered}' : ''));
  t = t.replace(/\\end\{(equation|displaymath|align|gather|multline)\*?\}/g, (m, e) => (e === 'align' ? '\\end{aligned}' : e === 'gather' || e === 'multline' ? '\\end{gathered}' : ''));
  t = t.replace(/\\(?:tag\*?|label|nonumber|notag)\s*(\{[^{}]*\})?/g, '');
  return t.trim();
}

/** Display equation accepted? */
export function acceptDisplay(tex, hint) {
  if (!tex || tex.length < 2 || tex.length > 2400) return false;
  if (/\\(?:includegraphics|input|include|def|newcommand|write|url|href)\b/.test(tex)) return false;
  if (!katexParses(tex)) return false;
  const h = textAlnum(hint);
  if (h.length >= 4) {
    const sim = alnumSimilarity(h, texAlnum(tex));
    if (sim < 0.5) return false;
  }
  return true;
}

/** Repaired paragraph accepted? It must keep the words that the PDF text layer did read. */
export function acceptParagraph(text, original, { garbled = false } = {}) {
  if (!text || text.length < 8) return false;
  const o = String(original || '').replace(/[\uE000-\uF8FF\uFFFD]/g, '');
  const ratio = text.length / Math.max(1, o.length);
  if (garbled) return ratio >= 0.6 && ratio <= 2.2 && !/[\\\][^_`]/.test(text.replace(/\$[^$]*\$/g, '')); // the original text layer is garbage: similarity to it is meaningless
  if (ratio < 0.7 || ratio > 2.2) return false;
  const sim = alnumSimilarity(textAlnum(o), texAlnum(text.replace(/\$/g, ' ')) || textAlnum(text));
  const sim2 = alnumSimilarity(textAlnum(o), textAlnum(text.replace(/\$([^$]*)\$/g, (m, x) => ` ${texAlnum(x)} `)));
  return Math.max(sim, sim2) >= 0.72;
}

/** Equation words that deserve translation: \text{…} groups that contain real words. */
export function extractTexWords(tex) {
  const out = [];
  const re = /\\text\s*\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(tex))) {
    const w = m[1].trim();
    if (/[A-Za-zÀ-ỹ]{2,}/.test(w)) out.push(w);
  }
  return out;
}

export function replaceTexWords(tex, map) {
  return String(tex).replace(/\\text\s*\{([^{}]*)\}/g, (all, inner) => {
    const k = inner.trim();
    if (!map.has(k)) return all;
    const lead = inner.match(/^\s*/)[0];
    const trail = inner.match(/\s*$/)[0];
    return `\\text{${lead}${String(map.get(k)).replace(/[{}\\$%&#_^~]/g, ' ')}${trail}}`;
  });
}

/**
 * Transcribe equation pictures and damaged paragraphs through transcribeFn(items) -> [{ n, latex?, text? }]
 * items: [{ id, kind: 'display' | 'text', imageUrl, hint }]   (n is 1-based, same order as the items)
 * Returns a Map(blockId -> patch) with: { mathTex } for equations, { source, glyphRepaired: true } for paragraphs.
 */
export async function repairMath(blocks, getImageUrl, transcribeFn, { batch = 4, maxItems = 40 } = {}) {
  const todo = [];
  for (const b of blocks) {
    if (todo.length >= maxItems) break;
    if (b.type === 'figure' && b.isMathImage && !b.mathChecked) {
      const url = getImageUrl(b);
      if (url) todo.push({ id: b.id, kind: 'display', imageUrl: url, hint: b.mathHint || '', block: b });
    } else if (b.type !== 'figure' && (b.glyphCrop || b.glyphDamaged) && !b.glyphChecked && typeof b.source === 'string') {
      const url = b.glyphCrop || getImageUrl(b, 'glyph');
      if (url) todo.push({ id: b.id, kind: 'text', imageUrl: url, hint: b.source, block: b });
    }
  }
  const patches = new Map();
  if (!todo.length) return patches;
  for (let i = 0; i < todo.length; i += batch) {
    const group = todo.slice(i, i + batch);
    let res;
    try {
      res = await transcribeFn(group.map(({ id, kind, imageUrl, hint }) => ({ id, kind, imageUrl, hint })));
    } catch (err) {
      if (err?.status === 401 || err?.noOcr || err?.status === 429) break; // not available (no key / quota): keep pictures
      continue;
    }
    const byN = new Map((Array.isArray(res) ? res : []).map((r) => [Number(r.n), r]));
    group.forEach((it, idx) => {
      const r = byN.get(idx + 1);
      if (!r) return;
      if (it.kind === 'display') {
        const tex = cleanTex(r.latex);
        if (acceptDisplay(tex, it.hint)) patches.set(it.id, { mathTex: tex, mathChecked: true });
        else patches.set(it.id, { mathChecked: true });
      } else {
        // plain words the model put in math mode ("$mean\ phase$") are text, not a formula: the translator would rewrite them and the check would report a lost formula
        const t = String(r.text || '').replace(/\s+/g, ' ').trim().replace(/\$([A-Za-z]{3,}(?:\\ [A-Za-z]{2,})*)\$/g, (m, w) => w.replace(/\\ /g, ' '));
        if (acceptParagraph(t, it.hint, { garbled: looksShiftGarbled(it.hint) })) patches.set(it.id, { source: t, glyphRepaired: true, glyphChecked: true, glyphDamaged: undefined, glyphCrop: undefined });
        else patches.set(it.id, { glyphChecked: true, glyphDamaged: undefined, glyphCrop: undefined });
      }
    });
  }
  return patches;
}

/** Translate the words inside \text{…} of transcribed equations (symbols and structure stay). Sets mathTexTranslated. */
export async function translateMathWords(blocks, translateFn, chunkSize = 40) {
  const words = new Set();
  for (const b of blocks) if (b.type === 'figure' && b.mathTex) extractTexWords(b.mathTex).forEach((w) => words.add(w));
  const done = new Map();
  const list = [...words];
  for (let s = 0; s < list.length; s += chunkSize) {
    const slice = list.slice(s, s + chunkSize);
    try {
      const res = await translateFn(slice.map((t, k) => ({ id: `mathword_${s + k}`, type: 'paragraph', source: t, translated: '' })));
      (res || []).forEach((r, k) => {
        const t = String(r?.translated || '').replace(/\s+/g, ' ').trim();
        if (t) done.set(slice[k], t);
      });
    } catch (err) {
      if (err?.status === 401) throw err;
    }
  }
  return blocks.map((b) => {
    if (b.type !== 'figure' || !b.mathTex) return b;
    return { ...b, mathTexTranslated: done.size ? replaceTexWords(b.mathTex, done) : undefined };
  });
}
