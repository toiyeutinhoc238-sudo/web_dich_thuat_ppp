// Word's "Save as PDF" writes a wrong text map (ToUnicode) for Cambria Math: maths letters come out doubled, and the script-size
// ones (the "RGB" of F_RGB) all as one letter, so every reader of the file gets "𝑅𝑅𝑅𝑅𝑅𝑅". The glyph numbers in the page are
// right, so the map is rebuilt from them (cambria-math-map.mjs) before the text is read. Only the map changes, never the page.

const DOUBLED_MATH = /([\u{1D400}-\u{1D7FF}])\1/gu;
const DOUBLED_ONLY = /^([\u{1D400}-\u{1D7FF}])\1$/u;
const MATH_LETTER = /[\u{1D400}-\u{1D7FF}]/u;

/** How often a text shows the signature of the broken map. */
export const doubledMathCount = (text) => (String(text).match(DOUBLED_MATH) || []).length;

const fromHex = (hex) => {
  let out = '';
  for (let i = 0; i + 3 < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  return out;
};
const toHex = (text) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('').toUpperCase();
const code4 = (n) => n.toString(16).padStart(4, '0').toUpperCase();

/** code -> text of a ToUnicode CMap (bfchar, and bfrange with a first value or a list of values). */
export function parseToUnicode(cmap) {
  const map = new Map();
  for (const section of cmap.match(/beginbfchar[\s\S]*?endbfchar/g) || []) {
    for (const m of section.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), fromHex(m[2]));
  }
  for (const section of cmap.match(/beginbfrange[\s\S]*?endbfrange/g) || []) {
    for (const m of section.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const from = parseInt(m[1], 16);
      const to = Math.min(parseInt(m[2], 16), from + 0xffff);
      const list = m[3].startsWith('[') ? [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => fromHex(x[1])) : null;
      const first = list ? '' : fromHex(m[3].slice(1, -1));
      for (let code = from; code <= to; code++) {
        const text = list ? list[code - from] : first.slice(0, -1) + String.fromCharCode(first.charCodeAt(first.length - 1) + code - from);
        if (text) map.set(code, text);
      }
    }
  }
  return map;
}

export function writeToUnicode(map) {
  const lines = [...map].map(([code, text]) => `<${code4(code)}> <${toHex(text)}>`);
  let body = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  for (let i = 0; i < lines.length; i += 100) body += `${Math.min(100, lines.length - i)} beginbfchar\n${lines.slice(i, i + 100).join('\n')}\nendbfchar\n`;
  return `${body}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
}

/**
 * The map rebuilt from the glyph numbers, or null: when this one does not show the fault, or when the characters Word did write
 * correctly (digits, operators) disagree with the table, meaning the glyph numbers belong to another version of the font.
 */
export function rebuildMap(map, table) {
  let doubled = 0;
  let checked = 0;
  let agree = 0;
  for (const [code, text] of map) {
    if (DOUBLED_ONLY.test(text)) {
      doubled++;
      continue;
    }
    const cp = table.get(code);
    if (cp === undefined || [...text].length !== 1 || text === '\uFFFD' || MATH_LETTER.test(text)) continue;
    checked++;
    if (text.codePointAt(0) === cp) agree++;
  }
  if (!doubled || (checked >= 3 && agree / checked < 0.8)) return null;
  const out = new Map(map);
  let changed = 0;
  for (const [code, text] of map) {
    const cp = table.get(code);
    if (cp === undefined || String.fromCodePoint(cp) === text) continue;
    out.set(code, String.fromCodePoint(cp));
    changed++;
  }
  return changed ? out : null;
}

export async function cambriaMathTable() {
  const { CAMBRIA_MATH_RUNS } = await import('./cambria-math-map.mjs');
  const table = new Map();
  for (const [glyph, cp, count] of CAMBRIA_MATH_RUNS) for (let i = 0; i < count; i++) table.set(glyph + i, cp + i);
  return table;
}

/** A copy of the PDF with the Cambria Math text maps rebuilt, or null when there is nothing to repair. PDFLib is pdf-lib. */
export async function repairMathTextMap(bytes, PDFLib) {
  const { PDFDocument, PDFName, PDFDict, PDFArray, decodePDFRawStream } = PDFLib;
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  if (doc.isEncrypted) return null;
  let table = null;
  let fixed = 0;
  for (const [, font] of doc.context.enumerateIndirectObjects()) {
    if (!(font instanceof PDFDict) || String(font.get(PDFName.of('Subtype'))) !== '/Type0') continue;
    if (!/CambriaMath/i.test(String(font.get(PDFName.of('BaseFont'))))) continue;
    // the number in the page must be the glyph number: Identity encoding, glyphs not renumbered
    if (!/^\/Identity-[HV]$/.test(String(font.get(PDFName.of('Encoding'))))) continue;
    const descendants = doc.context.lookup(font.get(PDFName.of('DescendantFonts')));
    const descendant = descendants instanceof PDFArray ? doc.context.lookup(descendants.get(0)) : null;
    const gidMap = descendant?.get(PDFName.of('CIDToGIDMap'));
    if (gidMap && String(gidMap) !== '/Identity') continue;
    const ref = font.get(PDFName.of('ToUnicode'));
    const stream = ref && doc.context.lookup(ref);
    if (!stream) continue;
    table = table || (await cambriaMathTable());
    const next = rebuildMap(parseToUnicode(new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode())), table);
    if (!next) continue;
    doc.context.assign(ref, doc.context.flateStream(writeToUnicode(next)));
    fixed++;
  }
  return fixed ? doc.save({ updateFieldAppearances: false }) : null;
}
