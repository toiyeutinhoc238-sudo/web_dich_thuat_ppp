/**
 * LaTeX -> native Word equation (OMML).
 * KaTeX turns the LaTeX into MathML; this module maps that MathML tree to Office Math Markup, so equations in the exported
 * .docx are real, editable Word equations (not pictures and not plain Unicode text).
 * Needs a browser (DOMParser) and window.katex; returns null when either is missing or the formula cannot be parsed,
 * so the caller can fall back to the equation image.
 */

import { KATEX_MACROS } from './math-renderer.js';

const M_NS = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';

function esc(s) {
  return String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/* ---------- Unicode math alphabets (for \mathbb, \mathcal, \mathfrak, \mathbf ...) ---------- */
const EXC = {
  'double-struck': { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' },
  script: { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' },
  fraktur: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' }
};
const BASE = {
  'double-struck': [0x1d538, 0x1d552, 0x1d7d8],
  script: [0x1d49c, 0x1d4b6, null],
  fraktur: [0x1d504, 0x1d51e, null],
  'bold-script': [0x1d4d0, 0x1d4ea, null],
  'bold-fraktur': [0x1d56c, 0x1d586, null],
  'sans-serif': [0x1d5a0, 0x1d5ba, 0x1d7e2],
  monospace: [0x1d670, 0x1d68a, 0x1d7f6]
};

function alphabet(text, variant) {
  const b = BASE[variant];
  if (!b) return text;
  return Array.from(text)
    .map((ch) => {
      if (EXC[variant] && EXC[variant][ch]) return EXC[variant][ch];
      const c = ch.codePointAt(0);
      if (c >= 65 && c <= 90) return String.fromCodePoint(b[0] + c - 65);
      if (c >= 97 && c <= 122) return String.fromCodePoint(b[1] + c - 97);
      if (c >= 48 && c <= 57 && b[2]) return String.fromCodePoint(b[2] + c - 48);
      return ch;
    })
    .join('');
}

function run(text, { sty = null, nor = false, sizeHp = 22 } = {}) {
  if (text === '' || text == null) return '';
  const rpr = nor ? '<m:rPr><m:nor/></m:rPr>' : sty ? `<m:rPr><m:sty m:val="${sty}"/></m:rPr>` : '';
  return `<m:r>${rpr}<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math" w:cs="Cambria Math"/><w:sz w:val="${sizeHp}"/></w:rPr><m:t xml:space="preserve">${esc(text)}</m:t></m:r>`;
}

const NARY = new Set(['∑', '∏', '∐', '∫', '∬', '∭', '∮', '∯', '∰', '⋃', '⋂', '⋁', '⋀', '⨁', '⨂', '⨀', '⨄']);
const STOP_OPERAND = new Set(['=', '≤', '≥', '<', '>', '≈', '∼', '≃', '≡', '≠', '→', '⇒', '⇔', '↦', ',', ';', '∈', '∉', '⊂', '⊆', '+', '−', '-', '±', '∓', '≪', '≫', '∝']);
// \bar, \acute, \grave come from KaTeX as modifier letters (U+02C9, U+02CA, U+02CB)
const ACCENT_CHARS = { '^': '̂', '\u02c6': '̂', '~': '̃', '\u02dc': '̃', '¯': '̅', '‾': '̅', '\u02c9': '̅', '→': '⃗', '\u20d7': '⃗', '←': '\u20d6', '↔': '\u20e1', '˙': '̇', '¨': '̈', '`': '̀', '\u02cb': '̀', '´': '́', '\u02ca': '́', 'ˇ': '̌', '˘': '̆', '∘': '̊', '˚': '̊', '\u2192': '⃗' };
const OPEN_FENCE = new Set(['(', '[', '{', '|', '‖', '⌊', '⌈', '⟨', '⟦', '〈']);

const kids = (n) => Array.from(n.children || []);
const name = (n) => (n && n.localName ? n.localName.toLowerCase() : '');
const text = (n) => (n.textContent || '').replace(/\u200b/g, '');

function ctx0() {
  return { sizeHp: 22 };
}

function leafRun(n, cx) {
  const t = text(n);
  const nm = name(n);
  if (!t) return '';
  const mv = (n.getAttribute && n.getAttribute('mathvariant')) || '';
  if (nm === 'mtext' || nm === 'ms') return run(t, { nor: true, sizeHp: cx.sizeHp });
  if (BASE[mv]) return run(alphabet(t, mv), { sizeHp: cx.sizeHp });
  if (mv === 'bold') return run(t, { sty: 'b', sizeHp: cx.sizeHp });
  if (mv === 'bold-italic') return run(t, { sty: 'bi', sizeHp: cx.sizeHp });
  if (mv === 'normal') return run(t, { sty: 'p', sizeHp: cx.sizeHp });
  if (mv === 'italic') return run(t, { sty: 'i', sizeHp: cx.sizeHp });
  if (nm === 'mn') return run(t, { sty: 'p', sizeHp: cx.sizeHp });
  if (nm === 'mi' && Array.from(t).length > 1 && /^[A-Za-z]+$/.test(t)) return run(t, { sty: 'p', sizeHp: cx.sizeHp }); // sin, log, max …
  return run(t, { sizeHp: cx.sizeHp });
}

function wrapE(x) {
  return `<m:e>${x}</m:e>`;
}

/** Convert a sequence of sibling nodes (handles big operators taking the operand that follows them). */
function seq(nodes, cx) {
  let out = '';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const nm = name(n);
    const bigBase = (el) => {
      const b = kids(el)[0];
      return b && name(b) === 'mo' && NARY.has(text(b).trim()) ? text(b).trim() : null;
    };
    let chr = null;
    let subN = null;
    let supN = null;
    let under = false;
    if (nm === 'mo' && NARY.has(text(n).trim())) chr = text(n).trim();
    else if (['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover'].includes(nm) && bigBase(n)) {
      chr = bigBase(n);
      const k = kids(n);
      under = nm.startsWith('mu') || nm === 'mover';
      if (nm === 'msub' || nm === 'munder') subN = k[1];
      else if (nm === 'msup' || nm === 'mover') supN = k[1];
      else {
        subN = k[1];
        supN = k[2];
      }
    }
    if (chr) {
      // operand: following siblings up to the next relation / separator / additive operator
      let j = i + 1;
      const operand = [];
      while (j < nodes.length) {
        const nx = nodes[j];
        if (name(nx) === 'mo' && STOP_OPERAND.has(text(nx).trim())) break;
        operand.push(nx);
        j++;
      }
      const pr =
        `<m:naryPr><m:chr m:val="${esc(chr)}"/><m:limLoc m:val="${under && !/[∫∬∭∮∯∰]/.test(chr) ? 'undOvr' : 'subSup'}"/>` +
        `${subN ? '' : '<m:subHide m:val="1"/>'}${supN ? '' : '<m:supHide m:val="1"/>'}</m:naryPr>`;
      out += `<m:nary>${pr}<m:sub>${subN ? one(subN, cx) : ''}</m:sub><m:sup>${supN ? one(supN, cx) : ''}</m:sup>${wrapE(seq(operand, cx))}</m:nary>`;
      i = j - 1;
      continue;
    }
    out += one(n, cx);
  }
  return out;
}

function mrowToOmml(n, cx) {
  const k = kids(n);
  const first = k[0];
  const last = k[k.length - 1];
  const isFence = (x) => x && name(x) === 'mo' && x.getAttribute('fence') === 'true';
  if (k.length >= 2 && isFence(first) && isFence(last) && (OPEN_FENCE.has(text(first).trim()) || text(first).trim() === '')) {
    const beg = text(first).trim();
    const end = text(last).trim();
    const inner = k.slice(1, -1);
    return `<m:d><m:dPr><m:begChr m:val="${esc(beg)}"/><m:endChr m:val="${esc(end)}"/></m:dPr>${wrapE(seq(inner, cx))}</m:d>`;
  }
  // an opening fence with nothing closing it (\left\{ … \right.) is the same shape with an empty end character
  if (k.length >= 2 && isFence(first) && OPEN_FENCE.has(text(first).trim()) && !isFence(last)) {
    return `<m:d><m:dPr><m:begChr m:val="${esc(text(first).trim())}"/><m:endChr m:val=""/></m:dPr>${wrapE(seq(k.slice(1), cx))}</m:d>`;
  }
  return seq(k, cx);
}

function tableToOmml(n, cx) {
  const rows = kids(n).filter((r) => name(r) === 'mtr' || name(r) === 'mlabeledtr');
  const cells = rows.map((r) => kids(r).filter((c) => name(c) === 'mtd').map((c) => seq(kids(c), cx)));
  const justify = (n.getAttribute('columnalign') || '').trim().split(/\s+/);
  let props = '';
  if (justify.some((j) => j === 'left' || j === 'right')) {
    // cases, aligned, arrays: Word ignores the "&" marks of an equation array, but it does justify the columns of a matrix
    const width = Math.max(1, ...cells.map((r) => r.length));
    const jc = Array.from({ length: width }, (_, i) => justify[Math.min(i, justify.length - 1)]);
    const paired = width >= 2 && jc.every((j, i) => j === (i % 2 ? 'left' : 'right'));
    for (const r of cells) {
      // the pairs of aligned sit tight at the relation: a space before it, a wider one between two pairs
      if (paired) for (let i = 1; i < r.length; i++) r[i] = run(i % 2 ? '\u2005' : '\u2003', cx) + r[i];
      while (r.length < width) r.push('');
    }
    const columns = jc.map((j) => `<m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="${j}"/></m:mcPr></m:mc>`).join('');
    props = `<m:mPr>${paired ? '<m:cGpRule m:val="3"/><m:cGp m:val="0"/>' : ''}<m:mcs>${columns}</m:mcs></m:mPr>`;
  }
  return `<m:m>${props}${cells.map((r) => `<m:mr>${r.map(wrapE).join('')}</m:mr>`).join('')}</m:m>`;
}

function one(n, cx) {
  const nm = name(n);
  const k = kids(n);
  switch (nm) {
    case 'math':
    case 'mstyle':
    case 'mpadded':
    case 'merror':
    case 'mtd':
      return seq(k, cx);
    case 'menclose': {
      // \cancel, \bcancel, \xcancel, \sout, \boxed: a struck or framed expression keeps its mark
      const notation = n.getAttribute('notation') || '';
      const strikes = [['horizontalstrike', 'strikeH'], ['updiagonalstrike', 'strikeBLTR'], ['downdiagonalstrike', 'strikeTLBR']]
        .filter(([key]) => notation.includes(key))
        .map(([, tag]) => `<m:${tag} m:val="1"/>`)
        .join('');
      const framed = /\bbox\b/.test(notation);
      if (!strikes && !framed) return seq(k, cx);
      const hidden = framed ? '' : ['hideTop', 'hideBot', 'hideLeft', 'hideRight'].map((tag) => `<m:${tag} m:val="1"/>`).join('');
      return `<m:borderBox><m:borderBoxPr>${hidden}${strikes}</m:borderBoxPr>${wrapE(seq(k, cx))}</m:borderBox>`;
    }
    case 'semantics':
      return k.length ? one(k[0], cx) : '';
    case 'annotation':
    case 'annotation-xml':
    case 'mphantom':
    case 'none':
    case 'mprescripts':
      return '';
    case 'mrow':
      return mrowToOmml(n, cx);
    case 'mi':
    case 'mn':
    case 'mo':
    case 'mtext':
    case 'ms':
      // KaTeX puts \overset and \underset inside an <mi> or <mo>: what is inside keeps its structure
      return k.length ? seq(k, cx) : leafRun(n, cx);
    case 'mspace': {
      const w = parseFloat(n.getAttribute('width') || '0');
      return w > 0.1 ? run(w > 0.8 ? '  ' : ' ', { sizeHp: cx.sizeHp }) : '';
    }
    case 'msub':
      return `<m:sSub><m:e>${one(k[0], cx)}</m:e><m:sub>${one(k[1], cx)}</m:sub></m:sSub>`;
    case 'msup':
      return `<m:sSup><m:e>${one(k[0], cx)}</m:e><m:sup>${one(k[1], cx)}</m:sup></m:sSup>`;
    case 'msubsup':
      return `<m:sSubSup><m:e>${one(k[0], cx)}</m:e><m:sub>${one(k[1], cx)}</m:sub><m:sup>${one(k[2], cx)}</m:sup></m:sSubSup>`;
    case 'mmultiscripts':
      return seq(k.filter((x) => name(x) !== 'mprescripts'), cx);
    case 'mfrac': {
      const noBar = /^0(\.0+)?(px|em|pt)?$/.test(n.getAttribute('linethickness') || '');
      return `<m:f>${noBar ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ''}<m:num>${one(k[0], cx)}</m:num><m:den>${one(k[1], cx)}</m:den></m:f>`;
    }
    case 'msqrt':
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${wrapE(seq(k, cx))}</m:rad>`;
    case 'mroot':
      return `<m:rad><m:deg>${one(k[1], cx)}</m:deg>${wrapE(one(k[0], cx))}</m:rad>`;
    case 'munder':
    case 'mover':
    case 'munderover': {
      const base = k[0];
      const lowN = nm === 'mover' ? null : k[1];
      const upN = nm === 'munder' ? null : nm === 'mover' ? k[1] : k[2];
      // \overline and \underline: Word's bar spans the whole expression
      const rule = nm === 'mover' ? upN : nm === 'munder' ? lowN : null;
      if (rule && name(rule) === 'mo' && text(rule).trim() === '‾' && rule.getAttribute('stretchy') === 'true') {
        return `<m:bar><m:barPr><m:pos m:val="${nm === 'mover' ? 'top' : 'bot'}"/></m:barPr>${wrapE(one(base, cx))}</m:bar>`;
      }
      // accents: hat, tilde, bar, vec, dot over a single symbol
      if (nm === 'mover' && name(upN) === 'mo' && ACCENT_CHARS[text(upN).trim()] !== undefined && upN.getAttribute('accent') !== 'false') {
        return `<m:acc><m:accPr><m:chr m:val="${esc(ACCENT_CHARS[text(upN).trim()])}"/></m:accPr>${wrapE(one(base, cx))}</m:acc>`;
      }
      if ((nm === 'mover' || nm === 'munder') && /^[⏞⏟⏜⏝]$/.test(text(nm === 'mover' ? upN : lowN).trim())) {
        const ch = text(nm === 'mover' ? upN : lowN).trim();
        return `<m:groupChr><m:groupChrPr><m:chr m:val="${ch}"/><m:pos m:val="${nm === 'mover' ? 'top' : 'bot'}"/><m:vertJc m:val="${nm === 'mover' ? 'bot' : 'top'}"/></m:groupChrPr>${wrapE(one(base, cx))}</m:groupChr>`;
      }
      let b = one(base, cx);
      if (upN) b = `<m:limUpp><m:e>${b}</m:e><m:lim>${one(upN, cx)}</m:lim></m:limUpp>`;
      if (lowN) b = `<m:limLow><m:e>${b}</m:e><m:lim>${one(lowN, cx)}</m:lim></m:limLow>`;
      return b;
    }
    case 'mtable':
      return tableToOmml(n, cx);
    default:
      return seq(k, cx) || (k.length === 0 ? leafRun(n, cx) : '');
  }
}

/**
 * @param {string} tex  LaTeX of the equation (no $ delimiters)
 * @param {{ tag?: string, sizePt?: number, display?: boolean }} opts  tag = equation number text such as "(3)";
 *   display false = a formula inside a line of text
 * @returns {string|null} a `<m:oMathPara>` element for a Word paragraph (`<m:oMath>` when display is false),
 *   or null when it cannot be converted
 */
export function texToOmmlPara(tex, { tag = '', sizePt = 11, display = true } = {}) {
  try {
    if (typeof window === 'undefined' || !window.katex || typeof DOMParser === 'undefined') return null;
    const html = window.katex.renderToString(String(tex), { output: 'mathml', displayMode: display, throwOnError: true, strict: 'ignore', macros: { ...KATEX_MACROS } });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const mathEl = doc.querySelector('math');
    if (!mathEl) return null;
    const cx = { ...ctx0(), sizeHp: Math.round(sizePt * 2) };
    let body = one(mathEl, cx);
    if (!body.trim()) return null;
    if (tag) body += run(`    ${tag}`, { nor: true, sizeHp: cx.sizeHp });
    const math = `<m:oMath>${body}</m:oMath>`;
    return display ? `<m:oMathPara>${math}</m:oMathPara>` : math;
  } catch {
    return null;
  }
}

export const OMML_NS_DECL = M_NS;
