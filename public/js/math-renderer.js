export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fallbackLatexToHtml(tex) {
  let out = escapeHtml(tex.trim());

  // Fractions: \frac{a}{b}
  out = out.replace(
    /\\frac\{([^{}]+)\}\{([^{}]+)\}/g,
    '<span class="math-frac"><span class="num">$1</span><span class="den">$2</span></span>'
  );

  // Square roots: \sqrt{x}
  out = out.replace(/\\sqrt\{([^{}]+)\}/g, '√($1)');

  // Common LaTeX commands & academic symbols
  const replacements = [
    [/\\mathrm\{([^{}]+)\}/g, '<span style="font-style:normal">$1</span>'],
    [/\\mathcal\{L\}/g, '𝓛'],
    [/\\mathbb\{E\}/g, '𝔼'],
    [/\\mathbb\{R\}/g, 'ℝ'],
    [/\\hat\{([^{}]+)\}/g, '$1̂'],
    [/\\tilde\{([^{}]+)\}/g, '$1̃'],
    [/\\arg\\min/g, '<span style="font-style:normal">arg min</span>'],
    [/\\sum/g, '∑'],
    [/\\exp/g, '<span style="font-style:normal">exp</span>'],
    [/\\log/g, '<span style="font-style:normal">log</span>'],
    [/\\ell/g, 'ℓ'],
    [/\\theta/g, 'θ'],
    [/\\beta/g, 'β'],
    [/\\alpha/g, 'α'],
    [/\\lambda/g, 'λ'],
    [/\\eta/g, 'η'],
    [/\\psi/g, 'ψ'],
    [/\\cdot/g, '·'],
    [/\\mid/g, '|'],
    [/\\in/g, '∈'],
    [/\\quad/g, '&emsp;'],
    [/\\left|\\right/g, ''],
    [/\\left/g, ''],
    [/\\right/g, ''],
    [/\\\{/g, '{'],
    [/\\\}/g, '}'],
    [/\\\|/g, '‖']
  ];

  for (const [pattern, repl] of replacements) {
    out = out.replace(pattern, repl);
  }

  // Subscripts and superscripts: _{...}, ^{...}, _x, ^x
  out = out.replace(/_\{([^{}]+)\}/g, '<sub>$1</sub>');
  out = out.replace(/\^\{([^{}]+)\}/g, '<sup>$1</sup>');
  out = out.replace(/_([A-Za-z0-9])/g, '<sub>$1</sub>');
  out = out.replace(/\^([A-Za-z0-9])/g, '<sup>$1</sup>');

  return out;
}

/** Macros papers use without defining them in the text (amsmath / physics / common ML notation). */
export const KATEX_MACROS = {
  '\\argmax': '\\operatorname*{arg\\,max}',
  '\\argmin': '\\operatorname*{arg\\,min}',
  '\\softmax': '\\operatorname{softmax}',
  '\\sigmoid': '\\operatorname{sigmoid}',
  '\\relu': '\\operatorname{ReLU}',
  '\\Var': '\\operatorname{Var}',
  '\\Cov': '\\operatorname{Cov}',
  '\\E': '\\mathbb{E}',
  '\\Prob': '\\mathbb{P}',
  '\\R': '\\mathbb{R}',
  '\\N': '\\mathbb{N}',
  '\\Z': '\\mathbb{Z}',
  '\\C': '\\mathbb{C}',
  '\\norm': '\\left\\lVert #1 \\right\\rVert',
  '\\abs': '\\left\\lvert #1 \\right\\rvert',
  '\\inner': '\\left\\langle #1 \\right\\rangle',
  '\\mat': '\\mathbf{#1}',
  '\\vect': '\\mathbf{#1}',
  '\\trans': '^{\\top}',
  '\\bm': '\\boldsymbol{#1}'
};

// ── MathJax 4 (SVG) as a lazy second engine: only downloaded when KaTeX fails on a formula ──
const mjCache = new Map(); // key -> svg html | '' (MathJax failed too)
let mjLoad = null;
let mjNotify = 0;

function loadMathJax() {
  if (mjLoad) return mjLoad;
  mjLoad = new Promise((resolve, reject) => {
    window.MathJax = {
      loader: { load: ['[tex]/physics', '[tex]/cancel', '[tex]/braket', '[tex]/mhchem', '[tex]/color', '[tex]/boldsymbol', '[tex]/mathtools', '[tex]/noundefined'] },
      tex: {
        packages: { '[+]': ['physics', 'cancel', 'braket', 'mhchem', 'color', 'boldsymbol', 'mathtools', 'noundefined'] },
        macros: Object.fromEntries(Object.entries(KATEX_MACROS).map(([k, v]) => { const n = Math.max(0, ...[...String(v).matchAll(/#(\d)/g)].map((m) => +m[1])); return [k.replace(/^\\/, ''), n ? [v, n] : v]; }))
      },
      startup: { typeset: false },
      options: { enableEnrichment: false, enableSpeech: false, enableBraille: false, enableExplorer: false, enableAssistiveMml: false }
    };
    const s = document.createElement('script');
    s.src = new URL('vendor/mathjax/tex-svg.js', document.baseURI).href;
    s.onload = () => window.MathJax.startup.promise.then(() => resolve(window.MathJax), reject);
    s.onerror = () => reject(new Error('MathJax failed to load'));
    document.head.appendChild(s);
  });
  mjLoad.catch(() => {});
  return mjLoad;
}

function queueMathJax(key, tex, displayMode) {
  mjCache.set(key, ''); // placeholder so the same formula is queued once; the KaTeX fallback shows meanwhile
  loadMathJax()
    .then((MJ) => MJ.tex2svgPromise(tex, { display: displayMode }))
    .then((node) => {
      if (node.querySelector('[data-mjx-error]')) { mjCache.set(key, ''); return; }
      const svg = node.querySelector('svg');
      if (svg) mjCache.set(key, svg.outerHTML);
    })
    .catch(() => {})
    .then(() => {
      clearTimeout(mjNotify);
      mjNotify = setTimeout(() => window.dispatchEvent(new Event('mathjax-rendered')), 60);
    });
}

export function renderLatex(tex, displayMode = false) {
  const cleanTex = String(tex || '')
    .trim()
    .replace(/^\$\$/, '')
    .replace(/\$\$$/, '')
    .replace(/^\$/, '')
    .replace(/\$$/, '')
    .trim();

  if (typeof window !== 'undefined' && window.katex) {
    const opts = { displayMode, strict: false, macros: KATEX_MACROS };
    try {
      return window.katex.renderToString(cleanTex, { ...opts, throwOnError: true });
    } catch {
      // KaTeX cannot parse it: MathJax understands far more LaTeX (physics, braket, cancel, mathtools, …)
      const key = (displayMode ? 'D' : 'I') + cleanTex;
      if (mjCache.has(key)) {
        const svg = mjCache.get(key);
        if (svg) return displayMode ? `<div class="mj-display">${svg}</div>` : `<span class="mj-inline">${svg}</span>`;
      } else {
        queueMathJax(key, cleanTex, displayMode);
      }
    }
    try {
      return window.katex.renderToString(cleanTex, { ...opts, throwOnError: false });
    } catch {
      // Fallback below
    }
  }

  const formatted = fallbackLatexToHtml(cleanTex);
  return displayMode
    ? `<span class="display-math-fallback">${formatted}</span>`
    : `<span class="inline-math-fallback">${formatted}</span>`;
}

/**
 * Finds runs of whitespace-separated tokens that are bare LaTeX (contain a \\command with balanced braces and only
 * math-looking neighbours) and hands each run to `emit`, which returns the replacement text.
 */
export function wrapBareLatex(text, emit) {
  const parts = String(text).split(/(\s+)/); // keep separators
  const isMathTok = (t) => {
    if (!t || t.startsWith('@@RICH_TOK_')) return false;
    if (/^[A-Za-z]$|^[0-9.,]+$|^[()|=+\-*/<>,;]$/.test(t)) return true;
    if (!/[\\^_{}=+]/.test(t)) return false;
    const bare = t.replace(/\{[^{}]*\}/g, '').replace(/\\[A-Za-z]+/g, '');
    return !/[A-Za-z]{3,}/.test(bare);
  };
  const hasCmd = (t) => /\\[A-Za-z]{2,}/.test(t);
  const balanced = (t) => { let d = 0; for (const c of t) { if (c === '{') d++; else if (c === '}') d--; if (d < 0) return false; } return d === 0; };
  const out = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (!hasCmd(parts[i] || '') || !isMathTok((parts[i] || '').replace(/[.,;:]+$/, ''))) { out.push(parts[i], parts[i + 1] ?? ''); continue; }
    let a = i, b = i;
    while (a - 2 >= 0 && isMathTok(parts[a - 2]) && out.length >= (i - a + 2) * 2) a -= 2;
    while (b + 2 < parts.length && isMathTok(parts[b + 2])) b += 2;
    // left extension was only possible over tokens already pushed; pop them back
    const popped = (i - a) / 2;
    for (let k = 0; k < popped; k++) { out.pop(); out.pop(); }
    let run = parts.slice(a, b + 1).join('');
    let tail = '';
    const m = run.match(/[.,;:]+$/);
    if (m) { tail = m[0]; run = run.slice(0, -tail.length); }
    if (balanced(run)) out.push(emit(run) + tail, parts[b + 1] ?? '');
    else out.push(parts.slice(a, b + 1).join(''), parts[b + 1] ?? '');
    i = b;
  }
  return out.join('');
}

/**
 * Renders an academic paragraph preserving:
 * - Inline LaTeX math ($...$)
 * - Citation pills ([1], [2, 3])
 * - Highlighted Glossary terms (with tooltips)
 */
export function renderRichAcademicText(rawText, glossary = [], highlightGlossary = false) {
  const text = String(rawText || '');
  const tokens = [];

  // 1. Protect inline math $...$
  let working = text.replace(/\$([^$\n]+?)\$/g, (_, mathExpr) => {
    const idx = tokens.length;
    tokens.push(renderLatex(mathExpr, false));
    return `@@RICH_TOK_${idx}@@`;
  });

  // 1b. LaTeX the translator left without $...$ delimiters (e.g. "\\hat{s}^{\\prime} = a\\hat{s}+b") is still math
  working = wrapBareLatex(working, (mathExpr) => {
    const idx = tokens.length;
    tokens.push(renderLatex(mathExpr, false));
    return `@@RICH_TOK_${idx}@@`;
  });

  // Escape HTML on plain text portion
  working = escapeHtml(working);

  // 1b2. Scripts from the PDF reader: F_RGB written in maths letters, D_{R} / T_{c} for letters with no Unicode script form
  working = working.replace(/(?<=[\u{1D400}-\u{1D7FF}\u210E\u2032])([_^])([\u{1D400}-\u{1D7FF}\u210E]{2,})|(?<!\\)([_^])\{([^{}\s<>&@]{1,4})\}/gu, (_, m1, w1, m2, w2) => {
    const idx = tokens.length;
    tokens.push((m1 || m2) === '^' ? `<sup>${w1 || w2}</sup>` : `<sub>${w1 || w2}</sub>`);
    return `@@RICH_TOK_${idx}@@`;
  });

  // 1c. Web addresses and DOIs in the text stay clickable (the text is already HTML-escaped, so only http(s) can reach href)
  const linkTok = (url, label) => {
    const idx = tokens.length;
    tokens.push(`<a class="auto-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    return `@@RICH_TOK_${idx}@@`;
  };
  const trimEnd = (u) => {
    let tail = '';
    while (/[.,;:!?)\]]$/.test(u) && !(u.endsWith(')') && u.includes('('))) {
      tail = u.slice(-1) + tail;
      u = u.slice(0, -1);
    }
    return [u, tail];
  };
  working = working.replace(/https?:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s<>"'@])+/g, (m) => {
    const [u, tail] = trimEnd(m);
    return u.length > 10 ? linkTok(u, u) + tail : m;
  });
  working = working.replace(/\b(10\.\d{4,9}\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s<>"'@])+)/g, (m) => {
    const [u, tail] = trimEnd(m);
    return linkTok(`https://doi.org/${u}`, u) + tail;
  });

  // 2. Style citations [1], [2, 3]
  working = working.replace(/\[(\d+(?:[\s,–-]+\d+)*)\]/g, (_, nums) => {
    const idx = tokens.length;
    tokens.push(`<span class="cite-pill" title="Trích dẫn tài liệu tham khảo">[${nums}]</span>`);
    return `@@RICH_TOK_${idx}@@`;
  });

  // 2b. Preserve inline typography: ***bold italic***, **bold**, *italic*
  // (Inline $...$ math is already protected inside @@RICH_TOK_n@@, so math '*' operators are untouched)
  working = working.replace(/\*\*\*(?=\S)([^*\n]*?\S)\*\*\*/g, (_, inner) => {
    const idx = tokens.length;
    tokens.push(`<strong><em>${inner}</em></strong>`);
    return `@@RICH_TOK_${idx}@@`;
  });
  working = working.replace(/\*\*(?=\S)([^*\n]*?\S)\*\*/g, (_, inner) => {
    const idx = tokens.length;
    tokens.push(`<strong>${inner}</strong>`);
    return `@@RICH_TOK_${idx}@@`;
  });
  working = working.replace(/(?<![*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/g, (_, inner) => {
    const idx = tokens.length;
    tokens.push(`<em>${inner}</em>`);
    return `@@RICH_TOK_${idx}@@`;
  });

  // 2c. Render Unicode superscripts/subscripts + common chemical formulas, ions & scientific units cleanly as <sup>/<sub>
  const SUP_FROM_UNI = {
    '\u2070': '0', '\u00B9': '1', '\u00B2': '2', '\u00B3': '3', '\u2074': '4', '\u2075': '5', '\u2076': '6',
    '\u2077': '7', '\u2078': '8', '\u2079': '9', '\u207A': '+', '\u207B': '−', '\u207C': '=', '\u207D': '(', '\u207E': ')',
    '\u207F': 'n', '\u2071': 'i', '\u1D43': 'a', '\u1D47': 'b', '\u1D9C': 'c', '\u1D48': 'd', '\u1D49': 'e'
  };
  const SUB_FROM_UNI = {
    '\u2080': '0', '\u2081': '1', '\u2082': '2', '\u2083': '3', '\u2084': '4', '\u2085': '5', '\u2086': '6',
    '\u2087': '7', '\u2088': '8', '\u2089': '9', '\u208A': '+', '\u208B': '−', '\u208C': '=', '\u208D': '(', '\u208E': ')',
    '\u2090': 'a', '\u2091': 'e', '\u2092': 'o', '\u2093': 'x', '\u2095': 'h', '\u2096': 'k', '\u2097': 'l',
    '\u2098': 'm', '\u2099': 'n', '\u209A': 'p', '\u209B': 's', '\u209C': 't', '\u1D62': 'i', '\u1D63': 'r', '\u1D64': 'u', '\u1D65': 'v'
  };

  // Fix legacy "Quả sung. 1" caption mistranslation and glue accidental space inside broken chemical formulas (ASCII or Unicode subscripts, e.g. "NiFe2 O4" or "NiFe₂ O₄" -> "NiFe₂O₄")
  working = working
    .replace(/\bQuả sung\.?\s*(\d+)/gi, 'Hình $1')
    .replace(/\b((?:[A-Z][a-z]?[\d\u2080-\u2089]*)*[A-Z][a-z]?[\d\u2080-\u2089]+)\s+((?:[A-Z][a-z]?[\d\u2080-\u2089]*)+)\b/g, (m, a, b) => (/^(?:O|H|N|S|C|Cl|Br|Fe|Ti|Zn|Cu|Co|Mn|Ni|Mg|Ca|Al|Si|Ba|Sr|La|Cr|Pb|Zr|Sn|Bi|Li|Na|K)[\d\u2080-\u2089]*$/.test(b) ? `${a}${b}` : m))
    .replace(/\b(Ni|Fe|Co|Mn|Cu|Zn|Mg|Ca|Al|Ti|Cr|Ag|Au|Pb|Ba|Sr|La|Li|Na|K|O|H|Cl|OH)\s+([1-6]?[+−-])(?![\w\d])/g, '$1$2')
    .replace(/([μµ])\s+B\b/g, '$1B');

  // Render chemical formulas (e.g., NiFe2O4, Fe3O4, TiO2, H2O, CO2, Al2O3, Mn1-xZnxFe2O4)
  working = working.replace(
    /\b((?:(?:Ni|Fe|Co|Mn|Cu|Zn|Mg|Ca|Al|Si|Ti|Cr|Ba|Sr|La|Zr|Sn|Bi|Pb|Ag|Au|Li|Na|K|Cl|Br|Na|H|C|N|O|S|P|F)\d*){2,})\b/g,
    (formula) => {
      if (!/\d/.test(formula)) return formula;
      const styled = formula.replace(/([A-Za-z])(\d+)/g, '$1<sub>$2</sub>');
      const idx = tokens.length;
      tokens.push(styled);
      return `@@RICH_TOK_${idx}@@`;
    }
  );

  // Render ions (Ni2+, Fe3+, O2-, H+, OH-)
  working = working.replace(/\b(Ni|Fe|Co|Mn|Cu|Zn|Mg|Ca|Al|Ti|Cr|Ag|Au|Pb|Ba|Sr|La|Li|Na|K|O|H|Cl|OH)([1-6]?[+−-])(?![\w\d])/g, (_, el, chg) => {
    const idx = tokens.length;
    tokens.push(`${el}<sup>${chg.replace('-', '−')}</sup>`);
    return `@@RICH_TOK_${idx}@@`;
  });

  // Render Bohr magneton (μB -> μ<sub>B</sub>) and negative-exponent units (cm-1, s-1, m-2, g-1, mol-1, K-1)
  working = working.replace(/([μµ])B\b/g, (_, mu) => {
    const idx = tokens.length;
    tokens.push(`${mu}<sub>B</sub>`);
    return `@@RICH_TOK_${idx}@@`;
  });
  working = working.replace(/\b(cm|mm|nm|μm|µm|km|m|s|g|kg|mg|mol|L|K|A|V|Hz)([−-])([1-4])\b/g, (_, u, _sign, exp) => {
    const idx = tokens.length;
    tokens.push(`${u}<sup>−${exp}</sup>`);
    return `@@RICH_TOK_${idx}@@`;
  });
  working = working.replace(/\b10([−-])(\d{1,2})\b/g, (_, _sign, exp) => {
    const idx = tokens.length;
    tokens.push(`10<sup>−${exp}</sup>`);
    return `@@RICH_TOK_${idx}@@`;
  });

  // Render Unicode superscript/subscript runs into crisp uniform HTML <sup>/<sub> tags
  working = working.replace(/([\u2070\u00B9\u00B2\u00B3\u2074-\u2079\u207A-\u207E\u207F\u2071]+)/g, (m) => {
    const dec = [...m].map((c) => SUP_FROM_UNI[c] || c).join('');
    const idx = tokens.length;
    tokens.push(`<sup>${dec}</sup>`);
    return `@@RICH_TOK_${idx}@@`;
  });
  working = working.replace(/([\u2080-\u208E\u2090-\u209C\u1D62-\u1D65]+)/g, (m) => {
    const dec = [...m].map((c) => SUB_FROM_UNI[c] || c).join('');
    const idx = tokens.length;
    tokens.push(`<sub>${dec}</sub>`);
    return `@@RICH_TOK_${idx}@@`;
  });

  // 3. Highlight active glossary terms in translation pane
  if (highlightGlossary && Array.isArray(glossary) && glossary.length > 0) {
    const termsToMatch = [];
    for (const g of glossary) {
      if (g.target) termsToMatch.push({ term: g.target, entry: g });
      if (g.source && g.source !== g.target) termsToMatch.push({ term: g.source, entry: g });
    }
    termsToMatch.sort((a, b) => b.term.length - a.term.length);

    for (const item of termsToMatch) {
      const escaped = item.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(${escaped})`, 'gi');
      working = working.replace(regex, (match) => {
        const idx = tokens.length;
        const ruleText =
          item.entry.mode === 'keep'
            ? `Glossary: Giữ nguyên gốc (${item.entry.source})`
            : `Glossary: ${item.entry.source} → ${item.entry.target}`;
        tokens.push(`<mark class="gloss-term" title="${escapeHtml(ruleText)}">${match}</mark>`);
        return `@@RICH_TOK_${idx}@@`;
      });
    }
  }

  // 4. Restore protected HTML tokens
  for (let i = tokens.length - 1; i >= 0; i--) {
    working = working.split(`@@RICH_TOK_${i}@@`).join(tokens[i]);
  }

  return working;
}
