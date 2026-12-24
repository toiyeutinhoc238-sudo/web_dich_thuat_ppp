/**
 * Unicode characters -> LaTeX, shared by the Word equation readers (omml-latex.mjs, mathtype.mjs).
 * The output must render in KaTeX (screen, Word export) and compile in the LaTeX export.
 */

const PAIRS = [
  ['αβγδζηθικλμνξπρστυχψω', 'alpha beta gamma delta zeta eta theta iota kappa lambda mu nu xi pi rho sigma tau upsilon chi psi omega'],
  ['ϵεϑϕφϖϱς', 'epsilon varepsilon vartheta phi varphi varpi varrho varsigma'],
  ['ΓΔΘΛΞΠΣΥΦΨΩ', 'Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega'],
  ['±∓×÷⋅·∘∙•⊗⊕⊙⊖∗⋆†‡', 'pm mp times div cdot cdot circ bullet bullet otimes oplus odot ominus ast star dagger ddagger'],
  ['≤≥≠≈≡∼≃≅∝≪≫⊂⊃⊆⊇∈∉∋⊥⟂∥∣≺≻⪯⪰⊢⊨≐≜≲≳', 'le ge ne approx equiv sim simeq cong propto ll gg subset supset subseteq supseteq in notin ni perp perp parallel mid prec succ preceq succeq vdash models doteq triangleq lesssim gtrsim'],
  ['→←↔⇒⇐⇔↦↑↓↕⇑⇓⟶⟵⟷⟹⟸⟺↪↗↘↙↖⇌', 'to leftarrow leftrightarrow Rightarrow Leftarrow Leftrightarrow mapsto uparrow downarrow updownarrow Uparrow Downarrow longrightarrow longleftarrow longleftrightarrow Longrightarrow Longleftarrow Longleftrightarrow hookrightarrow nearrow searrow swarrow nwarrow rightleftharpoons'],
  ['∀∃∄∅∩∪∧∨¬∖⊎⊔⋀⋁⋂⋃', 'forall exists nexists emptyset cap cup wedge vee neg setminus uplus sqcup bigwedge bigvee bigcap bigcup'],
  ['∂∇∞∫∬∭∮∯∑∏∐√', 'partial nabla infty int iint iiint oint oiint sum prod coprod surd'],
  ['…⋯⋮⋱ℓℏℵℜℑ℘∠∡△□◇⋄∴∵⊤♯♭', 'dots cdots vdots ddots ell hbar aleph Re Im wp angle measuredangle triangle square Diamond diamond therefore because top sharp flat'],
  ['⟨⟩⌊⌋⌈⌉〈〉', 'langle rangle lfloor rfloor lceil rceil langle rangle']
];
const CMD = new Map();
for (const [chars, names] of PAIRS) {
  const list = names.split(' ');
  Array.from(chars).forEach((c, i) => CMD.set(c, `\\${list[i]}`));
}
Object.entries({
  '−': '-', '‐': '-', '‑': '-', '–': '-', '⁻': '{}^{-}', '′': "'", '″': "''", '‴': "'''", '°': '{}^{\\circ}', '‖': '\\|', '∕': '/', '⁄': '/', '∶': ':', '≔': ':=', '≕': '=:',
  '⟦': '[\\![', '⟧': ']\\!]', '×': '\\times', '\u00a0': '\\ ', '\u2002': '\\quad ', '\u2003': '\\quad ', '\u2004': '\\; ', '\u2005': '\\; ', '\u2006': '\\, ', '\u2009': '\\, ', '\u205f': '\\: ',
  '\u200a': '', '\u200b': '', '\u200c': '', '\u200d': '', '\u2060': '', '\u2061': '', '\u2062': '', '\u2063': '', '\u2064': '', '\ufeff': '',
  '#': '\\#', '$': '\\text{\\textdollar}', '%': '\\%', '&': '\\&', '_': '\\_', '{': '\\{', '}': '\\}', '~': '\\sim ', '^': '\\hat{}', '\\': '\\backslash ',
  'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}', 'ℙ': '\\mathbb{P}', 'ℍ': '\\mathbb{H}',
  'ℬ': '\\mathcal{B}', 'ℰ': '\\mathcal{E}', 'ℱ': '\\mathcal{F}', 'ℋ': '\\mathcal{H}', 'ℐ': '\\mathcal{I}', 'ℒ': '\\mathcal{L}', 'ℳ': '\\mathcal{M}', 'ℛ': '\\mathcal{R}',
  'ℭ': '\\mathfrak{C}', 'ℌ': '\\mathfrak{H}', 'ℨ': '\\mathfrak{Z}', 'ℎ': 'h', 'ℯ': 'e', 'ℊ': 'g', 'ℴ': 'o'
}).forEach(([k, v]) => CMD.set(k, v));

// combining marks written after their letter ("x̂" typed as x + U+0302)
const COMBINING = { '\u0300': '\\grave', '\u0301': '\\acute', '\u0302': '\\hat', '\u0303': '\\tilde', '\u0304': '\\bar', '\u0305': '\\overline', '\u0306': '\\breve', '\u0307': '\\dot', '\u0308': '\\ddot', '\u030a': '\\mathring', '\u030c': '\\check', '\u0332': '\\underline', '\u20d7': '\\vec', '\u20d6': '\\overleftarrow', '\u20e1': '\\overleftrightarrow', '\u20db': '\\overset{\\cdot\\cdot\\cdot}' };

// Mathematical Alphanumeric Symbols: which alphabet each block of U+1D400–U+1D7FF is
const BLOCKS = [[0x1d400, 'mathbf'], [0x1d434, ''], [0x1d468, 'boldsymbol'], [0x1d49c, 'mathcal'], [0x1d4d0, 'mathcal'], [0x1d504, 'mathfrak'], [0x1d538, 'mathbb'], [0x1d56c, 'mathfrak'], [0x1d5a0, 'mathsf'], [0x1d5d4, 'mathbf'], [0x1d608, 'mathsf'], [0x1d63c, 'boldsymbol'], [0x1d670, 'mathtt'], [0x1d6a4, ''], [0x1d6a8, 'boldsymbol'], [0x1d6e2, ''], [0x1d71c, 'boldsymbol'], [0x1d756, 'boldsymbol'], [0x1d790, 'boldsymbol'], [0x1d7ce, 'mathbf'], [0x1d7d8, 'mathbb'], [0x1d7e2, 'mathsf'], [0x1d7ec, 'mathbf'], [0x1d7f6, 'mathtt']];

const styled = (cmd, tex) => (cmd ? `\\${cmd}{${tex}}` : tex);

/** One character (no combining marks) as LaTeX; `variant` 'bold' for MathType's vector style. */
export function charToLatex(ch, variant = null) {
  const cp = ch.codePointAt(0);
  let tex;
  if (cp >= 0x1d400 && cp <= 0x1d7ff) {
    let style = '';
    for (const [start, cmd] of BLOCKS) if (cp >= start) style = cmd;
    const base = ch.normalize('NFKC');
    const mapped = CMD.get(base) ?? base;
    tex = styled(style === 'mathbf' && mapped.startsWith('\\') ? 'boldsymbol' : style, mapped);
  } else {
    tex = CMD.get(ch) ?? ch;
  }
  if (variant === 'bold' && /\p{L}/u.test(ch)) tex = styled(tex.startsWith('\\') ? 'boldsymbol' : 'mathbf', tex);
  return tex;
}

/** A string of math characters as LaTeX, combining marks wrapped around the letter before them. */
export function mathText(str) {
  let out = '';
  let last = '';
  for (const ch of String(str || '')) {
    if (COMBINING[ch]) {
      if (!last) {
        out = joinTex(out, wrapAccent(COMBINING[ch], '{}')); // a mark with nothing before it
        continue;
      }
      out = out.slice(0, out.length - last.length);
      last = wrapAccent(COMBINING[ch], last);
      out = joinTex(out, last);
      continue;
    }
    last = charToLatex(ch);
    if (last) out = joinTex(out, last);
  }
  return out;
}

/** a + b, with a space where b would otherwise become part of a's command name ("\alpha x", not "\alphax"). */
export function joinTex(a, b) {
  if (!a) return b;
  if (!b) return a;
  return /\\[A-Za-z]+$/.test(a) && /^[A-Za-z]/.test(b) ? `${a} ${b}` : a + b;
}

export const wrapAccent = (cmd, tex) => `${cmd}{${tex}}`;

const FUNCTIONS = new Set('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp lim limsup liminf max min sup inf det dim gcd ker arg deg hom Pr'.split(' '));
export function functionName(word) {
  const w = String(word || '').trim();
  if (w === 'mod') return '\\bmod ';
  return FUNCTIONS.has(w) ? `\\${w}` : null;
}

/** Upright words inside a formula. */
export function textToLatex(text) {
  const body = String(text || '')
    .replace(/[\u00a0\u2000-\u200a]/g, ' ')
    .replace(/[\u200b-\u200d\u2060-\u2064\ufeff]/g, '')
    .replace(/\\/g, '\u0001')
    .replace(/[#%&_{}]/g, '\\$&')
    // never a "$" inside a formula, even escaped: the translators find formulas by their dollar signs
    .replace(/\$/g, '\\textdollar{}')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\u0001/g, '\\textbackslash{}');
  return body ? `\\text{${body}}` : '';
}

// Adobe Symbol encoding (w:sym with the "Symbol" font, and Equation Editor's symbol characters): 0x20–0x7E, 0xA0–0xFE
const SYMBOL_LOW = ' !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼';
const SYMBOL_HIGH = '€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ 〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭';
const WINGDINGS = { 0xdf: '←', 0xe0: '→', 0xe1: '↑', 0xe2: '↓', 0xe8: '➔', 0xf0: '⇨', 0xfc: '✓', 0xfb: '✗', 0xa7: '▪', 0xa8: '◻', 0x6c: '●', 0x6e: '■', 0x76: '❖', 0xd8: '➢' };

/** The character a <w:sym w:font="…" w:char="F0B1"/> shows, or '' when the font's encoding is unknown. */
export function symbolChar(font, hex) {
  const code = parseInt(hex || '', 16);
  if (!Number.isFinite(code)) return '';
  const low = code & 0xff;
  const name = String(font || '').toLowerCase();
  if (name === 'symbol') {
    const ch = low >= 0x20 && low <= 0x7e ? SYMBOL_LOW[low - 0x20] : low >= 0xa0 ? [...SYMBOL_HIGH][low - 0xa0] : '';
    return ch && ch !== ' ' ? ch : low === 0x20 ? ' ' : '';
  }
  if (name.startsWith('wingdings')) return WINGDINGS[low] || '';
  return code >= 0xf000 && code <= 0xf0ff ? '' : String.fromCodePoint(code);
}
