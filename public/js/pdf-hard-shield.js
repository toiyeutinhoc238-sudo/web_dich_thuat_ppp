/**
 * Hard-PDF Shield Module (PPP Translate)
 * Defends the PDF extraction & translation pipeline against 4 notorious academic PDF edge cases:
 *  1. Legacy Vietnamese font encodings (TCVN3 / .VnTime / .VnArial & VNI-Times / VNI-*) -> canonical NFC Unicode.
 *  2. Garbled CMap / Type3 mojibake & 100% scanned image pages -> automatic detection & full-page OCR fallback.
 *  3. Multi-page tables continuing across consecutive pages without repeated column headers -> header inheritance.
 *  4. Fragmented multi-line math clusters (matrices, stacked fractions, integrals) -> protected unified math blocks.
 */

// ============================================================================
// 1. TCVN3 (ABC / .Vn*) -> UNICODE CONVERTER
// ============================================================================
const TCVN3_FONT_RE = /(?:^|[\s,+_-])\.?vn(?:time|arial|helve|courier|univ|arabia|bodoni|book|century|present|avant|lincoln|vogue|southern|stamp|mystic|bahamas|brush|commercial|coop|exotic|free|gothic|koala|lucida|park|revue|shelley|technical|wedding)/i;
const VNI_FONT_RE = /(?:^|[\s,+_-])vni[-_\s]?(?:times|helve|aptima|avo|book|centur|courier|frank|garamond|korin|lither|maria|melli|netbut|palat|park|present|Revue|script|shadow|souvir|swiss|teku|thufap|top|truck|univer|vari|win)/i;

// Standard TCVN3 (ABC) single-byte codepoint -> Unicode mapping
const TCVN3_MAP = {
  '\u00b5': 'à', '\u00b8': 'á', '\u00b6': 'ả', '\u00b7': 'ã', '\u00b9': 'ạ',
  '\u00a8': 'ă', '\u00bb': 'ằ', '\u00be': 'ắ', '\u00bc': 'ẳ', '\u00bd': 'ẵ', '\u00c6': 'ặ',
  '\u00a9': 'â', '\u00c7': 'ầ', '\u00ca': 'ấ', '\u00c8': 'ẩ', '\u00c9': 'ẫ', '\u00cb': 'ậ',
  '\u00ae': 'đ',
  '\u00cc': 'è', '\u00d0': 'é', '\u00ce': 'ẻ', '\u00cf': 'ẽ', '\u00d1': 'ẹ',
  '\u00aa': 'ê', '\u00d2': 'ề', '\u00d5': 'ế', '\u00d3': 'ể', '\u00d4': 'ễ', '\u00d6': 'ệ',
  '\u00d7': 'ì', '\u00dd': 'í', '\u00d8': 'ỉ', '\u00dc': 'ĩ', '\u00de': 'ị',
  '\u00df': 'ò', '\u00e3': 'ó', '\u00e1': 'ỏ', '\u00e2': 'õ', '\u00e4': 'ọ',
  '\u00ab': 'ô', '\u00e5': 'ồ', '\u00e8': 'ố', '\u00e6': 'ổ', '\u00e7': 'ỗ', '\u00e9': 'ộ',
  '\u00ac': 'ơ', '\u00ea': 'ờ', '\u00ed': 'ớ', '\u00eb': 'ở', '\u00ec': 'ỡ', '\u00ee': 'ợ',
  '\u00ef': 'ù', '\u00f3': 'ú', '\u00f1': 'ủ', '\u00f2': 'ũ', '\u00f4': 'ụ',
  '\u00ad': 'ư', '\u00f5': 'ừ', '\u00f8': 'ứ', '\u00f6': 'ử', '\u00f7': 'ữ', '\u00f9': 'ự',
  '\u00fa': 'ỳ', '\u00fd': 'ý', '\u00fb': 'ỷ', '\u00fc': 'ỹ', '\u00fe': 'ỵ',
  // Uppercase TCVN3 base vowels & Đ
  '\u00a1': 'Ă', '\u00a2': 'Â', '\u00a3': 'Ê', '\u00a4': 'Ô', '\u00a5': 'Ơ', '\u00a6': 'Ư', '\u00a7': 'Đ'
};

// Heuristic signature: TCVN3 text contains frequent Latin-1 punctuation/symbols inside ASCII words (e.g. "cña", "ng­êi", "nghiªn cøu")
// Letters that ARE valid Unicode Vietnamese (à á â ã è é ê ì í ò ó ô õ ù ú ý and capitals) are left out: "Nghiên cứu" must never look like TCVN3.
const TCVN3_ONLY = '[\\u00a1-\\u00be\\u00c6\\u00c7\\u00cb\\u00ce-\\u00d1\\u00d6-\\u00d8\\u00db\\u00dc\\u00de\\u00df\\u00e4-\\u00e7\\u00eb\\u00ee\\u00ef\\u00f0\\u00f1\\u00f6-\\u00f8\\u00fb\\u00fc\\u00fe]';
const TCVN3_SIG_RE = new RegExp(`[A-Za-z]${TCVN3_ONLY}|${TCVN3_ONLY}[A-Za-z]`, 'g');
// The symbol half of the TCVN3 range (¡-¾: ¨ © ª « ¬ ® µ ¶ · ¸ ¹ ...) holds the letters ă â ê ô ơ ư đ à á ả ã ạ, which are in almost every Vietnamese sentence. German / Turkish / Finnish / Swedish text only has
// ä ö ü ç ß, in the other half: those letters alone must never make a page look like TCVN3.
const TCVN3_SYMBOL_SIG_RE = /[A-Za-z][\u00a1-\u00be]|[\u00a1-\u00be][A-Za-z]/g;
// letters above U+00FF (Turkish ı ğ ş, Polish ł, Czech č, Greek, Cyrillic ...) cannot be single-byte legacy Vietnamese
const BEYOND_LATIN1_LETTER_RE = /[\u0100-\u024f\u0370-\u052f\u1e00-\u1eff]/;

export function tcvn3ToUnicode(str, isAllCapsFont = false) {
  if (!str) return '';
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const mapped = TCVN3_MAP[ch];
    if (mapped) {
      out += isAllCapsFont ? mapped.toUpperCase() : mapped;
    } else {
      out += isAllCapsFont ? ch.toUpperCase() : ch;
    }
  }
  return out.normalize('NFC');
}

// ============================================================================
// 2. VNI (VNI-Times / VNI-*) -> UNICODE CONVERTER
// ============================================================================
// Order matters: 2-char combined VNI sequences MUST be replaced before 1-char sequences!
const VNI_PAIRS = [
  // a + circumflex/breve + tone
  ['aá', 'ấ'], ['aà', 'ầ'], ['aå', 'ẩ'], ['aã', 'ẫ'], ['aä', 'ậ'], ['aâ', 'â'],
  ['AÁ', 'Ấ'], ['AÀ', 'Ầ'], ['AÅ', 'Ẩ'], ['AÃ', 'Ẫ'], ['AÄ', 'Ậ'], ['AÂ', 'Â'],
  ['aé', 'ắ'], ['aè', 'ằ'], ['aú', 'ẳ'], ['aü', 'ẵ'], ['aë', 'ặ'], ['aê', 'ă'],
  ['AÉ', 'Ắ'], ['AÈ', 'Ằ'], ['AÚ', 'Ẳ'], ['AÜ', 'Ẵ'], ['AË', 'Ặ'], ['AÊ', 'Ă'],
  // plain a + tone
  ['aù', 'á'], ['aø', 'à'], ['aû', 'ả'], ['aõ', 'ã'], ['aï', 'ạ'],
  ['AÙ', 'Á'], ['AØ', 'À'], ['AÛ', 'Ả'], ['AÕ', 'Ã'], ['AÏ', 'Ạ'],
  // e + circumflex + tone
  ['eá', 'ế'], ['eà', 'ề'], ['eå', 'ể'], ['eã', 'ễ'], ['eä', 'ệ'], ['eâ', 'ê'],
  ['EÁ', 'Ế'], ['EÀ', 'Ề'], ['EÅ', 'Ể'], ['EÃ', 'Ễ'], ['EÄ', 'Ệ'], ['EÂ', 'Ê'],
  // plain e + tone
  ['eù', 'é'], ['eø', 'è'], ['eû', 'ẻ'], ['eõ', 'ẽ'], ['eï', 'ẹ'],
  ['EÙ', 'É'], ['EØ', 'È'], ['EÛ', 'Ẻ'], ['EÕ', 'Ẽ'], ['EÏ', 'Ẹ'],
  // o + circumflex + tone
  ['oá', 'ố'], ['oà', 'ồ'], ['oå', 'ổ'], ['oã', 'ỗ'], ['oä', 'ộ'], ['oâ', 'ô'],
  ['OÁ', 'Ố'], ['OÀ', 'Ồ'], ['OÅ', 'Ổ'], ['OÃ', 'Ỗ'], ['OÄ', 'Ộ'], ['OÂ', 'Ô'],
  // o + horn (ô in VNI = ơ) + tone
  ['ôù', 'ớ'], ['ôø', 'ờ'], ['ôû', 'ở'], ['ôõ', 'ỡ'], ['ôï', 'ợ'],
  ['ÔÙ', 'Ớ'], ['ÔØ', 'Ờ'], ['ÔÛ', 'Ở'], ['ÔÕ', 'Ỡ'], ['ÔÏ', 'Ợ'],
  // plain o + tone
  ['où', 'ó'], ['oø', 'ò'], ['oû', 'ỏ'], ['oõ', 'õ'], ['oï', 'ọ'],
  ['OÙ', 'Ó'], ['OØ', 'Ò'], ['OÛ', 'Ỏ'], ['OÕ', 'Õ'], ['OÏ', 'Ọ'],
  // u + horn (ö in VNI = ư) + tone
  ['öù', 'ứ'], ['öø', 'ừ'], ['öû', 'ử'], ['öõ', 'ữ'], ['öï', 'ự'],
  ['ÖÙ', 'Ứ'], ['ÖØ', 'Ừ'], ['ÖÛ', 'Ử'], ['ÖÕ', 'Ữ'], ['ÖÏ', 'Ự'],
  // plain u + tone
  ['uù', 'ú'], ['uø', 'ù'], ['uû', 'ủ'], ['uõ', 'ũ'], ['uï', 'ụ'],
  ['UÙ', 'Ú'], ['UØ', 'Ù'], ['UÛ', 'Ủ'], ['UÕ', 'Ũ'], ['UÏ', 'Ụ'],
  // y + tone
  ['yù', 'ý'], ['yø', 'ỳ'], ['yû', 'ỷ'], ['yõ', 'ỹ'], ['î', 'ỵ'],
  ['YÙ', 'Ý'], ['YØ', 'Ỳ'], ['YÛ', 'Ỷ'], ['YÕ', 'Ỹ'], ['Î', 'Ỵ'],
  // single-char VNI vowels & đ/Đ
  ['í', 'í'], ['ì', 'ì'], ['æ', 'ỉ'], ['ó', 'ĩ'], ['ò', 'ị'],
  ['Í', 'Í'], ['Ì', 'Ì'], ['Æ', 'Ỉ'], ['Ó', 'Ĩ'], ['Ò', 'Ị'],
  ['ô', 'ơ'], ['Ô', 'Ơ'], ['ö', 'ư'], ['Ö', 'Ư'], ['ñ', 'đ'], ['Ñ', 'Đ']
];

const VNI_MAP = new Map(VNI_PAIRS);
// Single-pass regex: 2-char sequences first, then 1-char sequences so converted Unicode chars are NEVER re-converted!
const VNI_SINGLE_PASS_RE = new RegExp(
  VNI_PAIRS.map(([k]) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
  'g'
);

// (only letters that are not valid Unicode Vietnamese: "toán", "hoà", "huê" are ordinary text)
const VNI_SIG_RE = /(?:[aAeEoOuUyY][øûïåäüë]|[ôÔöÖ][øûïå]|ñ[aAeEoOuUiIyY])/g;
// Only codepoints > U+00FF (Vietnamese Extended: ă, đ, ơ, ư, and all tone-marked 1EA0-1EF9) — impossible in Latin-1 TCVN3/VNI!
const MODERN_VI_UNICODE_RE = /[\u0102\u0103\u0110\u0111\u01a0\u01a1\u01af\u01b0\u1ea0-\u1ef9]/;

export function vniToUnicode(str) {
  if (!str) return '';
  return String(str).replace(VNI_SINGLE_PASS_RE, (m) => VNI_MAP.get(m) ?? m).normalize('NFC');
}

export function detectLegacyFontEncoding(fontFamily = '', sampleText = '') {
  const ff = String(fontFamily || '');
  if (TCVN3_FONT_RE.test(ff)) {
    const isAllCaps = /H\b|H[-_]/i.test(ff);
    return { encoding: 'tcvn3', isAllCaps };
  }
  if (VNI_FONT_RE.test(ff)) {
    return { encoding: 'vni', isAllCaps: false };
  }
  // Heuristic fallback when PDF strips/obfuscates the font name (e.g. "ABCDEF+F1")
  const txt = String(sampleText || '');
  if (txt.length >= 20) {
    if (!MODERN_VI_UNICODE_RE.test(txt) && !BEYOND_LATIN1_LETTER_RE.test(txt)) {
      const wordCount = Math.max(1, txt.split(/\s+/).length);
      const vniHits = (txt.match(VNI_SIG_RE) || []).length;
      if (vniHits >= 4 && vniHits / wordCount >= 0.14) {
        return { encoding: 'vni', isAllCaps: false };
      }
      const tcvnHits = (txt.match(TCVN3_SIG_RE) || []).length;
      const symbolHits = (txt.match(TCVN3_SYMBOL_SIG_RE) || []).length;
      if (tcvnHits >= 5 && tcvnHits / wordCount >= 0.16 && symbolHits >= 3 && symbolHits / wordCount >= 0.05) {
        return { encoding: 'tcvn3', isAllCaps: false };
      }
    }
  }
  return null;
}

/**
 * Inspects PDF.js textContent items on a page and converts any TCVN3 / VNI legacy Vietnamese items
 * in-place to clean NFC Unicode before line/paragraph construction.
 * Returns { repairedCount, encoding }.
 */
export function repairLegacyPdfItems(items, styles = {}, page = null) {
  if (!Array.isArray(items) || !items.length) return { repairedCount: 0, encoding: null };

  // Group sample text by fontName so heuristic detection has enough context per font
  const byFont = new Map();
  for (const it of items) {
    if (typeof it?.str !== 'string' || !it.str.trim()) continue;
    const fn = it.fontName || '_';
    if (!byFont.has(fn)) byFont.set(fn, []);
    byFont.get(fn).push(it);
  }

  let repairedCount = 0;
  let detectedEnc = null;

  for (const [fn, list] of byFont) {
    let realName = styles?.[fn]?.fontFamily || fn;
    try {
      const fontObj = page?.commonObjs?.has?.(fn) ? page.commonObjs.get(fn) : null;
      if (fontObj?.name) realName = `${fontObj.name} ${realName}`;
    } catch {
      // ignore
    }
    const sample = list.slice(0, 60).map((x) => x.str).join(' ');
    const det = detectLegacyFontEncoding(realName, sample);
    if (!det) continue;
    detectedEnc = detectedEnc || det.encoding;
    for (const it of list) {
      const before = it.str;
      it.str = det.encoding === 'tcvn3' ? tcvn3ToUnicode(before, det.isAllCaps) : vniToUnicode(before);
      if (it.str !== before) repairedCount++;
    }
  }

  return { repairedCount, encoding: detectedEnc };
}

// ============================================================================
// 2a. MATHS SYMBOLS WITHOUT A UNICODE MAP
// ============================================================================
// Maths fonts of TeX, MathTime and AMS often have no text map: pdf.js then reports the slot number, a control character, and the space
// repair below took U+0003 (Γ in MathTime) for a blank, so the symbol vanished and its line broke in two. The font's glyph names still say
// what each slot holds; only names listed here are used, so a slot that really is a blank ("space", "G3") is left to the space repair.
const MATHS_GLYPH_NAMES = {
  wreathproduct: '≀', multicloseright: '⋊', multicloseleft: '⋉', square: '□', squaresolid: '■', coproduct: '⨿', owner: '∋',
  diamondmath: '⋄', openbullet: '◦', equivasymptotic: '≍', precedesequal: '≼', followsequal: '≽', reflexsubset: '⊆', reflexsuperset: '⊇',
  lessmuch: '≪', greatermuch: '≫', unionsq: '⊔', intersectionsq: '⊓', subsetsqequal: '⊑', supersetsqequal: '⊒',
  triangleleftequal: '⊴', trianglerightequal: '⊵', H11934: 'ℕ'
};
const GREEK_CAPITALS = { Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω' };
const UNMAPPED_SLOT_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function mathsSymbolOf(glyphName) {
  const name = String(glyphName || '');
  const greek = /^([A-Z][a-z]+)\d?$/.exec(name); // MathTime calls its upright capitals "Gamma1"
  return (greek && GREEK_CAPITALS[greek[1]]) || (Object.hasOwn(MATHS_GLYPH_NAMES, name) ? MATHS_GLYPH_NAMES[name] : null);
}

/** Puts the symbol back where a font reported a bare slot number. nameOf(fontName, slot) gives the font's glyph name for that slot. */
export function repairMathsGlyphs(items, nameOf) {
  let repaired = 0;
  if (!Array.isArray(items) || typeof nameOf !== 'function') return repaired;
  for (const it of items) {
    if (typeof it?.str !== 'string') continue;
    UNMAPPED_SLOT_RE.lastIndex = 0;
    if (!UNMAPPED_SLOT_RE.test(it.str)) continue;
    it.str = it.str.replace(UNMAPPED_SLOT_RE, (c) => {
      const symbol = mathsSymbolOf(nameOf(it.fontName, c.charCodeAt(0)));
      if (symbol) repaired++;
      return symbol || c;
    });
  }
  return repaired;
}

// ============================================================================
// 2b. DISGUISED-SPACE (\uFFFD / \u0000) NORMALIZER
// ============================================================================
// Some Vietnamese journal PDFs (e.g. InDesign/Ghostscript exports like Vietnam Journal of Community Medicine)
// map the space glyph to U+FFFD () or U+0000 while all letters are clean Unicode ("Sứckhỏelàmột").
// Replace ONLY single inter-word U+FFFD (leaving consecutive runs + in broken numeric table fonts intact).
const INTER_WORD_FFFD_RE = /(?<=[\p{L}\p{N}.,;:?!%)\]"'”’–-])\uFFFD(?=[\p{L}\p{N}(["'“‘–-])/gu;
const EDGE_FFFD_RE = /^\uFFFD+|\uFFFD+$/g;

// Identity-H subset fonts whose glyph ids are ASCII-29 ("Tran" -> "7UDQ", space -> U+0003, "." -> U+0011).
// pdf.js reports the raw ids, so the whole font reads as control characters + shifted capitals.
// A font is treated as shifted when it carries several U+0003 AND other control codes (its digits/punctuation) and next to nothing beyond ASCII; elsewhere a
// lone U+0003 is just a space glyph. (A stray accented letter or two does not make a font Unicode: <= 2% of its characters.)
export function repairControlSpaces(items, memo) {
  if (!Array.isArray(items) || !items.length) return { shiftedFonts: 0, controlSpaces: 0 };
  // memo (one Map per document): counts add up over the pages, so a font that shows its pattern on page 1 is also decoded on page 2,
  // where it has only a few characters (a footnote) and no evidence of its own
  const info = memo instanceof Map ? memo : new Map();
  for (const it of items) {
    const s = typeof it?.str === 'string' ? it.str : '';
    if (!s) continue;
    const f = it.fontName || '';
    const o = info.get(f) || { ctl: 0, other: 0, wide: 0, chars: 0 };
    for (let i = 0; i < s.length; i++) {
      const cc = s.charCodeAt(i);
      o.chars++;
      if (cc === 3) o.ctl++;
      else if (cc < 0x20 && cc !== 9 && cc !== 10 && cc !== 13) o.other++; // digits/punctuation of a shifted font are control codes too
      if (cc > 0x7e) o.wide++;
    }
    info.set(f, o);
  }
  let shiftedFonts = 0;
  let controlSpaces = 0;
  const shifted = new Set();
  for (const [f, o] of info) if (o.ctl >= 6 && o.other >= 4 && o.wide <= Math.max(1, o.chars * 0.02)) { shifted.add(f); shiftedFonts++; }
  for (const it of items) {
    if (typeof it?.str !== 'string' || !it.str) continue;
    if (shifted.has(it.fontName || '')) {
      let out = '';
      for (let i = 0; i < it.str.length; i++) {
        const cc = it.str.charCodeAt(i);
        out += cc >= 3 && cc <= 0x61 && cc !== 0x20 ? String.fromCharCode(cc + 29) : it.str[i]; // a real space stays a space
      }
      if (out !== it.str) { it.str = out; controlSpaces++; }
    } else if (it.str.includes('\u0003')) {
      it.str = it.str.replace(/\u0003/g, ' ');
      controlSpaces++;
    }
  }
  return { shiftedFonts, controlSpaces };
}

export function normalizeDisguisedSpaces(items, fontMemo) {
  if (!Array.isArray(items) || !items.length) return { fixedSpaces: 0, isSpaceAsFffd: false };
  repairControlSpaces(items, fontMemo);
  let totalSpaces = 0;
  let singleFffd = 0;
  for (const it of items) {
    const s = typeof it?.str === 'string' ? it.str : '';
    if (!s) continue;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === ' ') totalSpaces++;
      else if (s[i] === '\uFFFD' && s[i - 1] !== '\uFFFD' && s[i + 1] !== '\uFFFD') singleFffd++;
    }
  }
  const isSpaceAsFffd = singleFffd >= 12 && totalSpaces < singleFffd * 0.25;
  if (!isSpaceAsFffd) return { fixedSpaces: 0, isSpaceAsFffd: false };

  let fixedSpaces = 0;
  for (const it of items) {
    if (typeof it?.str !== 'string' || !it.str.includes('\uFFFD')) continue;
    let s = it.str;
    // Standalone single-char "\uFFFD" item acting as a word-spacer glyph
    if (s === '\uFFFD') {
      it.str = ' ';
      fixedSpaces++;
      continue;
    }
    const next = s.replace(INTER_WORD_FFFD_RE, ' ').replace(EDGE_FFFD_RE, (m) => (m.length === 1 ? ' ' : m));
    if (next !== s) {
      fixedSpaces++;
      it.str = next;
    }
  }
  return { fixedSpaces, isSpaceAsFffd: true };
}

// ============================================================================
// 2c. PDFMATHTRANSLATE FORMULA FONT CLASSIFIER & +29 SHIFTED-CID DECODER
// ============================================================================
// pdf2zh converter.py vflag() default font rule (anchored, like Python re.match)
export const PDF2ZH_VFONT_RE = /^(?:CM[^R]|MS.M|XY|MT|BL|RM|EU|LA|RS|LINE|LCIRCLE|TeX-|rsfs|txsy|wasy|stmary|.*Mono|.*Code|.*Ital|.*Sym|.*Math)/;

export function isPdf2zhFormulaFont(fontName = '') {
  return PDF2ZH_VFONT_RE.test(String(fontName || '').split('+').pop());
}

// Some Adobe Acrobat / Word / InDesign Identity-H subset fonts emit GIDs shifted by -29 (0x1D) from ASCII:
// e.g. "7UDQ 9DQ 7KLHQ" (+29) -> "Tran Van Thien", "%DFK" -> "Bach", "0DF" -> "Mac", "1DP" -> "Nam".
const SHIFTED_CID_TRIGGER_RE = /(?:[0-9%&'.][A-Z]{2,}|[A-Z]{2,}[0-9%&'.])/;
const VOWEL_RE = /[aeiouyAEIOUY]/;

export function decodeShiftedCidToken(tok) {
  const s = String(tok || '');
  if (s.length < 3 || s.length > 24) return null;
  if (!SHIFTED_CID_TRIGGER_RE.test(s)) return null;
  // Never touch normal numbers, citations, versions, percentages, or model codes like VGG16 / DASS21 / ResNet50
  if (/^(?:[A-Z]{2,6}\d{1,4}|\d+(?:[.,]\d+)*%?|QH\.\d+|DASS-?\d+|COVID-?\d+|ISO\d+)$/i.test(s)) return null;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x21 || code > 0x61) return null;
    out += String.fromCharCode(code + 29);
  }
  // Must decode to a clean Latin alphabetic word containing at least one vowel (and proper capitalization)
  if (!/^[A-Za-z]{3,}$/.test(out)) return null;
  if (!VOWEL_RE.test(out)) return null;
  // Require natural capitalization: either TitleCase ("Tran"), all-lower ("van"), or all-upper ("KTC")
  if (!/^(?:[A-Z][a-z]{2,}|[a-z]{3,}|[A-Z]{2,5})$/.test(out)) return null;
  return out;
}

// Text whose letters were shifted by the font ("To describe" -> "7R GHVFULEH", "Nguyen" -> "Ngu\\HQ"):
// many all-caps words inside lower-case prose, or words with \ [ ] ^ _ ` between letters.
export function looksShiftGarbled(text) {
  const toks = String(text || '').split(/\s+/).filter(Boolean);
  if (toks.length < 3) return false;
  const letters = String(text).replace(/[^A-Za-z]/g, '');
  if (letters.length < 12) return false;
  if (letters.replace(/[^a-z]/g, '').length < 3) return false; // no lower-case at all: a genuine upper-case title
  let strong = 0;
  let bad = 0;
  const weak = new Set();
  for (const t of toks) {
    const w = t.replace(/^[^A-Za-z\\]+|[^A-Za-z\\\]]+$/g, '');
    if (/[A-Za-z][\\[\]^_`][A-Za-z]/.test(w) || /^[A-Z]{3,}[\\\]]/.test(w)) { strong++; bad++; }
    else if (/^[A-Z]{4,}$/.test(w)) { weak.add(w); bad++; } // repeated acronyms (DASS, DASS) count once
  }
  return bad / toks.length >= 0.15 && (strong >= 2 || weak.size >= 3 || (strong >= 1 && weak.size >= 2));
}

export function repairShiftedCidItems(items) {
  if (!Array.isArray(items) || !items.length) return { repairedTokens: 0 };
  let repairedTokens = 0;
  for (const it of items) {
    if (typeof it?.str !== 'string' || it.str.length < 3) continue;
    const parts = it.str.split(/(\s+)/);
    let hits = 0;
    const decoded = parts.map((p) => {
      if (!p || /^\s+$/.test(p)) return p;
      const d = decodeShiftedCidToken(p);
      if (d) {
        hits++;
        return d;
      }
      return p;
    });
    // Only commit when at least 1 clear shifted token was decoded (and for multi-word items, >= 50% of words)
    const wordCount = parts.filter((p) => p && !/^\s+$/.test(p)).length;
    if (hits > 0 && (wordCount === 1 || hits >= Math.ceil(wordCount * 0.5))) {
      it.str = decoded.join('');
      repairedTokens += hits;
    }
  }
  return { repairedTokens };
}

/**
 * Computes a 0-100 self-diagnostic extraction fidelity score for sourceMeta telemetry.
 */
export function computeExtractQualityScore(meta = {}) {
  let score = 100;
  const pages = Math.max(1, Number(meta.pages || meta.renderedPages || 1));
  const unresolvedScans = Math.max(0, (Number(meta.scannedPages || 0) + Number(meta.garbledPages || 0)) - Number(meta.ocrRecoveredPages || 0));
  score -= Math.min(35, Math.round((unresolvedScans / pages) * 40));
  if (meta.layoutAi) score = Math.min(100, score + 2);
  if (meta.tableAi) score = Math.min(100, score + 2);
  return Math.max(0, Math.min(100, score));
}

// ============================================================================
// 3. GARBLED CMAP / MOJIBAKE & SCANNED PAGE DETECTOR
// ============================================================================
const CID_TOKEN_RE = /\(cid:\d+\)/gi;
const REAL_WORD_RE = /\p{L}{3,}/gu;

export function computeGarbledScore(text) {
  const raw = String(text || '').trim();
  if (!raw) return { score: 0, isGarbled: false, reason: 'empty' };
  const cidMatches = raw.match(CID_TOKEN_RE) || [];
  const compact = raw.replace(/\s+/g, '');
  if (!compact.length) return { score: 0, isGarbled: false, reason: 'empty' };

  let badChars = cidMatches.length * 4;
  let letterOrDigit = 0;
  for (let i = 0; i < compact.length; i++) {
    const code = compact.charCodeAt(i);
    if (
      code === 0xfffd || // replacement char 
      (code >= 0xe000 && code <= 0xf8ff) || // Private Use Area
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
    ) {
      badChars++;
    } else if (/[\p{L}\p{N}]/u.test(compact[i])) {
      letterOrDigit++;
    }
  }
  const badRatio = badChars / compact.length;
  const letterRatio = letterOrDigit / compact.length;
  const realWords = (raw.match(REAL_WORD_RE) || []).length;
  // CRITICAL: If a page ALREADY has >= 40 real readable words and < 48% bad chars (e.g. clean Vietnamese prose
  // alongside one table whose numeric subset font outputs ), NEVER wipe out the page's real layout with full-page OCR!
  const hasRichReadableProse = realWords >= 40 && badRatio < 0.48;
  const isGarbled =
    !hasRichReadableProse &&
    ((badChars >= 5 && badRatio >= 0.25) ||
      (compact.length >= 20 && badChars >= 5 && badRatio >= 0.1) ||
      (compact.length >= 60 && letterRatio < 0.35 && badRatio >= 0.08));
  return {
    score: Math.round(badRatio * 1000) / 1000,
    letterRatio: Math.round(letterRatio * 1000) / 1000,
    realWords,
    isGarbled,
    reason: isGarbled ? (cidMatches.length >= 3 ? 'cid-cmap' : 'mojibake-pua') : 'ok'
  };
}

/**
 * Converts a full-page OCR response ({ blocks: [{ type, text }] }) into positioned PPP Translate blocks
 * with clean synthetic pdfLayout coordinates so scanned or garbled-CMap pages display & translate smoothly.
 */
export function buildBlocksFromPageOcr(ocrBlocks, pageNum, docPrefix) {
  if (!Array.isArray(ocrBlocks) || !ocrBlocks.length) return [];
  const usable = ocrBlocks.filter((b) => b && typeof b.text === 'string' && b.text.trim());
  if (!usable.length) return [];
  // OCR gives no positions: the blocks share the height of the page by the amount of text, so none lies on another
  // (a short line still counts as one line of text)
  const weight = usable.map((b) => b.text.trim().length + 90);
  const total = weight.reduce((a, b) => a + b, 0);
  let top = 6;
  return usable.map((b, idx) => {
    const slot = (88 * weight[idx]) / total;
    const yPct = Math.round(top * 100) / 100;
    top += slot;
    const type = b.type === 'table' || b.type === 'list' ? 'paragraph' : b.type || 'paragraph';
    return {
      id: `${docPrefix}-p${pageNum}-ocr${idx + 1}`,
      type,
      source: b.text.trim(),
      translated: '',
      edited: false,
      ocrRecovered: true,
      pdfLayout: {
        page: pageNum,
        xPct: 8,
        yPct,
        wPct: 84,
        hPct: Math.round(slot * 0.94 * 100) / 100,
        fontSizePx: type === 'title' ? 16 : type === 'heading' ? 13 : 11,
        isBold: type === 'title' || type === 'heading',
        isItalic: type === 'caption',
        colIndex: -1,
        colCount: 1,
        align: type === 'title' ? 'center' : 'left'
      }
    };
  });
}

// ============================================================================
// 4. MULTI-PAGE TABLE CONTINUATION STITCHER
// ============================================================================
const CONTINUATION_RE = /\b(?:continued|cont\.?|tiếp theo|tiếp)\b/i;

function looksLikeDataRow(cells) {
  if (!Array.isArray(cells) || !cells.length) return false;
  let numericOrCode = 0;
  for (const c of cells) {
    const t = String(c || '').trim();
    if (!t) continue;
    if (/^[-+]?\d+(?:[.,]\d+)*\s*%?$/.test(t) || /\[\d+(?:[-,]\d+)*\]/.test(t) || /^\d+(?:\.\d+)?\s*[±x×]\s*\d+/.test(t)) {
      numericOrCode++;
    }
  }
  return numericOrCode >= Math.max(1, Math.ceil(cells.length * 0.4));
}

/**
 * Links consecutive-page native tables where Page P+1 continues Page P's table without repeating column headers.
 * Demotes Page P+1's data-like first row into rows[0] and inherits Page P's real column headers.
 */
export function stitchMultipageTables(allBlocks) {
  if (!Array.isArray(allBlocks) || allBlocks.length < 2) return 0;
  let stitched = 0;
  const lastTableByPage = new Map();

  for (let i = 0; i < allBlocks.length; i++) {
    const blk = allBlocks[i];
    const pageNum = Number(blk?.pdfLayout?.page || 0);
    if (!pageNum) continue;

    if (blk.type === 'table' && blk.source && Array.isArray(blk.source.headers)) {
      const prev = lastTableByPage.get(pageNum - 1);
      // Check if this table is near the top of pageNum (first or second non-header block on pageNum)
      const earlierOnPage = allBlocks.slice(0, i).filter(
        (b) => Number(b?.pdfLayout?.page) === pageNum && b.type !== 'caption' && b.type !== 'section-tag'
      );
      const prevCaption = i > 0 && allBlocks[i - 1]?.type === 'caption' && Number(allBlocks[i - 1]?.pdfLayout?.page) === pageNum
        ? String(allBlocks[i - 1].source || '')
        : '';

      if (
        prev &&
        earlierOnPage.length === 0 &&
        prev.source.headers.length === blk.source.headers.length &&
        prev.source.headers.length >= 2 &&
        (CONTINUATION_RE.test(prevCaption) || looksLikeDataRow(blk.source.headers))
      ) {
        if (looksLikeDataRow(blk.source.headers)) {
          // First row on Page P+1 was actually data, not headers!
          blk.source = {
            headers: [...prev.source.headers],
            rows: [blk.source.headers, ...(blk.source.rows || [])]
          };
        }
        blk.continuedFromTableId = prev.id;
        stitched++;
      }
      lastTableByPage.set(pageNum, blk);
    }
  }
  return stitched;
}

// ============================================================================
// 5. FRAGMENTED MATH CLUSTER GUARD
// ============================================================================
const MATH_OP_RE = /[∑∫∏√≤≥≠≈∈∉∀∃∂∇∞±×÷→←↔⇒⇔α-ωΑ-ΩλμσθφψΔΣΩΠ]/;

function isMathFragmentBlock(b) {
  if (!b || b.type !== 'paragraph' || typeof b.source !== 'string') return false;
  const t = b.source.trim();
  if (!t || t.length > 48) return false;
  if (/[.!?]$/.test(t) && t.split(/\s+/).length >= 5) return false;
  const hasOp = MATH_OP_RE.test(t) || /[=<>^_]/.test(t);
  const words = t.split(/\s+/).filter((w) => /[A-Za-zÀ-ỹ]{4,}/.test(w));
  return hasOp && words.length <= 2;
}

/**
 * Marks dense clusters of 3+ vertically stacked math-fragment blocks (broken matrices / stacked fractions / integrals)
 * as protected `equation` blocks so translation never shatters or corrupts their symbols.
 */
export function guardFragmentedMathBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length < 3) return 0;
  let guarded = 0;
  let run = [];

  const flush = () => {
    if (run.length >= 3) {
      for (const b of run) {
        b.type = 'equation';
        b.mathClusterGuarded = true;
        guarded++;
      }
    }
    run = [];
  };

  for (const b of blocks) {
    if (!isMathFragmentBlock(b)) {
      flush();
      continue;
    }
    if (!run.length) {
      run.push(b);
      continue;
    }
    const prev = run[run.length - 1];
    const samePage = prev.pdfLayout?.page === b.pdfLayout?.page;
    const prevBot = (prev.pdfLayout?.yPct || 0) + (prev.pdfLayout?.hPct || 0);
    const gapY = (b.pdfLayout?.yPct || 0) - prevBot;
    if (samePage && gapY >= -1.5 && gapY <= 3.5) {
      run.push(b);
    } else {
      flush();
      run.push(b);
    }
  }
  flush();
  return guarded;
}
