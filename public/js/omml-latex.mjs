/**
 * Word's native equations (Office Math Markup, ECMA-376 Part 1 §22.1) -> LaTeX.
 * Works on DOM elements (browser DOMParser, or @xmldom/xmldom in tests). Covers every math object of the schema;
 * unknown wrappers (tracked insertions, content controls, hyperlinks) are read through.
 */

import { mathText, joinTex, functionName, textToLatex, charToLatex, symbolChar } from './math-chars.mjs';

export const M_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const elems = (n) => Array.from(n?.childNodes || []).filter((c) => c.nodeType === 1);
const isM = (n, name) => n.namespaceURI === M_NS && n.localName === name;
const child = (n, name) => elems(n).find((c) => isM(c, name)) || null;
const children = (n, name) => elems(n).filter((c) => isM(c, name));
const attr = (el, name, ns = M_NS) => (el?.hasAttributeNS(ns, name) ? el.getAttributeNS(ns, name) : el?.hasAttribute(name) ? el.getAttribute(name) : null);
/** <m:xPr><m:name m:val="…"/></m:xPr>: the value, or the default when the property is absent. */
const prop = (n, pr, name, dflt) => {
  const el = child(child(n, pr) || n, name);
  const v = el ? attr(el, 'val') : null;
  return v === null ? dflt : v;
};
const flag = (n, pr, name) => {
  const el = child(child(n, pr) || n, name);
  return Boolean(el) && !/^(0|false|off)$/i.test(attr(el, 'val') || '');
};

const DELIM = { '(': '(', ')': ')', '[': '[', ']': ']', '{': '\\{', '}': '\\}', '|': '|', '│': '|', '∣': '|', '‖': '\\|', '∥': '\\|', '⟨': '\\langle', '⟩': '\\rangle', '〈': '\\langle', '〉': '\\rangle', '〈': '\\langle', '〉': '\\rangle', '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil', '⟦': '[', '⟧': ']', '/': '/', '↑': '\\uparrow', '↓': '\\downarrow', '': '.' };
const NARY = { '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '∯': '\\oiint', '∰': '\\oiiint', '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '⋃': '\\bigcup', '∪': '\\bigcup', '⋂': '\\bigcap', '∩': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge', '⨁': '\\bigoplus', '⨂': '\\bigotimes', '⨀': '\\bigodot', '⨄': '\\biguplus', '⨆': '\\bigsqcup' };
// accent character -> [over one symbol, over several]
const ACCENTS = {
  '\u0302': ['\\hat', '\\widehat'], '^': ['\\hat', '\\widehat'], '\u02c6': ['\\hat', '\\widehat'],
  '\u0303': ['\\tilde', '\\widetilde'], '~': ['\\tilde', '\\widetilde'], '\u02dc': ['\\tilde', '\\widetilde'],
  '\u0304': ['\\bar', '\\overline'], '\u0305': ['\\bar', '\\overline'], '\u00af': ['\\bar', '\\overline'], '\u203e': ['\\bar', '\\overline'],
  '\u20d7': ['\\vec', '\\overrightarrow'], '\u2192': ['\\vec', '\\overrightarrow'], '\u20d6': ['\\overleftarrow', '\\overleftarrow'], '\u20e1': ['\\overleftrightarrow', '\\overleftrightarrow'], '\u20d1': ['\\overrightharpoon', '\\overrightharpoon'],
  '\u0307': ['\\dot'], '\u02d9': ['\\dot'], '\u0308': ['\\ddot'], '\u00a8': ['\\ddot'], '\u20db': ['\\overset{\\cdot\\cdot\\cdot}'],
  '\u030c': ['\\check', '\\check'], '\u02c7': ['\\check'], '\u0306': ['\\breve'], '\u02d8': ['\\breve'], '\u0301': ['\\acute'], '\u00b4': ['\\acute'], '\u0300': ['\\grave'], '`': ['\\grave'], '\u030a': ['\\mathring'], '\u02da': ['\\mathring'], '\u0332': ['\\underline', '\\underline'],
  '\u23de': ['\\overbrace', '\\overbrace'], '\ufe37': ['\\overbrace', '\\overbrace'], '\u23b4': ['\\overbrace', '\\overbrace'], '\u23df': ['\\underbrace', '\\underbrace'], '\ufe38': ['\\underbrace', '\\underbrace'], '\u23b5': ['\\underbrace', '\\underbrace']
};
// braces typed as a "limit" under or over an expression (presentation forms included)
const BRACE_MARKS = { '︸': 'underbrace', '⏟': 'underbrace', '⎵': 'underbrace', '︷': 'overbrace', '⏞': 'overbrace', '⎴': 'overbrace' };
const SCRIPT_FONTS = { 'double-struck': 'mathbb', script: 'mathcal', fraktur: 'mathfrak', 'sans-serif': 'mathsf', monospace: 'mathtt' };
const OPERATOR_BASE = /^\\(?:lim|max|min|sup|inf|limsup|liminf|det|gcd|Pr|operatorname\{[^{}]*\})$/;

/** A base that can take a script without braces: one letter or command, or a delimited group. */
const isAtom = (t) => /^(?:.|\\[A-Za-z]+|\\[A-Za-z]+\{[^{}]*\}|\{[^{}]*\})$/u.test(t) || /^\\left(?![\s\S]*\\left)[\s\S]*\\right(?:\\[A-Za-z]+|.)$/.test(t);
const scriptBase = (t) => (!t ? '{}' : isAtom(t) ? t : `{${t}}`);

/* ---------- runs ---------- */

function runText(r) {
  let out = '';
  for (const c of elems(r)) {
    if (c.localName === 't' && (c.namespaceURI === M_NS || c.namespaceURI === W_NS)) out += c.textContent;
    else if (c.namespaceURI === W_NS && c.localName === 'sym') out += symbolChar(attr(c, 'font', W_NS), attr(c, 'char', W_NS));
    else if (c.namespaceURI === W_NS && (c.localName === 'br' || c.localName === 'cr')) out += '\n';
    else if (c.namespaceURI === W_NS && c.localName === 'tab') out += '\u2003';
  }
  return out;
}

function runStyle(r) {
  const nor = flag(r, 'rPr', 'nor');
  const sty = prop(r, 'rPr', 'sty', null);
  const scr = prop(r, 'rPr', 'scr', null);
  return { nor, sty, scr, key: `${nor}|${sty}|${scr}` };
}

/** Normal-text runs: words stay words, math symbols typed among them stay math. */
const textRun = (text) =>
  text.split(/([\u00b1\u00d7\u00f7\u0370-\u03ff\u2190-\u23ff\u27c0-\u2bff]+)/u).reduce((out, part, i) => joinTex(out, i % 2 ? mathText(part) : textToLatex(part)), '');

function runToTex({ style, text }, ctx) {
  if (ctx.align && text.includes('&')) return text.split('&').map((t) => runToTex({ style, text: t }, { ...ctx, align: false })).join('&');
  if (style.nor) return textRun(text);
  const wrap = SCRIPT_FONTS[style.scr] || (style.sty === 'b' ? 'mathbf' : style.sty === 'bi' ? 'boldsymbol' : style.sty === 'p' ? 'mathrm' : '');
  const lines = text.split('\n').map((line) =>
    line.split(/((?:[A-Za-z]\p{M}*)+|(?:(?![A-Za-z])\p{L}\p{M}*)+)/u).reduce((out, part, i) => {
      if (!part) return out;
      if (!(i % 2)) {
        // a space typed between two words of a formula is visible in Word, so it stays visible
        const spaced = part.replace(/^[ ]+$/, ctx.afterWord ? '\\ ' : ' ');
        ctx.afterWord = /[\p{L}\p{N}]$/u.test(part);
        return joinTex(out, spaced === '\\ ' ? spaced : mathText(spaced.replace(/ +/g, '')));
      }
      ctx.afterWord = true;
      const fn = !style.scr && style.sty !== 'b' && style.sty !== 'bi' ? functionName(part) : null;
      if (fn) return joinTex(out, fn.trim());
      let tex = mathText(part);
      if (wrap && (wrap !== 'mathrm' || /[A-Za-z]/.test(part))) tex = wrap === 'mathbf' && tex.startsWith('\\') ? `\\boldsymbol{${tex}}` : `\\${wrap}{${tex}}`;
      return joinTex(out, tex);
    }, '')
  );
  return lines.join(' \\\\ ');
}

/* ---------- objects ---------- */

function sequence(nodes, ctx) {
  let out = '';
  let run = null; // Word splits words over several runs: join equal neighbours before looking for "sin", "lim"
  const flush = () => {
    if (run) out = joinTex(out, runToTex(run, ctx));
    run = null;
  };
  for (const n of nodes) {
    if (isM(n, 'r')) {
      const style = runStyle(n);
      const text = runText(n);
      if (run && run.style.key === style.key) run.text += text;
      else {
        flush();
        run = { style, text };
      }
      continue;
    }
    flush();
    out = joinTex(out, convert(n, ctx));
    if (n.namespaceURI === M_NS) ctx.afterWord = true;
  }
  flush();
  return out;
}

const inner = (n, name, ctx) => {
  const c = child(n, name);
  return c ? sequence(elems(c), { ...ctx, afterWord: false }).trim() : '';
};

/** The only math object inside <m:e>, when there is exactly one ("(" + noBar fraction is a binomial). */
function onlyObject(e) {
  const kids = elems(e).filter((c) => !(c.namespaceURI === M_NS && /Pr$/.test(c.localName)));
  return kids.length === 1 && kids[0].namespaceURI === M_NS ? kids[0] : null;
}

const matrixRows = (m, ctx) => children(m, 'mr').map((mr) => children(mr, 'e').map((e) => sequence(elems(e), { ...ctx, afterWord: false }).trim()).join(' & '));
const eqRows = (arr, ctx) => children(arr, 'e').map((e) => sequence(elems(e), { ...ctx, align: true, afterWord: false }).trim());
/** A matrix with columns justified right, left, right, left … is an aligned block written as a matrix. */
function pairedColumns(m) {
  const mPr = child(m, 'mPr');
  const mcs = mPr && child(mPr, 'mcs');
  const justify = mcs ? children(mcs, 'mc').flatMap((mc) => Array(Number(prop(mc, 'mcPr', 'count', '1')) || 1).fill(prop(mc, 'mcPr', 'mcJc', 'center'))) : [];
  return justify.length >= 2 && justify.every((j, i) => j === (i % 2 ? 'left' : 'right'));
}
const alignedRows = (m, ctx) => children(m, 'mr').map((mr) =>
  // the space set before a relation in Word is implied by aligned
  children(mr, 'e').map((e) => sequence(elems(e), { ...ctx, afterWord: false }).trim().replace(/^(?:\\[;:,]|\\quad)\s*/, '')).join(' & '));

/** A limit; a stacked one (equation array) becomes \substack. */
function limit(n, name, ctx) {
  const e = child(n, name);
  const only = e && onlyObject(e);
  if (only && isM(only, 'eqArr')) return `\\substack{${eqRows(only, ctx).join(' \\\\ ')}}`;
  return inner(n, name, ctx);
}

function delimited(n, ctx) {
  const beg = prop(n, 'dPr', 'begChr', '(');
  const end = prop(n, 'dPr', 'endChr', ')');
  const sep = prop(n, 'dPr', 'sepChr', '|');
  const es = children(n, 'e');
  const only = es.length === 1 ? onlyObject(es[0]) : null;
  if (only && isM(only, 'f') && prop(only, 'fPr', 'type', 'bar') === 'noBar' && beg === '(' && end === ')') return `\\binom{${inner(only, 'num', ctx)}}{${inner(only, 'den', ctx)}}`;
  if (only && beg === '{' && end === '' && (isM(only, 'eqArr') || isM(only, 'm'))) return `\\begin{cases}${(isM(only, 'eqArr') ? eqRows(only, ctx) : matrixRows(only, ctx)).join(' \\\\ ')}\\end{cases}`;
  if (only && isM(only, 'm')) {
    const env = beg === '(' && end === ')' ? 'pmatrix' : beg === '[' && end === ']' ? 'bmatrix' : beg === '{' && end === '}' ? 'Bmatrix' : /^[|∣│]$/.test(beg) && beg === end ? 'vmatrix' : /^[‖∥]$/.test(beg) && beg === end ? 'Vmatrix' : null;
    if (env) return `\\begin{${env}}${matrixRows(only, ctx).join(' \\\\ ')}\\end{${env}}`;
  }
  const parts = es.map((e) => sequence(elems(e), { ...ctx, afterWord: false }).trim());
  const middle = /^[|∣│]$/.test(sep) ? ' \\middle| ' : /^[‖∥]$/.test(sep) ? ' \\middle\\| ' : mathText(sep);
  const left = DELIM[beg];
  const right = DELIM[end];
  if (left === undefined || right === undefined) return `${mathText(beg)}${parts.join(mathText(sep))}${mathText(end)}`;
  if (left === '.' && right === '.') return parts.join(mathText(sep));
  return `\\left${left} ${parts.join(middle)} \\right${right}`;
}

function nary(n, ctx) {
  const chr = prop(n, 'naryPr', 'chr', '∫');
  const op = chr === '' ? '' : NARY[chr] || `\\mathop{${charToLatex(chr)}}`;
  const integral = /int$/.test(op);
  const loc = prop(n, 'naryPr', 'limLoc', integral ? 'subSup' : 'undOvr');
  const lower = flag(n, 'naryPr', 'subHide') ? '' : limit(n, 'sub', ctx);
  const upper = flag(n, 'naryPr', 'supHide') ? '' : limit(n, 'sup', ctx);
  const mode = !(lower || upper) ? '' : loc === 'undOvr' ? (integral ? '\\limits' : '') : integral ? '' : '\\nolimits';
  return joinTex(`${op}${mode}${lower ? `_{${lower}}` : ''}${upper ? `^{${upper}}` : ''}`, inner(n, 'e', ctx));
}

function object(n, ctx) {
  switch (n.localName) {
    case 'f': {
      const num = inner(n, 'num', ctx);
      const den = inner(n, 'den', ctx);
      const type = prop(n, 'fPr', 'type', 'bar');
      if (type === 'noBar') return `\\genfrac{}{}{0pt}{}{${num}}{${den}}`;
      if (type === 'skw') return `{}^{${num}}\\!/\\!{}_{${den}}`;
      if (type === 'lin') return `${num}/${den}`;
      return `\\frac{${num}}{${den}}`;
    }
    case 'rad': {
      const degree = flag(n, 'radPr', 'degHide') ? '' : inner(n, 'deg', ctx);
      return degree ? `\\sqrt[${degree}]{${inner(n, 'e', ctx)}}` : `\\sqrt{${inner(n, 'e', ctx)}}`;
    }
    case 'sSup': {
      let sup = inner(n, 'sup', ctx);
      if (sup === '{}^{\\circ}') sup = '\\circ';
      const base = scriptBase(inner(n, 'e', ctx));
      return /^'+$/.test(sup) ? `${base}${sup}` : `${base}^{${sup}}`;
    }
    case 'sSub': return `${scriptBase(inner(n, 'e', ctx))}_{${inner(n, 'sub', ctx)}}`;
    case 'sSubSup': return `${scriptBase(inner(n, 'e', ctx))}_{${inner(n, 'sub', ctx)}}^{${inner(n, 'sup', ctx)}}`;
    case 'sPre': {
      const sub = inner(n, 'sub', ctx);
      const sup = inner(n, 'sup', ctx);
      return `{}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}${scriptBase(inner(n, 'e', ctx))}`;
    }
    case 'd': return delimited(n, ctx);
    case 'nary': return nary(n, ctx);
    case 'func': {
      let name = inner(n, 'fName', ctx);
      name = name.replace(/^\\mathrm\{([A-Za-z]+)\}$/, '\\operatorname{$1}').replace(/^([A-Za-z]{2,})$/, '\\operatorname{$1}');
      const arg = inner(n, 'e', ctx);
      return /^(?:\\left|\(|\[)/.test(arg) ? `${name}${arg}` : joinTex(name, arg ? (/^[A-Za-z0-9]/.test(arg) && /\\[A-Za-z]+$/.test(name) ? arg : ` ${arg}`) : '');
    }
    case 'acc': {
      const chr = prop(n, 'accPr', 'chr', '\u0302');
      const base = inner(n, 'e', ctx);
      if (!chr) return base;
      const accent = ACCENTS[chr];
      if (!accent) return `\\overset{${mathText(chr)}}{${base}}`;
      const single = /^(?:.|\\[A-Za-z]+)$/u.test(base);
      return `${single || !accent[1] ? accent[0] : accent[1]}{${base}}`;
    }
    case 'bar': return prop(n, 'barPr', 'pos', 'bot') === 'top' ? `\\overline{${inner(n, 'e', ctx)}}` : `\\underline{${inner(n, 'e', ctx)}}`;
    case 'box': return inner(n, 'e', ctx);
    case 'borderBox': {
      let body = inner(n, 'e', ctx);
      const up = flag(n, 'borderBoxPr', 'strikeBLTR');
      const down = flag(n, 'borderBoxPr', 'strikeTLBR');
      if (up || down) body = `\\${up && down ? 'xcancel' : up ? 'cancel' : 'bcancel'}{${body}}`;
      const bare = ['hideTop', 'hideBot', 'hideLeft', 'hideRight'].every((k) => flag(n, 'borderBoxPr', k));
      return bare ? body : `\\boxed{${body}}`;
    }
    case 'groupChr': {
      const pos = prop(n, 'groupChrPr', 'pos', 'bot');
      const chr = prop(n, 'groupChrPr', 'chr', pos === 'top' ? '\u23de' : '\u23df');
      const base = inner(n, 'e', ctx);
      if (chr === '\u23df' || chr === '\u23dd' || chr === '\ufe38') return `\\underbrace{${base}}`;
      if (chr === '\u23de' || chr === '\u23dc' || chr === '\ufe37') return `\\overbrace{${base}}`;
      const arrow = { '→': 'rightarrow', '←': 'leftarrow', '↔': 'leftrightarrow' }[chr];
      if (arrow) return `\\${pos === 'top' ? 'over' : 'under'}${arrow}{${base}}`;
      return `\\${pos === 'top' ? 'overset' : 'underset'}{${mathText(chr)}}{${base}}`;
    }
    case 'limLow':
    case 'limUpp': {
      const low = n.localName === 'limLow';
      const base = inner(n, 'e', ctx);
      const lim = limit(n, 'lim', ctx);
      if (!lim) return base;
      const brace = BRACE_MARKS[lim];
      if (brace) return `\\${brace}{${base}}`;
      // a bar typed as the limit is an underline / overline
      if (/^(?:\\underline\{\{\}\}|\\overline\{\{\}\}|\\_|¯|―|—)$/.test(lim)) return `\\${low ? 'underline' : 'overline'}{${base}}`;
      if (OPERATOR_BASE.test(base) || base.startsWith(low ? '\\underbrace' : '\\overbrace')) return `${base}${low ? '_' : '^'}{${lim}}`;
      return `\\${low ? 'underset' : 'overset'}{${lim}}{${base}}`;
    }
    case 'm': return pairedColumns(n)
      ? `\\begin{aligned}${alignedRows(n, ctx).join(' \\\\ ')}\\end{aligned}`
      : `\\begin{matrix}${matrixRows(n, ctx).join(' \\\\ ')}\\end{matrix}`;
    case 'eqArr': {
      // Word's own numbered equation (typed as "E=mc^2#(1)"): an array spread to the margins, "#" before the number
      const numbered = flag(n, 'eqArrPr', 'maxDist');
      const rows = eqRows(n, ctx).map((r) => (numbered ? r.replace(/\s*\\#\s*/, ' \\qquad ') : r));
      if (numbered && rows.length === 1) return rows[0].trim();
      const env = rows.some((r) => /(?<!\\)&/.test(r)) ? 'aligned' : 'gathered';
      return `\\begin{${env}}${rows.join(' \\\\ ')}\\end{${env}}`;
    }
    case 'phant': {
      const body = inner(n, 'e', ctx);
      const show = child(child(n, 'phantPr') || n, 'show');
      return show && /^(0|false|off)$/i.test(attr(show, 'val') || '') ? `\\phantom{${body}}` : body;
    }
    default: return /Pr$/.test(n.localName) ? '' : sequence(elems(n), ctx);
  }
}

function convert(n, ctx) {
  if (n.namespaceURI === M_NS) {
    if (n.localName === 'oMathPara') {
      const parts = children(n, 'oMath').map((m) => sequence(elems(m), { ...ctx, afterWord: false }).trim()).filter(Boolean);
      return parts.length > 1 ? `\\begin{gathered}${parts.join(' \\\\ ')}\\end{gathered}` : parts[0] || '';
    }
    if (n.localName === 'r') return runToTex({ style: runStyle(n), text: runText(n) }, ctx);
    return object(n, ctx);
  }
  // Word content inside a formula: tracked changes, content controls, hyperlinks, plain text runs
  if (['del', 'moveFrom', 'pPr', 'rPr', 'Fallback'].includes(n.localName)) return '';
  if (n.namespaceURI === W_NS && n.localName === 'r') return textToLatex(runText(n));
  return sequence(elems(n), ctx);
}

/**
 * @param {Element} element an <m:oMath> or <m:oMathPara>
 * @returns {string} LaTeX without $ delimiters ('' for an empty formula)
 */
export function ommlToLatex(element) {
  return sequence([element], { afterWord: false, align: false }).replace(/\s{2,}/g, ' ').trim();
}
