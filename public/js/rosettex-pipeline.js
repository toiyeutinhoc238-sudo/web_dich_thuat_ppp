/**
 * RosetTeX-Inspired Academic Translation Pipeline
 * Inspired by 20235106-huynk/rosettex:
 * 1. Deterministic Placeholder Masking (Math, Citations, Cross-Refs, URLs)
 * 2. Native .tex Source Parsing & Overleaf-ready .tex Reconstruction
 * 3. 19+ Academic Languages with Language-Specific Scholarly Style Guides
 * 4. Automated Translation Quality Audit (`PPP Check` — inspired by `rosettex check`)
 */

import { getLangStyleRules } from './translation-checks.mjs';
export const LANGUAGES_19 = [
  { code: 'vi', label: 'Tiếng Việt (Vietnamese)' },
  { code: 'en', label: 'English (Tiếng Anh)' },
  { code: 'zh', label: '中文 简体 (Chinese Simplified)' },
  { code: 'zh-TW', label: '繁體中文 (Chinese Traditional)' },
  { code: 'ja', label: '日本語 (Japanese)' },
  { code: 'ko', label: '한국어 (Korean)' },
  { code: 'fr', label: 'Français (French)' },
  { code: 'de', label: 'Deutsch (German)' },
  { code: 'es', label: 'Español (Spanish)' },
  { code: 'it', label: 'Italiano (Italian)' },
  { code: 'pt', label: 'Português (Portuguese)' },
  { code: 'ru', label: 'Русский (Russian)' },
  { code: 'ar', label: 'العربية (Arabic)' },
  { code: 'hi', label: 'हिन्दी (Hindi)' },
  { code: 'th', label: 'ไทย (Thai)' },
  { code: 'id', label: 'Bahasa Indonesia' },
  { code: 'pl', label: 'Polski (Polish)' },
  { code: 'nl', label: 'Nederlands (Dutch)' },
  { code: 'tr', label: 'Türkçe (Turkish)' }
];

export const LANGUAGE_STYLE_GUIDES = {
  vi: [
    'Use formal Vietnamese academic register (e.g., "Chúng tôi đề xuất", "Kết quả thực nghiệm cho thấy", "độ chính xác", "ý nghĩa thống kê").',
    'Never translate author surnames, model/dataset proper nouns (e.g., Transformer, ResNet, ImageNet, WMT, BLEU, SOFA), or code identifiers.',
    'Preserve decimal points and numeric precision exactly as in the source (e.g., 28.4, p < 0.05, 95% CI).',
    'Keep a clean single space around inline placeholders and citations (e.g., "ma trận ⟦MATH_1⟧ ⟦CITE_1⟧").',
    'Keep paragraph length close to the source (aim for 1.0x–1.35x) so 2-column academic page layouts do not overflow.'
  ].join(' '),
  en: 'Use concise, idiomatic peer-reviewed English scholarly prose (IEEE/Nature/ACL register). Keep math, citations, and numeric precision untouched.',
  zh: '使用规范的中文学术论文书面语（如"本文提出""实验结果表明"），数学符号与中文之间保留适当间距，专有名词与模型名保留英文原名。',
  'zh-TW': '使用台灣/繁體學術期刊標準用語，保留模型與資料集英文原名及所有數學公式與引用標記。',
  ja: '学術論文の常体（「である」調）を使用し、専門用語は学会標準訳または英語併記とする。数式・引用・数値は厳密に保持すること。',
  ko: '학술 논문 문어체(~한다, ~이다)를 사용하고, 모델명·데이터셋명 및 모든 수식·인용·수치를 원문 그대로 보존하십시오.',
  fr: 'Utilisez un registre académique français rigoureux (nous proposons, les résultats montrent), respectez la typographie scientifique et préservez strictement les formules et citations.',
  de: 'Verwenden Sie präzise deutsche Wissenschaftssprache (Passiv/Wir-Form konsistent), behalten Sie Fachnamen, Formeln, Zahlen und Zitate exakt bei.',
  es: 'Utilice registro académico formal en español científico, manteniendo intactos nombres propios, modelos, cifras, fórmulas y citas.'
};

export function getStyleGuideForLanguage(langCode) {
  const rich = getLangStyleRules(langCode);
  if (rich) return (langCode === 'vi' ? LANGUAGE_STYLE_GUIDES.vi + ' ' : '') + rich;
  return (
    LANGUAGE_STYLE_GUIDES[langCode] ||
    `Use rigorous, peer-reviewed academic prose in the target language (${langCode}). Never translate proper nouns, model names, dataset names, or author surnames. Keep every placeholder token, number, and citation exact.`
  );
}

/* ==========================================================================
   1. DETERMINISTIC PLACEHOLDER MASKING & RESTORATION (RosetTeX Sheet Isolation)
   ========================================================================== */
export function maskAcademicPlaceholders(text) {
  let masked = String(text || '');
  const map = [];

  const register = (prefix, regex) => {
    masked = masked.replace(regex, (match) => {
      const idx = map.length + 1;
      const token = `⟦${prefix}_${idx}⟧`;
      map.push({ token, value: match, kind: prefix });
      return token;
    });
  };

  // Order matters: display math -> inline math -> LaTeX refs/cites -> bracket citations -> URLs
  register('DMATH', /\$\$[\s\S]+?\$\$/g);
  register('DMATH', /\\\[[\s\S]+?\\\]/g);
  register('MATH', /\\\([\s\S]+?\\\)/g);
  register('MATH', /\$[^$\n]+?\$/g);
  register('CITE', /\\cite[a-zA-Z*]*\{[^}]+\}/g);
  register('REF', /\\(?:eq)?ref\{[^}]+\}|\\label\{[^}]+\}/g);
  register('CITE', /\[\d+(?:[\s,–-]+\d+)*\]/g);
  register('URL', /https?:\/\/[^\s)]+/g);

  return { masked, map };
}

export function restoreAcademicPlaceholders(translatedText, map = []) {
  let out = String(translatedText || '');
  // Restore in reverse order to avoid nested collisions
  for (let i = map.length - 1; i >= 0; i--) {
    const { token, value } = map[i];
    out = out.split(token).join(value);
  }
  return out;
}

/* ==========================================================================
   2. NATIVE .TEX SOURCE PARSER & OVERLEAF-READY .TEX RECONSTRUCTION
   ========================================================================== */
function makeId(prefix = 'tex') {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export function isLatexSourceText(raw) {
  const s = String(raw || '');
  return /\\documentclass|\\begin\{document\}|\\section\{|\\begin\{abstract\}/.test(s);
}

export function parseLatexSource(rawTex, fileName = 'paper.tex') {
  const tex = String(rawTex || '').replace(/\r\n/g, '\n');

  // Split preamble and document body
  const beginDocIdx = tex.indexOf('\\begin{document}');
  const endDocIdx = tex.lastIndexOf('\\end{document}');
  const preamble = beginDocIdx >= 0 ? tex.slice(0, beginDocIdx).trim() : '';
  let body =
    beginDocIdx >= 0
      ? tex.slice(beginDocIdx + '\\begin{document}'.length, endDocIdx >= 0 ? endDocIdx : undefined)
      : tex;

  // Strip full-line LaTeX comments
  body = body
    .split('\n')
    .filter((l) => !l.trim().startsWith('%'))
    .join('\n');

  const blocks = [];

  const titleMatch = tex.match(/\\title\{([\s\S]*?)\}/);
  const titleText = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : fileName.replace(/\.tex$/i, '');
  blocks.push({ id: makeId('t'), type: 'title', source: titleText, translated: '', edited: false });

  const authorMatch = tex.match(/\\author\{([\s\S]*?)\}/);
  if (authorMatch) {
    const cleanAuthor = authorMatch[1].replace(/\\and/g, ', ').replace(/\\[a-zA-Z]+\{([^}]*)\}/g, '$1').replace(/\s+/g, ' ').trim();
    blocks.push({ id: makeId('m'), type: 'meta', source: cleanAuthor, translated: cleanAuthor, edited: false });
  }

  // Extract abstract if present
  const absMatch = body.match(/\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/);
  if (absMatch) {
    blocks.push({ id: makeId('h'), type: 'heading', level: 2, source: 'Abstract', translated: '', edited: false });
    blocks.push({
      id: makeId('p'),
      type: 'paragraph',
      source: absMatch[1].replace(/\s+/g, ' ').trim(),
      translated: '',
      edited: false
    });
    body = body.replace(absMatch[0], '\n');
  }

  // Remove \maketitle, \title{}, \author{} from body stream
  body = body
    .replace(/\\maketitle/g, '')
    .replace(/\\title\{[\s\S]*?\}/g, '')
    .replace(/\\author\{[\s\S]*?\}/g, '')
    .replace(/\\date\{[\s\S]*?\}/g, '');

  // Tokenize sections, equations, and paragraphs in order
  const tokenRegex =
    /\\(sub)?section\*?\{([^}]+)\}|\\begin\{(equation\*?|align\*?)\}([\s\S]*?)\\end\{\3\}/g;

  let lastIdx = 0;
  let m;

  const pushProseChunks = (chunk) => {
    const paras = chunk
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter((p) => p.length > 2 && !/^\\(bibliography|bibliographystyle|usepackage|vspace|hspace|newpage|clearpage)/.test(p));
    for (const p of paras) {
      blocks.push({ id: makeId('p'), type: 'paragraph', source: p, translated: '', edited: false });
    }
  };

  while ((m = tokenRegex.exec(body)) !== null) {
    if (m.index > lastIdx) {
      pushProseChunks(body.slice(lastIdx, m.index));
    }
    if (m[2]) {
      // Section or subsection
      blocks.push({
        id: makeId('h'),
        type: 'heading',
        level: m[1] ? 3 : 2,
        source: m[2].trim(),
        translated: '',
        edited: false
      });
    } else if (m[4]) {
      // Display equation environment
      const eq = `$$${m[4].trim()}$$`;
      blocks.push({ id: makeId('math'), type: 'math', source: eq, translated: eq, edited: false });
    }
    lastIdx = tokenRegex.lastIndex;
  }

  if (lastIdx < body.length) {
    pushProseChunks(body.slice(lastIdx));
  }

  const isTwoCol = /twocolumn|IEEEtran|neurips|icml|acl|cvpr/i.test(preamble);

  return {
    title: titleText,
    sourceType: 'tex',
    sourceMeta: {
      fileName,
      pages: Math.max(1, Math.ceil(rawTex.length / 3200)),
      layout: isTwoCol ? '2-column' : 'single-column',
      citationId: 'LaTeX Source (.tex)',
      texPreamble: preamble
    },
    blocks
  };
}

/** Per target language: the packages that make the exported .tex compile (and a note on which engine to pick). */
const LATEX_LANG_HEADERS = {
  vi: '% Compile with XeLaTeX or LuaLaTeX on Overleaf for crisp Vietnamese diacritics\n\\usepackage[utf8]{inputenc}\n\\usepackage[vietnamese]{babel}',
  en: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}',
  fr: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[french]{babel}',
  de: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[ngerman]{babel}',
  es: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[spanish]{babel}',
  it: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[italian]{babel}',
  pt: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[portuguese]{babel}',
  nl: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[dutch]{babel}',
  pl: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[polish]{babel}',
  tr: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[turkish]{babel}',
  id: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[indonesian]{babel}',
  ru: '% Compile with pdfLaTeX / XeLaTeX on Overleaf\n\\usepackage[T2A]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage[russian]{babel}',
  zh: '% Compile with XeLaTeX on Overleaf (Menu > Compiler > XeLaTeX)\n\\usepackage{ctex}',
  'zh-TW': '% Compile with XeLaTeX on Overleaf (Menu > Compiler > XeLaTeX)\n\\usepackage{ctex}',
  ja: '% Compile with LuaLaTeX on Overleaf (Menu > Compiler > LuaLaTeX)\n\\usepackage{luatexja}',
  ko: '% Compile with XeLaTeX on Overleaf (Menu > Compiler > XeLaTeX)\n\\usepackage{kotex}',
  ar: '% Compile with XeLaTeX on Overleaf; change the font if it is missing on your system\n\\usepackage{fontspec}\n\\usepackage{polyglossia}\n\\setmainlanguage{arabic}\n\\newfontfamily\\arabicfont[Script=Arabic]{Amiri}',
  hi: '% Compile with XeLaTeX on Overleaf; change the font if it is missing on your system\n\\usepackage{fontspec}\n\\usepackage{polyglossia}\n\\setmainlanguage{hindi}\n\\newfontfamily\\devanagarifont[Script=Devanagari]{Noto Serif Devanagari}',
  th: '% Compile with XeLaTeX on Overleaf; change the font if it is missing on your system\n\\usepackage{fontspec}\n\\usepackage{polyglossia}\n\\setmainlanguage{thai}\n\\newfontfamily\\thaifont[Script=Thai]{Norasi}'
};

/** Escape plain text for LaTeX, leaving $...$ math alone. (Text that came from a .tex source already is LaTeX: it is left untouched.) */
function escapeLatexText(text, isTex) {
  const t = String(text ?? '');
  if (isTex) return t;
  const MAP = { '\\': '\\textbackslash{}', '&': '\\&', '%': '\\%', '#': '\\#', _: '\\_', '{': '\\{', '}': '\\}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', $: '\\$' };
  const esc = (x) => x.replace(/[\\&%#_{}~^$]/g, (c) => MAP[c]); // one pass: the replacements contain braces/backslashes themselves
  let out = '';
  let last = 0;
  // formulas (pandoc rule: no space inside the dollars, no digit right after the closing one) and the script marks
  // D_{R}, x^{T} of the PDF reader, which become math
  const re = /\$\$[\s\S]+?\$\$|\$(?=\S)[^$\n]*?\S\$(?!\d)|[_^]\{[^{}\s]{1,4}\}/g;
  let m;
  while ((m = re.exec(t))) {
    out += esc(t.slice(last, m.index)) + (m[0].startsWith('$') ? m[0] : `$${m[0]}$`);
    last = re.lastIndex;
  }
  return out + esc(t.slice(last));
}

export function exportTranslatedLatex(doc) {
  const isTwoCol = doc?.sourceMeta?.layout === '2-column';
  const lang = doc?.targetLang || 'vi';
  const originalPreamble = doc?.sourceMeta?.texPreamble;
  const isTex = doc?.sourceType === 'tex';
  const E = (x) => escapeLatexText(x, isTex);

  const langHeader = `${LATEX_LANG_HEADERS[lang] || LATEX_LANG_HEADERS.en}\n`;

  const preamble = originalPreamble
    ? `${originalPreamble}\n${langHeader}`
    : [
        `\\documentclass[${isTwoCol ? 'twocolumn,' : ''}10pt]{article}`,
        langHeader.trim(),
        '\\usepackage{amsmath, amssymb, booktabs, hyperref}',
        '\\usepackage[margin=2.1cm]{geometry}'
      ].join('\n');

  const titleBlk = (doc.blocks || []).find((b) => b.type === 'title');
  const metaBlk = (doc.blocks || []).find((b) => b.type === 'meta');

  const bodyLines = [
    `\\title{${E(titleBlk ? titleBlk.translated || titleBlk.source : doc.title || 'Translated Paper')}}`,
    metaBlk ? `\\author{${E(metaBlk.translated || metaBlk.source)}}` : '\\author{PPP Translate Academic Studio}',
    '\\date{}',
    '\\begin{document}',
    '\\maketitle',
    ''
  ];

  for (const b of doc.blocks || []) {
    if (b.type === 'title' || b.type === 'meta') continue;
    const val = b.translated || b.source;

    if (b.type === 'heading') {
      bodyLines.push(b.level === 3 ? `\\subsection{${E(val)}}` : `\\section{${E(val)}}`, '');
    } else if (b.type === 'math') {
      const inner = String(val).trim().replace(/^\$\$/, '').replace(/\$\$$/, '').trim();
      bodyLines.push('\\begin{equation}', `  ${inner}`, '\\end{equation}', '');
    } else if (b.type === 'table' && val && Array.isArray(val.headers)) {
      const cols = 'l'.repeat(val.headers.length);
      bodyLines.push(
        '\\begin{table}[h]',
        '\\centering',
        `\\begin{tabular}{${cols}}`,
        '\\toprule',
        `${val.headers.map(E).join(' & ')} \\\\`,
        '\\midrule',
        ...(val.rows || []).map((r) => `${r.map(E).join(' & ')} \\\\`),
        '\\bottomrule',
        '\\end{tabular}',
        '\\end{table}',
        ''
      );
    } else if (b.type === 'footnote') {
      bodyLines.push(`% Footnote / References\n\\noindent\\footnotesize{${E(val)}}\n\\normalsize`, '');
    } else {
      bodyLines.push(E(val), '');
    }
  }

  bodyLines.push('\\end{document}');
  return `${preamble}\n\n${bodyLines.join('\n')}\n`;
}

/* ==========================================================================
   3. AUTOMATED QUALITY AUDIT (`PPP Check` — inspired by `rosettex check`)
   ========================================================================== */
function extractNumbers(text) {
  // Strip math & citations before extracting prose numbers
  const stripped = String(text || '')
    .replace(/\$\$[\s\S]+?\$\$/g, ' ')
    .replace(/\$[^$\n]+?\$/g, ' ')
    .replace(/\[\d+(?:[\s,–-]+\d+)*\]/g, ' ');
  // a number may sit against letters ("2023b", "5th", "K34", "PM2.5"); a bare 1-12 is exempt later, so "CO2" / "H2O" never count
  return stripped.match(/(?<!\d)(?<!\d[.,])\d+(?:[.,]\d+)*%?(?!\d)/g) || [];
}

/** "1,5", "1.5", "1 500", "1,500" -> comparable digit string (translations localise decimal and thousand separators). */
/** Sub- and superscript digits (CO₂, 10⁻⁴, Hùng³) as plain digits, for comparing numbers. */
function superToAscii(text) {
  return String(text || '').replace(/[\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u2080-\u2089]/g, (c) => {
    const cp = c.codePointAt(0);
    return String(cp === 0xb9 ? 1 : cp === 0xb2 ? 2 : cp === 0xb3 ? 3 : cp === 0x2070 ? 0 : cp >= 0x2080 ? cp - 0x2080 : cp - 0x2070);
  });
}
/** digits only: "1,000" "1.000" "1 000" are the same figure for counting purposes */
const digitKey = (x) => String(x).replace(/[.,\s%]/g, '');
function countNumbers(text) {
  const m = new Map();
  for (const x of extractNumbers(text)) { const k = digitKey(x); if (!m.has(k)) m.set(k, { n: 0, first: x }); m.get(k).n++; }
  return m;
}
function countOf(hay, needle) { let c = 0, i = 0; while (needle && (i = hay.indexOf(needle, i)) >= 0) { c++; i += needle.length; } return c; }
function numKey(n) {
  const t = String(n).replace(/%$/, '').replace(/\s/g, '');
  const m = /^(\d+)(?:[.,](\d+))?$/.exec(t);
  if (!m) return t;
  // "06" and "6" are the same number (a date 02/06/2025 reads "2025年6月2日" in Chinese, "June 2, 2025" in English)
  const whole = m[1].replace(/^0+(?=\d)/, '');
  return m[2] !== undefined ? `${whole}.${m[2]}` : whole;
}
function numberAppears(n, trgKeys, trg) {
  if (trg.includes(n)) return true;
  const k = numKey(n);
  if (trgKeys.has(k)) return true;
  // "1,500" written with a thousands comma in one text and "1.500" / "1500" in the other
  const intOnly = k.replace('.', '');
  if (/^\d{4,}$/.test(intOnly) && trgKeys.has(intOnly)) return true;
  // "1,000,000" / "1.000.000" / "1 000 000": same digits, other separators
  const grouped = String(n).replace(/%$/, '').replace(/[.,\s]/g, '');
  return /^\d{4,}$/.test(grouped) && trgKeys.has(grouped);
}
const GREEK_TEX = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω' };
/** Formula reduced to its readable symbols, so "$\\hat{\\sigma}_k$" matches "σ̂ₖ" or a bare "\\hat{\\sigma}_k" in the translation. */
function mathSignature(tex) {
  return String(tex)
    .replace(/^\$+|\$+$/g, '')
    .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|mbox)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\([A-Za-z]+)/g, (m, c) => GREEK_TEX[c] || '')
    .replace(/[\s{}_^\\$]/g, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}
function plainSignature(text) {
  return String(text)
    .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|mbox)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\([A-Za-z]+)/g, (m, c) => GREEK_TEX[c] || '')
    .replace(/[\s{}_^\\$]/g, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function extractProtectedTokens(text) {
  const s = String(text || '');
  return {
    math: s.match(/\$\$[\s\S]+?\$\$|\$[^$\n]+?\$/g) || [],
    cites: s.match(/\\cite[a-zA-Z*]*\{[^}]+\}|\[\d+(?:[\s,–-]+\d+)*\]/g) || []
  };
}

/** Digits of other scripts (Arabic-Indic, Devanagari, Bengali, Thai, full-width, Chinese 〇一二三…) and full-width brackets/commas as plain ASCII, so a number or [n] citation written natively still matches the source. */
function asciiDigits(text) {
  const zero = [0x0660, 0x06f0, 0x0966, 0x09e6, 0x0e50, 0xff10];
  let t = String(text || '').replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef\u0e50-\u0e59\uff10-\uff19]/g, (c) => {
    const cp = c.codePointAt(0);
    const z = zero.find((b) => cp >= b && cp <= b + 9);
    return String(cp - z);
  });
  // a run of Chinese digit characters (二〇二五年) read digit by digit; only runs of 3+ so that 一 / 二 in prose stay words
  const CN = '〇一二三四五六七八九';
  t = t.replace(/[〇一二三四五六七八九]{3,}/g, (m) => [...m].map((c) => CN.indexOf(c)).join(''));
  return t.replace(/[［【]/g, '[').replace(/[］】]/g, ']').replace(/[，、]/g, ',');
}
/** Numbers cited by the citation markers of a text: "[11]", "[11, 12]", "[11–13]" -> 11, 12, 13. */
function citedNumbers(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\[(\d+(?:\s*[,–—-]\s*\d+)*)\]/g)) {
    const parts = m[1].split(/\s*,\s*/);
    for (const p of parts) {
      const r2 = /^(\d+)\s*[–—-]\s*(\d+)$/.exec(p);
      if (r2 && Number(r2[2]) - Number(r2[1]) < 50) for (let i = Number(r2[1]); i <= Number(r2[2]); i++) out.add(i);
      else for (const q of p.split(/\s*[–—-]\s*/)) if (/^\d+$/.test(q)) out.add(Number(q));
    }
  }
  return out;
}

/** Does a block show signs of being written in the document's source language? English keywords inside a Vietnamese paper do not, and rightly stay unchanged. */
const QA_VI_ONLY = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
const QA_SCRIPT = { ru: /[\u0400-\u04ff]/, uk: /[\u0400-\u04ff]/, bg: /[\u0400-\u04ff]/, sr: /[\u0400-\u04ff]/, zh: /[\u3400-\u9fff]/, ja: /[\u3040-\u30ff\u3400-\u9fff]/, ko: /[\uac00-\ud7af]/, ar: /[\u0600-\u06ff]/, fa: /[\u0600-\u06ff]/, ur: /[\u0600-\u06ff]/, he: /[\u0590-\u05ff]/, th: /[\u0e00-\u0e7f]/, hi: /[\u0900-\u097f]/, bn: /[\u0980-\u09ff]/, el: /[\u0370-\u03ff]/ };
function hasSourceLanguageEvidence(text, lang) {
  const t = String(text || '');
  if (lang === 'vi') return QA_VI_ONLY.test(t);
  if (lang === 'en') { const w = qaWords(t.replace(/https?:\/\/\S+/g, ' ')); return w.length < 5 || w.filter((x) => EN_STOP.has(x)).length / w.length >= 0.1; }
  return QA_SCRIPT[lang] ? QA_SCRIPT[lang].test(t) : true;
}
/** Sentences of a text for any script (Latin . ! ?, CJK 。！？, Devanagari ।, Arabic ؟), not counting decimals, abbreviations, links and citations. */
function countSentences(text) {
  const t = String(text || '')
    .replace(/https?:\/\/\S+|\b10\.\d{4,9}\/\S+/g, ' ')
    .replace(/\[\d[\d,\s\u2013\u2014-]*\]/g, ' ')
    .replace(/\d[.,]\d/g, '00')
    .replace(/\b(?:e\.g|i\.e|et al|Fig|Figs|Eq|No|Nos|vs|etc|cf|Dr|Prof|approx|ca|Ref|Refs|Tab|Vol|pp|p|St|Mr|Ms)\./gi, (m) => m.slice(0, -1));
  const m = t.match(/[.!?\u3002\uff01\uff1f\u0964\u061f\u2026]+(?=\s|$|["\u201d\u2019')\]\u3011])/g);
  return m ? m.length : 0;
}
function medianOf(a) { const b = a.slice().sort((x, y) => x - y); return b.length ? b[Math.floor((b.length - 1) / 2)] : 0; }

const QA_PROSE_TYPES = new Set(['paragraph', 'bullet', 'caption', 'heading', 'note-line', 'abstract']);
const QA_LEAK_RE = /⟦[^⟧]{0,24}⟧|\{\s*v\s*\d+\s*\}|\bCITE_\d+\b|\bMATH_\d+\b/;

/** Words (3+ letters) of a text, lower-cased: used to tell a real translation from a copy of the source. */
function qaWords(t) {
  return (String(t || '').toLowerCase().match(/\p{L}{3,}/gu) || []);
}
const EN_STOP = new Set('the of and in to is are for with that this was were be by on as from or an at which it its not have has been can may these those their than also such both between into more most other'.split(' '));
/** Cheap check that a text is already written in the target language, for the two languages the app sees most (en, vi). Unknown language -> false. */
export function looksLikeLanguage(text, lang) {
  const t = String(text || '');
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters < 20) return false;
  if (lang === 'vi') return (t.match(/[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/gi) || []).length / letters > 0.12;
  if (lang === 'en') {
    const w = qaWords(t.replace(/https?:\/\/\S+/g, ' '));
    if (w.length < 6) return false;
    return w.filter((x) => EN_STOP.has(x)).length / w.length > 0.18 && (t.match(/[^\x00-\x7F]/g) || []).length / letters < 0.05;
  }
  return false;
}
/** True when the "translation" is the source again (same text, or at least 90% of the same words). */
export function isUntranslatedCopy(src, trg) {
  const strip = (t) => String(t || '').replace(/https?:\/\/\S+|\b10\.\d{4,9}\/\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\bISBN\b[\s\d-]*|\bISSN\b[\s\d-]*/gi, ' ');
  src = strip(src);
  trg = strip(trg);
  const sw = qaWords(src);
  if (sw.length < 4) return false; // names, acronyms, short labels legitimately stay as they are
  const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (norm(src) === norm(trg)) return true;
  const a = new Set(sw);
  const b = new Set(qaWords(trg));
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / Math.max(a.size, b.size) >= 0.9;
}
/** URLs, DOIs and e-mail addresses of a text (trailing punctuation removed). */
export function extractLinks(t) {
  const out = new Set();
  for (const m of String(t || '').matchAll(/https?:\/\/[^\s<>"'\]]+|\b10\.\d{4,9}\/[^\s<>"']+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)) {
    const u = m[0].replace(/[.,;:)\]]+$/, '');
    if (u.length >= 8) out.add(u);
  }
  return [...out];
}
/** A word repeated 5+ times in a row or a 2-7 word phrase repeated 3+ times in a row. */
export function hasRepetitionLoop(t) {
  // (?<![\p{L}\p{N}]) instead of \b: \b only knows ASCII letters, so it never fires next to "à", "đ", "é" or a Cyrillic letter
  const s = String(t || '').replace(/[*_`~#>|]+/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  return /(?<![\p{L}\p{N}])([\p{L}]{2,})(?:[\s,.;:]+\1(?![\p{L}\p{N}])){4,}/iu.test(s) || /((?<![\p{L}\p{N}])[\p{L}\p{N}]+(?:\s+[\p{L}\p{N}]+){1,6})(?:[\s,.;:\u2013\u2014-]+\1){2,}/iu.test(s);
}

export function runQualityAudit(doc, glossary = []) {
  const blocks = doc?.blocks || [];
  const issues = [];
  let totalChecks = 0;
  let passedChecks = 0;
  // a Chinese / Japanese / Korean character carries about as much as three Latin letters: compare weighted lengths, not raw ones
  const weigh = (t) => {
    const cjk = (t.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length;
    return t.length - cjk + cjk * 2.8;
  };
  // how long this document's translations usually are compared with their sources (the same for every paragraph of one language pair)
  const ratios = [];
  for (const b of blocks) if (b && b.type === 'paragraph' && typeof b.source === 'string' && typeof b.translated === 'string' && b.source.length >= 90 && b.translated.trim()) ratios.push(weigh(b.translated) / weigh(b.source));
  let typical = Number(doc?.typicalLengthRatio) > 0 ? Number(doc.typicalLengthRatio) : 0; // a caller that audits one block at a time can pass the document's usual ratio
  if (!typical && ratios.length >= 8) {
    const sorted = ratios.slice().sort((x, y) => x - y);
    const q1 = sorted[Math.floor((sorted.length - 1) * 0.25)], q3 = sorted[Math.floor((sorted.length - 1) * 0.75)];
    if (q3 / Math.max(q1, 0.01) <= 1.6) typical = medianOf(ratios); // a document whose ratios are all over the place has no reliable norm
  }

  blocks.forEach((block, index) => {
    if (
      block.type === 'meta' ||
      block.type === 'table' ||
      block.type === 'figure' ||
      block.type === 'masthead' ||
      block.type === 'authors'
    ) {
      return;
    }
    const src = String(block.source || '');
    const trg = String(block.translated || '');
    const trgAscii = asciiDigits(trg);
    if (!src.trim()) return;

    // 1. LaTeX Math & Citation Integrity
    const srcProt = extractProtectedTokens(src);
    const trgProt = extractProtectedTokens(trg);

    if (srcProt.math.length > 0) {
      totalChecks++;
      const trgSig = plainSignature(trg);
      const missingMath = srcProt.math.filter((m) => {
        if (trg.includes(m)) return false;
        // a "formula" that is really words in math mode ("$mean\ phase$") is translated with the text around it
        if (/[A-Za-z]{4,}/.test(m.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|mbox)\s*\{[^{}]*\}/g, '').replace(/\\[A-Za-z]+/g, ''))) return false;
        const sig = mathSignature(m);
        return !(sig && trgSig.includes(sig));
      });
      if (missingMath.length > 0) {
        issues.push({
          blockId: block.id,
          blockIndex: index + 1,
          severity: 'error',
          category: 'LaTeX Math',
          message: `Thiếu hoặc bị biến đổi công thức: ${missingMath[0]}`
        });
      } else {
        passedChecks++;
      }
    }

    if (srcProt.cites.length > 0) {
      totalChecks++;
      // [11] also counts as present when written [11, 12], [11–13], 【11】 or with native digits
      const trgCited = citedNumbers(trgAscii);
      const missingCites = srcProt.cites.filter((c) => {
        if (trg.includes(c)) return false;
        if (!c.startsWith('[')) return true;
        const need = citedNumbers(c);
        return ![...need].every((n) => trgCited.has(n));
      });
      if (missingCites.length > 0) {
        issues.push({
          blockId: block.id,
          blockIndex: index + 1,
          severity: 'error',
          category: 'Trích dẫn',
          message: `Thiếu ký hiệu trích dẫn ${missingCites.join(', ')} trong bản dịch.`
        });
      } else {
        passedChecks++;
      }
    }

    // 2. Numeric Parity Check
    const srcPlain = superToAscii(src);
    const srcNums = extractNumbers(srcPlain);
    if (srcNums.length > 0 && block.type === 'paragraph') {
      totalChecks++;
      const trgPlain = superToAscii(trgAscii);
      const trgKeys = new Set((trgPlain.match(/\d+(?:[.,]\d+)*/g) || []).flatMap((x) => [numKey(x), x.replace(/[.,]/g, '')]));
      // a bare whole number 1-12 is often spelled out in the translation ("2 loài" -> "two species", "tháng 12" -> "December"): not a lost figure
      const missingNums = srcNums.filter((n) => !numberAppears(n, trgKeys, trgPlain) && !(/^\d{1,2}$/.test(n) && Number(n) >= 1 && Number(n) <= 12));
      // a year or figure the source writes twice but the translation only once ("(Lin, 2023)" dropped while "2023" is quoted elsewhere in the paragraph)
      const srcCounts = countNumbers(srcPlain), trgCounts = countNumbers(trgPlain);
      for (const [k, v] of srcCounts) if (k.length >= 3 && v.n > (trgCounts.get(k)?.n || 0) && !missingNums.includes(v.first)) missingNums.push(v.first);
      // identifiers made of letters and digits ("11B2", "CD34", "PM2.5") stay as written, or at least keep their number ("K34" -> "Cohort 34")
      // (outside addresses and links, which are checked on their own: "17b2x@uni.edu" does not keep the code "17B2")
      const noLinks = (t) => t.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.\w+/g, ' ');
      const trgWords = noLinks(trgPlain);
      for (const id of new Set(noLinks(srcPlain).match(/(?<![\p{L}\p{N}])(?:\p{L}{1,6}\d+[\p{L}\d]*|\d+\p{L}{1,3}\d+[\p{L}\d]*)(?![\p{L}\p{N}])/gu) || [])) {
        if (id.length < 3 || trgWords.includes(id)) continue;
        if (/^\d/.test(id)) { // "11B2": a class / code name, never translated
          if (!trgWords.toLowerCase().includes(id.toLowerCase()) && !missingNums.includes(id)) missingNums.push(id);
          continue;
        }
        const digits = id.match(/\d{2,}/g) || [];
        if (!digits.length || digits.every((d) => trgKeys.has(numKey(d)) || trgKeys.has(d))) continue;
        if (!missingNums.includes(id)) missingNums.push(id);
      }
      if (missingNums.length > 0) {
        issues.push({
          blockId: block.id,
          blockIndex: index + 1,
          severity: 'warn',
          category: 'Số liệu',
          message: `Số liệu ở bản gốc chưa xuất hiện khớp trong bản dịch: ${missingNums.slice(0, 3).join(', ')}`
        });
      } else {
        passedChecks++;
      }
    }

    // 2b. Structural checks that hold for every paper, whatever its language or layout
    if (QA_PROSE_TYPES.has(block.type)) {
      const sameLang = doc?.sourceLang && doc?.targetLang && doc.sourceLang === doc.targetLang;
      const add = (severity, category, message) => issues.push({ blockId: block.id, blockIndex: index + 1, severity, category, message });

      // empty / untranslated block
      const srcIsTarget = looksLikeLanguage(src, doc?.targetLang);
      if (!sameLang && !srcIsTarget && /\p{L}{3,}/u.test(src)) {
        totalChecks++;
        if (!trg.trim()) {
          add('error', 'Chưa dịch', 'Đoạn này chưa có bản dịch.');
        } else if (hasSourceLanguageEvidence(src, doc?.sourceLang) && isUntranslatedCopy(src, trg)) {
          add('warn', 'Chưa dịch', 'Bản dịch giống hệt bản gốc — có thể đoạn này chưa được dịch.');
        } else passedChecks++;
      }

      if (trg.trim()) {
        // placeholders that leaked out of the masking step
        totalChecks++;
        if (QA_LEAK_RE.test(trg) && !QA_LEAK_RE.test(src)) {
          add('error', 'Ký hiệu giữ chỗ', 'Bản dịch còn sót ký hiệu giữ chỗ (⟦…⟧ hoặc {v…}) — công thức/trích dẫn chưa được khôi phục.');
        } else passedChecks++;

        // links, DOIs and e-mail addresses must survive verbatim
        const srcLinks = extractLinks(src);
        if (srcLinks.length) {
          totalChecks++;
          const flat = trg.replace(/\s+/g, '');
          const srcFlat = src.replace(/\s+/g, '');
          const lost = srcLinks.filter((u) => { const k = u.replace(/\s+/g, ''); return !flat.includes(k) || countOf(srcFlat, k) > countOf(flat, k); });
          if (lost.length) add('error', 'Liên kết', `Thiếu hoặc bị đổi liên kết/DOI/email: ${lost[0].slice(0, 70)}`);
          else passedChecks++;
        }

        // section numbers of headings ("2.1.", "3)") must be kept
        if (block.type === 'heading') {
          const m = /^\s*(\d+(?:\.\d+)*)[.)]?\s+\S/.exec(src);
          if (m) {
            totalChecks++;
            const t = asciiDigits(trg);
            if (!new RegExp('^\\W*' + m[1].replace(/\./g, '\\.') + '(?!\\d)').test(t)) {
              add('warn', 'Đánh số mục', `Tiêu đề mất số mục "${m[1]}" ở đầu bản dịch.`);
            } else passedChecks++;
          }
        }

        // brackets / quotes opened but never closed (a dropped half of a pair)
        if (src.length >= 30) {
          totalChecks++;
          const unbalanced = (t) => {
            const x = t.replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/[［【]/g, '[').replace(/[］】]/g, ']');
            return (x.match(/\(/g) || []).length !== (x.match(/\)/g) || []).length || (x.match(/\[/g) || []).length !== (x.match(/\]/g) || []).length;
          };
          if (unbalanced(trg) && !unbalanced(src)) add('warn', 'Dấu ngoặc', 'Dấu ngoặc trong bản dịch không đóng/mở cân đối như bản gốc.');
          else passedChecks++;
        }

        // the model got stuck in a loop ("the the the the", a phrase repeated three times)
        totalChecks++;
        if (hasRepetitionLoop(trg) && !hasRepetitionLoop(src)) add('warn', 'Lặp từ', 'Bản dịch có cụm từ bị lặp lại nhiều lần liên tiếp — có thể mô hình bị lặp.');
        else passedChecks++;
      }
    }

    // 3. Glossary Compliance Check
    if (Array.isArray(glossary) && glossary.length > 0 && block.type === 'paragraph') {
      for (const g of glossary) {
        if (!g.source) continue;
        const esc = g.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'iu');
        if (re.test(src)) {
          totalChecks++;
          const expected = g.mode === 'keep' ? g.source : (g.target || g.source);
          if (!trg.toLowerCase().includes(expected.toLowerCase())) {
            issues.push({
              blockId: block.id,
              blockIndex: index + 1,
              severity: 'warn',
              category: 'Glossary',
              message: `Thuật ngữ "${g.source}" cần được hiển thị là "${expected}".`
            });
          } else {
            passedChecks++;
          }
        }
      }
    }

    // 4. Layout Overflow / Length Ratio Check (critical for 2-column paper preservation)
    if (block.type === 'paragraph' && src.length >= 90) {
      totalChecks++;
      const ratio = weigh(trg) / weigh(src);
      const tooLong = Math.max(1.65, typical * 1.5);
      const tooShort = Math.max(0.45, typical * 0.62);
      // sentences of the source that have no counterpart (Thai has no sentence marks: skip it)
      const noMarks = doc?.targetLang === 'th' || doc?.sourceLang === 'th';
      const ns = noMarks ? 0 : countSentences(src), nt = noMarks ? 0 : countSentences(trg);
      const lostSentences = ns - nt;
      const sentenceGap = typical > 0 && ns >= 3 && nt >= 1 && lostSentences >= 1 && ratio < typical * (lostSentences >= 2 ? 0.97 : 0.92);
      if (ratio > tooLong) {
        issues.push({
          blockId: block.id,
          blockIndex: index + 1,
          severity: 'warn',
          category: 'Tràn bố cục',
          message: `Bản dịch dài gấp ${ratio.toFixed(2)}× bản gốc — có nguy cơ tràn cột PDF 2 cột. Nên rút gọn hoặc chọn văn phong "Tóm tắt súc tích".`
        });
      } else if (ratio < tooShort || sentenceGap) {
        issues.push({
          blockId: block.id,
          blockIndex: index + 1,
          severity: 'warn',
          category: 'Thiếu ý',
          message: ratio < tooShort ? `Bản dịch chỉ dài ${(ratio * 100).toFixed(0)}% bản gốc — kiểm tra xem có bị sót câu không.` : `Bản dịch có ${nt} câu so với ${ns} câu ở bản gốc và ngắn hơn mức thường thấy của tài liệu này — kiểm tra xem có bị sót câu không.`
        });
      } else {
        passedChecks++;
      }
    }
  });

  // rounded down: 100 is shown only when every check passed
  const score = totalChecks === 0 ? 100 : Math.floor((passedChecks / totalChecks) * 100);
  return { score, totalChecks, passedChecks, issues };
}
