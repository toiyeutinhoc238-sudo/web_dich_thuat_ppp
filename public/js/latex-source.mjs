// LaTeX source of a paper (e.g. arXiv e-print, flattened to one file) -> reader blocks.
// Inline and display math stay as LaTeX ($...$ / $$...$$), figures / tables keep their caption, lists become bullets,
// theorem-like environments get their label, \cite / \ref / \eqref are resolved to numbers.
// Pure string processing (no DOM), so it also runs under Node for tests.

let seq = 0;
const makeId = (p) => `${p}_tx_${Date.now().toString(36)}_${(seq++).toString(36)}`;

/* ---------- small TeX helpers ---------- */

/** Reads a balanced {...} group starting at s[i] === '{'. Returns { text, end } (end is the index after '}') or null. */
function readGroup(s, i) {
  if (s[i] !== '{') return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return { text: s.slice(i + 1, j), end: j + 1 };
    }
  }
  return null;
}

function readOptional(s, i) {
  while (/\s/.test(s[i] || '')) i++;
  if (s[i] !== '[') return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '[') depth++;
    else if (s[j] === ']') {
      depth--;
      if (depth === 0) return { text: s.slice(i + 1, j), end: j + 1 };
    }
  }
  return null;
}

/** Replaces every \cmd[opt]{arg}... occurrence using fn(args[]) (nargs mandatory groups). */
function replaceCommand(s, name, nargs, fn) {
  const re = new RegExp(`\\\\${name}(?![A-Za-z])`, 'g');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    let i = m.index + m[0].length;
    const opt = readOptional(s, i);
    if (opt) i = opt.end;
    const args = [];
    let ok = true;
    for (let k = 0; k < nargs; k++) {
      while (/\s/.test(s[i] || '')) i++;
      const g = readGroup(s, i);
      if (!g) { ok = false; break; }
      args.push(g.text);
      i = g.end;
    }
    if (!ok) continue;
    out += s.slice(last, m.index) + fn(args, opt && opt.text);
    last = i;
    re.lastIndex = i;
  }
  return out + s.slice(last);
}

const ACCENTS = {
  "'": { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', y: 'ý', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú', c: 'ć', n: 'ń', s: 'ś', z: 'ź' },
  '`': { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù', A: 'À', E: 'È', O: 'Ò', U: 'Ù' },
  '"': { a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', A: 'Ä', E: 'Ë', O: 'Ö', U: 'Ü', y: 'ÿ' },
  '^': { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û', A: 'Â', E: 'Ê', O: 'Ô' },
  '~': { a: 'ã', n: 'ñ', o: 'õ', A: 'Ã', N: 'Ñ', O: 'Õ' },
  c: { c: 'ç', C: 'Ç', s: 'ş', S: 'Ş' },
  v: { c: 'č', s: 'š', z: 'ž', r: 'ř', e: 'ě', n: 'ň', C: 'Č', S: 'Š', Z: 'Ž' },
  u: { a: 'ă', g: 'ğ' },
  H: { o: 'ő', u: 'ű' },
  '=': { a: 'ā', e: 'ē', o: 'ō', u: 'ū', i: 'ī' }
};
const SPECIALS = { ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ' };

function fixAccents(s) {
  s = s.replace(/\\(['`"^~=])\s*\{?\\?([A-Za-z])\}?/g, (all, a, ch) => ACCENTS[a]?.[ch] || ch);
  s = s.replace(/\\([cvuH])\s*\{([A-Za-z])\}/g, (all, a, ch) => ACCENTS[a]?.[ch] || ch);
  s = s.replace(/\\([cvuH]) ([A-Za-z])/g, (all, a, ch) => ACCENTS[a]?.[ch] || ch);
  s = s.replace(/\\(ss|ae|AE|oe|OE|aa|AA|o|O|l|L)(?![A-Za-z])\s?/g, (all, k) => SPECIALS[k] || '');
  return s;
}

/* ---------- preamble: macros, theorem names ---------- */

function parseMacros(preamble, spans = null) {
  const macros = new Map(); // name -> { n, body }
  const add = (name, n, body) => {
    if (name && !macros.has(name)) macros.set(name, { n: Number(n) || 0, body });
  };
  const re = /\\(?:re)?newcommand\*?\s*\{?\s*\\([A-Za-z]+)\s*\}?|\\providecommand\*?\s*\{?\s*\\([A-Za-z]+)\s*\}?|\\DeclareMathOperator\*?\s*\{\s*\\([A-Za-z]+)\s*\}|\\def\s*\\([A-Za-z]+)/g;
  let m;
  while ((m = re.exec(preamble))) {
    let i = m.index + m[0].length;
    if (m[3]) {
      const g = readGroup(preamble, preamble.indexOf('{', i));
      if (g) { add(m[3], 0, `\\operatorname{${g.text}}`); spans?.push([m.index, g.end]); }
      continue;
    }
    const name = m[1] || m[2] || m[4];
    let n = 0;
    const br = /^\s*\[(\d)\]/.exec(preamble.slice(i));
    if (br) { n = Number(br[1]); i += br[0].length; }
    const opt = /^\s*\[[^\]]*\]/.exec(preamble.slice(i)); // default value of first argument (rare) - ignored
    if (opt) i += opt[0].length;
    while (/\s/.test(preamble[i] || '')) i++;
    if (m[4]) {
      // \def\x#1#2{...}
      const hashes = /^((?:#\d)*)/.exec(preamble.slice(i));
      n = hashes[1].length / 2;
      i += hashes[1].length;
    }
    const g = readGroup(preamble, i);
    if (g) { add(name, n, g.text); spans?.push([m.index, g.end]); }
  }
  return macros;
}

function expandMacros(math, macros) {
  if (!macros.size) return math;
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const [name, { n, body }] of macros) {
      if (!math.includes(`\\${name}`)) continue;
      if (n === 0) {
        const re = new RegExp(`\\\\${name}(?![A-Za-z])\\s?`, 'g');
        const next = math.replace(re, () => body);
        if (next !== math) { math = next; changed = true; }
      } else {
        const next = replaceCommand(math, name, n, (args) => body.replace(/#(\d)/g, (a, d) => args[Number(d) - 1] ?? ''));
        if (next !== math) { math = next; changed = true; }
      }
    }
    if (!changed) break;
  }
  return math;
}

function cleanMath(m, macros) {
  let s = expandMacros(m, macros);
  s = s
    .replace(/\\label\{[^}]*\}/g, '')
    .replace(/\\(?:nonumber|notag)\b/g, '')
    .replace(/\\mbox\b/g, '\\text')
    .replace(/\\bm\b/g, '\\boldsymbol')
    .replace(/\\mathbbm\b/g, '\\mathbb')
    .replace(/\\(?:left|right)\s*\.(?![A-Za-z])/g, (a) => (a.includes('left') ? '\\left.' : '\\right.'))
    .replace(/\\ensuremath\{([^}]*)\}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

/* ---------- bibliography ---------- */

function parseBbl(bbl) {
  const items = [];
  if (!bbl) return items;
  const re = /\\bibitem\s*(\[[\s\S]*?\])?\s*\{([^}]+)\}([\s\S]*?)(?=\\bibitem|\\end\{thebibliography\}|$)/g;
  let m;
  while ((m = re.exec(bbl))) {
    items.push({
      key: m[2].trim(),
      label: m[1] ? m[1].slice(1, -1).replace(/\s+/g, ' ').replace(/~/g, ' ').trim() : '',
      text: m[3]
    });
  }
  return items;
}

/* ---------- inline cleaning ---------- */

const DROP_WITH_ARG = [
  'vspace', 'hspace', 'vskip', 'hskip', 'setlength', 'addtolength', 'thispagestyle', 'pagestyle', 'index', 'bibliographystyle',
  'bibliography', 'includegraphics', 'phantom', 'hphantom', 'vphantom', 'raisebox', 'rule', 'colorlet', 'definecolor', 'newcolumntype',
  'pagecolor', 'setcounter', 'addcontentsline', 'markboth', 'markright', 'stepcounter'
];
const UNWRAP = [
  'textsc', 'texttt', 'textsf', 'textrm', 'textnormal', 'underline', 'mbox', 'hbox', 'uppercase',
  'lowercase', 'MakeUppercase', 'MakeLowercase', 'textup', 'textmd', 'acr', 'ac', 'acrshort', 'acf', 'sloppy', 'boldsymbol_', 'bf', 'it',
  'textsuperscript', 'textsubscript', 'underbar', 'xspace', 'sout', 'uline', 'hl', 'mathbf_'
];
const NOOP = /\\(?:centering|noindent|clearpage|newpage|pagebreak|linebreak|smallskip|medskip|bigskip|hfill|vfill|small|footnotesize|scriptsize|tiny|normalsize|large|Large|LARGE|huge|Huge|raggedright|raggedleft|protect|relax|par\b|break|nobreak|allowbreak|appendix|FloatBarrier|fussy|sloppy|onecolumn|twocolumn|frenchspacing|nolinebreak|strut|null|unskip|ignorespaces|maketitle|tableofcontents|listoffigures|listoftables|bibliographystyle\{[^}]*\}|bibliography\{[^}]*\}|printbibliography(?:\[[^\]]*\])?)(?![A-Za-z])\s?/g;

function makeInlineCleaner(ctx) {
  const { macros, bib, authorYear } = ctx;

  const citeText = (keys, kind) => {
    const list = keys.split(',').map((k) => k.trim()).filter(Boolean);
    if (!list.length) return '';
    const parts = list.map((k) => {
      const idx = bib.findIndex((b) => b.key === k);
      if (authorYear && idx >= 0 && bib[idx].label) {
        const lm = bib[idx].label.match(/^(.*?)\s*\(?(\d{4}[a-z]?)\)?$/);
        if (lm) return kind === 't' ? `${lm[1]} (${lm[2]})` : `${lm[1]}, ${lm[2]}`;
        return bib[idx].label;
      }
      return idx >= 0 ? String(idx + 1) : k;
    });
    if (authorYear && bib.length) return kind === 't' ? parts.join('; ') : `(${parts.join('; ')})`;
    return `[${parts.join(', ')}]`;
  };

  return function clean(text) {
    let s = String(text || '');
    s = s.replace(/\\verb\*?\s*([|!+"'])(.*?)\1/g, (a, d, t) => t.replace(/[\\{}$]/g, ''));
    s = s.replace(/\\\$/g, '\u0002D');
    // protect math
    const maths = [];
    const keep = (body, wrap) => {
      maths.push(wrap(cleanMath(body, macros)));
      return `\u0001${maths.length - 1}\u0001`;
    };
    s = s.replace(/\$\$([\s\S]+?)\$\$/g, (a, b) => keep(b, (x) => `$$${x}$$`));
    s = s.replace(/\\\(([\s\S]+?)\\\)/g, (a, b) => keep(b, (x) => `$${x}$`));
    s = s.replace(/\$([^$]+?)\$/g, (a, b) => keep(b, (x) => `$${x}$`));

    // text-mode macros (\ie, \eg, \mbf ...) - math is protected above and expanded by cleanMath
    s = expandMacros(s, macros);
    s = s.replace(/\\%/g, '%').replace(/\\&/g, '&').replace(/\\_/g, '_').replace(/\\#/g, '#').replace(/\\\{/g, '\u0002L').replace(/\\\}/g, '\u0002R');
    s = s.replace(/\\(?:footnotemark|footnotetext)(?:\[[^\]]*\])?/g, '');
    s = s.replace(/\\(cite[a-zA-Z]*)\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]*)\}/g, (a, cmd, keys) => {
      const kind = /^cite(t|alt|author|text)/i.test(cmd) ? 't' : 'p';
      return citeText(keys, kind);
    });
    s = s.replace(/\\(eqref)\s*\{([^}]*)\}/g, (a, c, k) => `(\u0003${k.trim()}\u0003)`);
    s = s.replace(/\\(?:ref|autoref|cref|Cref|pageref|nameref|vref)\*?\s*\{([^}]*)\}/g, (a, k) => `\u0003${k.trim()}\u0003`);
    s = s.replace(/\\label\{[^}]*\}/g, '');
    s = replaceCommand(s, 'footnote', 1, (a) => ` (${a[0]})`);
    s = replaceCommand(s, 'footnotetext', 1, () => '');
    s = replaceCommand(s, 'thanks', 1, () => '');
    s = replaceCommand(s, 'href', 2, (a) => a[1]);
    s = replaceCommand(s, 'url', 1, (a) => a[0]);
    s = replaceCommand(s, 'texorpdfstring', 2, (a) => a[1]);
    s = replaceCommand(s, 'textcolor', 2, (a) => a[1]);
    s = replaceCommand(s, 'color', 1, () => '');
    s = replaceCommand(s, 'colorbox', 2, (a) => a[1]);
    for (const name of DROP_WITH_ARG) s = replaceCommand(s, name, 1, () => '');
    s = s.replace(/\\includegraphics\s*(\[[^\]]*\])?\s*\{[^}]*\}/g, '');
    const wrapEmph = (txt, marker) => {
      const m = String(txt || '').match(/^(\s*)([\s\S]*?)(\s*)$/);
      return m && m[2] ? `${m[1]}${marker}${m[2]}${marker}${m[3]}` : txt;
    };
    s = replaceCommand(s, 'textbf', 1, (a) => wrapEmph(a[0], '**'));
    s = replaceCommand(s, 'textit', 1, (a) => wrapEmph(a[0], '*'));
    s = replaceCommand(s, 'emph', 1, (a) => wrapEmph(a[0], '*'));
    s = replaceCommand(s, 'textsl', 1, (a) => wrapEmph(a[0], '*'));
    for (const name of UNWRAP) s = replaceCommand(s, name, 1, (a) => a[0]);
    s = s.replace(/\{\\(?:bf|bfseries)\s+([^{}]*)\}/g, (_, t) => wrapEmph(t, '**'));
    s = s.replace(/\{\\(?:it|em|itshape|sl|slshape)\s+([^{}]*)\}/g, (_, t) => wrapEmph(t, '*'));
    s = s.replace(/\{\\(?:sc|tt|sf|rm|scshape|ttfamily|sffamily|rmfamily|mdseries|upshape)\s+([^{}]*)\}/g, '$1');
    s = fixAccents(s);
    s = s.replace(/\\\\(\[[^\]]*\])?/g, ' ').replace(/\\(?:newline|quad|qquad|enspace|;|,|:|!|\s)/g, ' ').replace(/\\-/g, '');
    s = s.replace(/``/g, '“').replace(/''/g, '”').replace(/---/g, '—').replace(/--/g, '–').replace(/~/g, ' ');
    s = s.replace(NOOP, ' ');
    // remaining unknown commands: \cmd{arg} -> arg, bare \cmd removed
    for (let pass = 0; pass < 3; pass++) s = s.replace(/\\[A-Za-z]+\*?\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\[A-Za-z]+\*?/g, ' ');
    s = s.replace(/[{}]/g, '');
    s = s.replace(/\u0002D/g, '$').replace(/\u0002L/g, '{').replace(/\u0002R/g, '}');
    s = s.replace(/\u0001(\d+)\u0001/g, (a, i) => maths[Number(i)]);
    return s.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
  };
}

/* ---------- document walk ---------- */

const THEOREM_DEFAULT = {
  theorem: 'Theorem', lemma: 'Lemma', proposition: 'Proposition', corollary: 'Corollary', definition: 'Definition',
  remark: 'Remark', example: 'Example', claim: 'Claim', conjecture: 'Conjecture', assumption: 'Assumption', fact: 'Fact', property: 'Property',
  thm: 'Theorem', lem: 'Lemma', prop: 'Proposition', cor: 'Corollary', defn: 'Definition', rem: 'Remark'
};
const SKIP_ENV = new Set(['tikzpicture', 'comment', 'verbatim', 'lstlisting', 'algorithm', 'algorithm*', 'algorithmic', 'thebibliography', 'minted', 'filecontents', 'pgfpicture', 'wrapfigure_']);
const MATH_ENV = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'eqnarray', 'eqnarray*', 'displaymath', 'flalign', 'flalign*', 'alignat', 'alignat*', 'split']);
const SECTION_RE = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\s*(?:\[[^\]]*\])?\s*\{/g;

function findEnd(s, env, from) {
  // finds the matching \end{env} for a \begin{env} whose content starts at `from`
  const open = `\\begin{${env}}`;
  const close = `\\end{${env}}`;
  let depth = 1;
  let i = from;
  while (i < s.length) {
    const o = s.indexOf(open, i);
    const c = s.indexOf(close, i);
    if (c < 0) return -1;
    if (o >= 0 && o < c) { depth++; i = o + open.length; continue; }
    depth--;
    if (depth === 0) return c;
    i = c + close.length;
  }
  return -1;
}

/**
 * @param {string} tex   flattened LaTeX (with \documentclass ... \end{document})
 * @param {{bbl?:string, id?:string, fileName?:string}} opts
 */
export function parseLatexPaper(tex, opts = {}) {
  tex = String(tex || '').replace(/\r\n/g, '\n').replace(/(^|[^\\])%[^\n]*/g, '$1').replace(/\\%/g, '\\%');
  const bi = tex.indexOf('\\begin{document}');
  const preamble = bi >= 0 ? tex.slice(0, bi) : '';
  let body = bi >= 0 ? tex.slice(bi + '\\begin{document}'.length) : tex;
  const ei = body.lastIndexOf('\\end{document}');
  if (ei >= 0) body = body.slice(0, ei);

  const macros = parseMacros(tex);
  {
    const spans = [];
    parseMacros(body, spans);
    spans.sort((a, b) => b[0] - a[0]).forEach(([a, b]) => { body = body.slice(0, a) + body.slice(b); });
  }
  const theoremNames = new Map(Object.entries(THEOREM_DEFAULT));
  for (const m of preamble.matchAll(/\\newtheorem\*?\s*\{([^}]+)\}\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) theoremNames.set(m[1].trim(), m[2].trim());

  const bib = parseBbl(opts.bbl || '');
  const authorYear = bib.length > 0 && bib.filter((b) => /\(\d{4}[a-z]?\)\s*$|\d{4}[a-z]?\)?$/.test(b.label)).length >= bib.length * 0.6;
  const clean = makeInlineCleaner({ macros, bib, authorYear });

  // title / authors
  const grab = (cmd, src) => {
    const i = src.search(new RegExp(`\\\\${cmd}(?![A-Za-z])`));
    if (i < 0) return '';
    let j = i + cmd.length + 1;
    const opt = readOptional(src, j);
    if (opt) j = opt.end;
    while (/\s/.test(src[j] || '')) j++;
    const g = readGroup(src, j);
    return g ? g.text : '';
  };
  const all = tex;
  const titleRaw = grab('title', all);
  const authorRaw = grab('author', all);
  const title = clean(titleRaw.replace(/\\\\/g, ' ')) || (opts.fileName || 'LaTeX paper').replace(/\.tex$/i, '');
  const authors = clean(
    authorRaw
      .replace(/\\(?:And|AND|and)\b/g, ', ')
      .replace(/\\\\/g, ', ')
      .replace(/\\(?:email|institute|affiliation|address|inst)\s*\{[^}]*\}/g, '')
      .replace(/\\(?:IEEEauthorblockN|IEEEauthorblockA)\s*\{/g, '{')
  )
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '')
    .replace(/(,\s*)+/g, ', ')
    .replace(/^,\s*|,\s*$/g, '')
    .slice(0, 500);

  // cut away what is never translated
  body = body.replace(/\\begin\{thebibliography\}[\s\S]*?\\end\{thebibliography\}/g, '');
  body = body.replace(/\\(?:title|author|date)\s*(?:\[[^\]]*\])?\s*\{/g, (m0, off) => m0); // kept: removed below with brace matching
  for (const cmd of ['title', 'author', 'date', 'maketitle']) {
    body = replaceCommand(body, cmd, cmd === 'maketitle' ? 0 : 1, () => '');
  }

  const blocks = [];
  const counters = { sec: [0, 0, 0], fig: 0, tab: 0, eq: 0, thm: new Map() };
  const labels = new Map(); // key -> display number
  let ctxNumber = '';
  const push = (b) => blocks.push({ translated: '', edited: false, ...b, id: makeId(b.type[0]) });
  const pushPara = (text, type = 'paragraph', extra = {}) => {
    const t = clean(text);
    if (t.length < 2 || !/[\p{L}\p{N}]/u.test(t)) return;
    push({ type, source: t, ...extra });
  };
  const noteLabels = (text, number) => {
    for (const m of text.matchAll(/\\label\{([^}]*)\}/g)) if (number) labels.set(m[1].trim(), number);
  };

  const pushMath = (src, numbered) => {
    noteLabels(src, numbered ? String(counters.eq + 1) : '');
    if (numbered) counters.eq += 1;
    let m = cleanMath(src, macros);
    if (!m) return;
    m = m.replace(/^\\begin\{(?:split|aligned)\}([\s\S]*)\\end\{(?:split|aligned)\}$/, '\\begin{aligned}$1\\end{aligned}');
    const eq = `$$${m}$$`;
    push({ type: 'math', source: eq, translated: eq, eqNumber: numbered ? String(counters.eq) : '' });
  };
  const mathEnvBody = (env, inner) => {
    const base = env.replace('*', '');
    let b = inner;
    if (/^(align|alignat|flalign|eqnarray)$/.test(base)) b = `\\begin{aligned}${b.replace(/^\s*\{\d+\}/, '')}\\end{aligned}`.replace(/&=&/g, '&=');
    else if (/^(gather)$/.test(base)) b = `\\begin{gathered}${b}\\end{gathered}`;
    else if (base === 'multline') b = `\\begin{gathered}${b}\\end{gathered}`;
    return b;
  };

  const flushProse = (chunk) => {
    if (!chunk || !chunk.trim()) return;
    // display math written as \[ \] or $$ $$
    const parts = chunk.split(/(\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$)/g);
    let carry = '';
    for (const part of parts) {
      if (/^\\\[/.test(part) || /^\$\$/.test(part)) {
        if (carry.trim()) emitParas(carry);
        carry = '';
        pushMath(part.replace(/^\\\[|\\\]$/g, '').replace(/^\$\$|\$\$$/g, ''), false);
      } else carry += part;
    }
    if (carry.trim()) emitParas(carry);
  };
  const emitParas = (text) => {
    for (const p of text.split(/\n\s*\n/)) {
      noteLabels(p, ctxNumber);
      pushPara(p);
    }
  };

  const emitList = (kind, inner) => {
    const items = inner.split(/\\item(?![A-Za-z])/).slice(1);
    items.forEach((it, i) => {
      let text = it;
      let marker = '';
      const opt = readOptional(text, 0);
      if (opt) { marker = clean(opt.text); text = text.slice(opt.end); }
      // nested lists inside an item: handled by walking its text
      const nestedRe = /\\begin\{(itemize|enumerate|description)\}/;
      const nm = nestedRe.exec(text);
      let head = text;
      let nested = null;
      if (nm) {
        const endAt = findEnd(text, nm[1], nm.index + nm[0].length);
        if (endAt >= 0) {
          head = text.slice(0, nm.index);
          nested = { kind: nm[1], inner: text.slice(nm.index + nm[0].length, endAt) };
        }
      }
      noteLabels(head, ctxNumber);
      const label = kind === 'enumerate' ? `${i + 1}. ` : marker ? `${marker} ` : '';
      const t = clean(head);
      if (t.length > 1) push({ type: 'bullet', source: label + t });
      if (nested) emitList(nested.kind, nested.inner);
    });
  };

  const emitCaptions = (inner, kind) => {
    const caps = [];
    const re = /\\caption\*?\s*(?:\[[^\]]*\])?\s*\{/g;
    let m;
    while ((m = re.exec(inner))) {
      const g = readGroup(inner, m.index + m[0].length - 1);
      if (g) caps.push(g.text);
    }
    if (kind === 'fig') counters.fig += 1;
    else counters.tab += 1;
    const num = kind === 'fig' ? counters.fig : counters.tab;
    noteLabels(inner, String(num));
    // labels may be a sub-figure's label; they all resolve to the figure number
    caps.forEach((c, i) => {
      const prefix = (kind === 'fig' ? 'Figure ' : 'Table ') + num + (caps.length > 1 ? ` (${String.fromCharCode(97 + i)})` : '');
      pushPara(`${prefix}: ${c}`, 'caption');
    });
  };

  const walk = (s) => {
    let pos = 0;
    const re = new RegExp(`${SECTION_RE.source}|\\\\begin\\{([A-Za-z*]+)\\}`, 'g');
    let m;
    while ((m = re.exec(s))) {
      flushProse(s.slice(pos, m.index));
      pos = m.index;
      if (m[1]) {
        const g = readGroup(s, m.index + m[0].length - 1);
        if (!g) { pos = re.lastIndex; continue; }
        const level = { part: 0, chapter: 1, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 4 }[m[1]];
        const starred = m[2] === '*';
        let num = '';
        if (!starred && level >= 1 && level <= 3) {
          counters.sec[level - 1] += 1;
          for (let k = level; k < 3; k++) counters.sec[k] = 0;
          num = counters.sec.slice(0, level).join('.');
          ctxNumber = num;
        }
        const text = clean(g.text);
        if (text) push({ type: level >= 4 ? 'paragraph' : 'heading', level: Math.min(4, level + 1), source: level >= 4 ? text : (num ? `${num} ${text}` : text), ...(level >= 4 ? {} : {}) });
        // labels directly after the heading
        const after = s.slice(g.end, g.end + 120);
        const lm = /^\s*\\label\{([^}]*)\}/.exec(after);
        if (lm && num) labels.set(lm[1].trim(), num);
        pos = g.end;
        re.lastIndex = g.end;
        continue;
      }
      const env = m[3];
      const contentStart = m.index + m[0].length;
      const endAt = findEnd(s, env, contentStart);
      if (endAt < 0) { pos = re.lastIndex; continue; }
      const inner = s.slice(contentStart, endAt);
      const after = endAt + `\\end{${env}}`.length;
      const base = env.replace('*', '');

      if (SKIP_ENV.has(env) || SKIP_ENV.has(base)) {
        if (base === 'algorithm') {
          const cm = /\\caption\*?\s*\{/.exec(inner);
          const g = cm ? readGroup(inner, cm.index + cm[0].length - 1) : null;
          if (g) pushPara(`Algorithm: ${g.text}`, 'caption');
        }
      } else if (MATH_ENV.has(env)) {
        const star = env.endsWith('*') || base === 'displaymath' || base === 'split';
        pushMath(mathEnvBody(env, inner), !star);
      } else if (base === 'abstract') {
        push({ type: 'heading', level: 2, source: 'Abstract' });
        for (const p of inner.split(/\n\s*\n/)) pushPara(p);
      } else if (base === 'figure') {
        emitCaptions(inner, 'fig');
      } else if (base === 'table') {
        emitCaptions(inner, 'tab');
      } else if (base === 'itemize' || base === 'enumerate' || base === 'description') {
        emitList(base, inner);
      } else if (base === 'proof') {
        walkTheorem('Proof', inner, false);
      } else if (theoremNames.has(env) || theoremNames.has(base)) {
        walkTheorem(theoremNames.get(env) || theoremNames.get(base), inner, true, env);
      } else if (/^(tabular|tabularx|longtable|array|figure|wrapfigure|sidewaysfigure|sidewaystable|subfigure|picture)$/.test(base)) {
        // bare table body: nothing translatable
      } else {
        walk(inner); // center, minipage, quote, flushleft ... : just unwrap
      }
      pos = after;
      re.lastIndex = after;
    }
    flushProse(s.slice(pos));
  };

  const walkTheorem = (name, inner, numbered, env) => {
    let num = '';
    if (numbered) {
      const n = (counters.thm.get(name) || 0) + 1;
      counters.thm.set(name, n);
      num = String(n);
    }
    const mark = blocks.length;
    let text = inner;
    const opt = readOptional(text, 0);
    let title = '';
    if (opt) { title = clean(opt.text); text = text.slice(opt.end); }
    noteLabels(text, num);
    const head = name === 'Proof' ? 'Proof.' : `${name}${num ? ' ' + num : ''}${title ? ` (${title})` : ''}.`;
    walk(text);
    const first = blocks.slice(mark).find((b) => b.type === 'paragraph');
    if (first) first.source = `${head} ${first.source}`;
    else blocks.splice(mark, 0, { id: makeId('p'), type: 'paragraph', source: head, translated: '', edited: false });
  };

  walk(body);

  // resolve \ref / \eqref placeholders
  const resolve = (t) => String(t).replace(/\u0003([^\u0003]*)\u0003/g, (a, k) => labels.get(k) || '?');
  for (const b of blocks) if (typeof b.source === 'string') b.source = resolve(b.source);

  // references (not translated)
  if (bib.length) {
    push({ type: 'heading', level: 2, source: 'References' });
    bib.forEach((b, i) => {
      const t = clean(b.text.replace(/\\newblock/g, ' ').replace(/\\(?:em|emph)\s*\{?/g, ''));
      if (t) push({ type: 'reference', refNumber: authorYear ? '' : String(i + 1), source: t, translated: t });
    });
  }

  const head = [{ id: makeId('t'), type: 'title', source: title, translated: '', edited: false }];
  if (authors) head.push({ id: makeId('m'), type: 'meta', source: authors, translated: authors, edited: false });
  const out = [...head, ...blocks];

  return {
    title,
    sourceType: 'tex',
    sourceMeta: {
      fileName: opts.fileName || (opts.id ? `arXiv:${opts.id}` : 'paper.tex'),
      pages: Math.max(1, Math.ceil(tex.length / 3200)),
      layout: /twocolumn|IEEEtran|neurips|icml|acl|cvpr/i.test(preamble) ? '2-column' : 'single-column',
      citationId: opts.id ? `arXiv:${opts.id} (mã nguồn LaTeX)` : 'LaTeX Source (.tex)',
      fromLatexSource: true
    },
    blocks: out
  };
}
