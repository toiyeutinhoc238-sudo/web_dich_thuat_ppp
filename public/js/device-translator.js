/**
 * Free translation with the browser's own Translator API (Chrome 138+ and Edge on desktop): it runs on the computer, needs
 * no key, has no quota and the text never leaves the machine. Used when the user picks it and to finish paragraphs that the
 * cloud could not (daily limit, errors). A machine-translation engine knows no academic conventions, so: standard headings
 * come from a table, and citations, formulas, links and glossary terms are held in placeholders while it works.
 */
import { translateStandardHeading, translateCellTerm } from './heading-terms.mjs';
import { suggestTerms, mergeGlossary } from './vocab.mjs';
import { detectLanguageFromBlocks } from './lang-detect.js';
import { EN_VI_TERM_FIXES } from './academic-terms.mjs';
import { polishVietnamese } from './vi-grammar.mjs';
import { keptByFreeEngine, subjectTerms } from './free-engine-rules.mjs';
import { isAlreadyInTargetLanguage } from './untranslated.mjs';

const SKIP_TYPES = new Set(['math', 'figure', 'table', 'masthead', 'authors', 'pagenote']);
const bcp = (l) => (l === 'zh-TW' ? 'zh-Hant' : String(l || ''));
const translators = new Map();

export function deviceTranslatorSupported() {
  return typeof globalThis.Translator?.create === 'function';
}

export async function deviceAvailability(sourceLang, targetLang) {
  if (!deviceTranslatorSupported()) return 'unavailable';
  try {
    return await globalThis.Translator.availability({ sourceLanguage: bcp(sourceLang), targetLanguage: bcp(targetLang) });
  } catch {
    return 'unavailable';
  }
}

export function getDeviceTranslator(sourceLang, targetLang, onDownload) {
  const key = `${bcp(sourceLang)}>${bcp(targetLang)}`;
  if (!translators.has(key)) {
    const p = globalThis.Translator.create({
      sourceLanguage: bcp(sourceLang),
      targetLanguage: bcp(targetLang),
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => onDownload?.(e.loaded));
      }
    });
    translators.set(key, p);
    p.catch(() => translators.delete(key));
  }
  return translators.get(key);
}

/** Start the one-time model download while the click that asked for a translation still counts as a user gesture. */
export function primeDeviceTranslator(sourceLang, targetLang) {
  if (!deviceTranslatorSupported()) return;
  const sl = sourceLang && sourceLang !== 'auto' ? sourceLang : targetLang === 'vi' ? 'en' : 'vi';
  if (sl === targetLang) return;
  try {
    getDeviceTranslator(sl, targetLang).catch(() => {});
  } catch {
    /* no translator on this browser */
  }
}

// what a translation engine must not touch: LaTeX, placeholders, links, numbered and author-year citations,
// chemical formulas and units with sub/superscripts, mathematical letters
const KEEP = new RegExp(
  [
    String.raw`\$\$[\s\S]+?\$\$|\$[^$\n]+?\$`,
    String.raw`⟦[^⟧]*⟧`,
    String.raw`(?:(?<![\p{L}\p{M}\p{N}])[\p{L}\p{M}\p{N}]{1,4})?[_^]\{[^{}\s]{1,4}\}`,
    String.raw`https?:\/\/[^\s)\]<>]+|[\w.+-]+@[\w-]+\.[\w.-]+|\b10\.\d{4,9}\/[^\s)\]<>]+`,
    String.raw`\[\s*\d+(?:\s*[,;–-]\s*\d+)*\s*\]`,
    String.raw`\((?:\p{Lu}[\p{L}'’.-]*(?:\s+(?:and|&|và)\s+\p{Lu}[\p{L}'’.-]*|\s+et\s+al\.)?,?\s+(?:19|20)\d{2}[a-z]?(?:\s*;\s*)?)+\)`,
    String.raw`(?<![\p{L}\p{N}])(?:[\p{L}\p{N}()]*[₀-₉⁺⁻][\p{L}\p{N}()₀-₉⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]*|[\p{L}µμ]{1,3}[⁰¹²³⁴⁵⁶⁷⁸⁹]+|10[⁰¹²³⁴⁵⁶⁷⁸⁹]+)(?!\p{L})`,
    String.raw`[\u{1D400}-\u{1D7FF}]+`
  ].join('|'),
  'gu'
);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Text with everything to be kept replaced by §n§, and what each placeholder stands for. */
export function protectText(text, terms = []) {
  const values = [];
  const hold = (v) => `§${values.push(v) - 1}§`;
  let masked = String(text || '').replace(KEEP, hold);
  for (const t of [...terms].filter((g) => g?.source).sort((a, b) => b.source.length - a.source.length)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}§])${escapeRe(t.source)}(?![\\p{L}\\p{N}§])`, 'giu');
    masked = masked.replace(re, (hit) => {
      if (t.mode === 'keep' || !t.target) return hold(hit);
      const startsUpper = /^\p{Lu}/u.test(hit) && !/^\p{Lu}/u.test(t.target);
      return hold(startsUpper ? t.target[0].toUpperCase() + t.target.slice(1) : t.target);
    });
  }
  return { masked, values };
}

/** Put the held pieces back; `missing` lists those the engine dropped. */
export function restoreText(translated, values) {
  const used = new Set();
  const held = [...values];
  // "tỷ lệ §0§" for "tỷ lệ hiện mắc": the engine wrote the term's first two words itself
  const once = String(translated || '').replace(/(?<!\p{L})t[ỷỉ]\s+(?:lệ|số|suất)\s+(?=§\s*(\d+)\s*§)/giu, (m, n) => {
    const v = held[Number(n)];
    if (!/^t[ỷỉ] /i.test(v || '')) return m;
    if (/^\p{Lu}/u.test(m)) held[Number(n)] = v[0].toUpperCase() + v.slice(1);
    return '';
  });
  const text = once.replace(/(?:(?<!\p{L})(\p{L}+)(\s+))?§\s*(\d+)\s*§/gu, (m, word, gap, n) => {
    const v = held[Number(n)];
    if (v === undefined) return m;
    used.add(Number(n));
    if (!word) return v;
    // the engine wrote the term's first word itself: "nhóm §0§" for "nhóm đối chứng". Only these words: one such
    // as "tích" also ends compounds ("phân tích tích phân" is right)
    if (!/^(nhóm|các)$/i.test(word) || !v.toLowerCase().startsWith(`${word.toLowerCase()} `)) return word + gap + v;
    return /^\p{Lu}/u.test(word) ? v[0].toUpperCase() + v.slice(1) : v;
  });
  return { text, missing: values.filter((_, i) => !used.has(i)) };
}

const ABBREVIATION = /(?:\b(?:et al|e\.g|i\.e|cf|vs|Fig|Figs|Tab|Eq|Eqs|Ref|Refs|No|Vol|pp|Dr|Prof|Mr|Mrs|Ms|St|approx|ca|resp)|(?<![\p{L}])\p{Lu})\.$/u;

export function splitSentences(text) {
  const out = [];
  for (const part of String(text || '').split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}"“([§])/u)) {
    const prev = out[out.length - 1];
    if (prev !== undefined && ABBREVIATION.test(prev)) out[out.length - 1] = `${prev} ${part}`;
    else if (part) out.push(part);
  }
  return out;
}

function tidy(translated, source = '') {
  let out = String(translated || '').replace(/(\d)\s*°\s*([CF])(?![\p{L}])/gu, '$1 °$2');
  // "Fig. 3" must not come out as "Hình . 3" or "Hình. 3": the dot belonged to the English abbreviation
  if (/\b(?:Figs?|Tabs?|Eqs?|Nos?|Refs?|Vol|pp)\.\s*[\d(]/i.test(source)) out = out.replace(/(Hình|Bảng|Sơ đồ|Phương trình|PT|số|trang)\s*\.\s*(?=[\d(])/gu, '$1 ');
  return out
    .replace(/(\s[<>≤≥=])(?=\d)/g, '$1 ')
    .replace(/\s+([,.;:!?%])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .replace(/\s+([)\]])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function translateSentence(translator, sentence, terms, tl, paragraph) {
  if (!/\p{L}{2,}/u.test(sentence.replace(KEEP, ' '))) return sentence; // only a formula, a link or a number
  let { masked, values } = protectText(sentence, terms);
  let result = restoreText(await translator.translate(masked), values);
  if (result.missing.length && values.length) {
    // the engine dropped a placeholder: once more without the glossary (formulas and citations stay protected)
    ({ masked, values } = protectText(sentence, []));
    const second = restoreText(await translator.translate(masked), values);
    if (second.missing.length < result.missing.length) result = second;
  }
  // a held term at the start of the sentence makes the engine capitalise the word after it
  const head = /^§(\d+)§\s+\p{Ll}/u.exec(masked);
  if (head) {
    const value = values[Number(head[1])];
    if (result.text.startsWith(value)) result.text = value + result.text.slice(value.length).replace(/^(\s+)(\p{Lu})(?=\p{Ll})/u, (m, gap, ch) => gap + ch.toLowerCase());
  }
  // a term held at the start comes back in lower case: the sentence still needs its capital ("pH", "mRNA" keep theirs)
  if (/^["“'(]*\p{Lu}/u.test(sentence)) {
    result.text = result.text.replace(/^(["“'(]*)(\p{Ll})(?![^\s]*\p{Lu})/u, (m, open, ch) => (/\p{Script=Latin}/u.test(ch) ? open + ch.toUpperCase() : m));
  }
  if (tl === 'vi') result.text = polishVietnamese(result.text, sentence, paragraph);
  return result.missing.length ? `${result.text} ${result.missing.join(' ')}` : result.text;
}

async function translatePlain(translator, text, terms, tl, paragraph = text) {
  const out = [];
  for (const sentence of splitSentences(text)) out.push(await translateSentence(translator, sentence, terms, tl, paragraph));
  return tidy(out.join(' '), text);
}

/** One block: "**Label:** body" keeps its bold label, other emphasis marks are dropped, ALL CAPS stays ALL CAPS. */
async function translateBlockText(translator, block, terms, sl, tl) {
  let source = String(block.source).replace(/\s*\n\s*/g, ' ').trim();
  const allCaps = Boolean(block.pdfLayout?.isAllCaps) || (/\p{Lu}/u.test(source) && !/\p{Ll}/u.test(source));
  if (allCaps) source = source.toLowerCase();
  let result;
  const lead = /^(\*{2,3})([^*]{1,80}?)\s*(:?)\1\s*(:?)\s*([\s\S]*)$/.exec(source);
  if (lead && (lead[3] || lead[4])) {
    const [, marks, label, , , body] = lead;
    const name = translateStandardHeading(label, sl, tl) || (await translatePlain(translator, label, terms, tl, source));
    const rest = body ? ` ${await translatePlain(translator, body.replace(/\*+/g, ''), terms, tl, source)}` : '';
    result = `${marks}${name.replace(/[.:]$/, '')}:${marks}${rest}`;
  } else {
    result = await translatePlain(translator, source.replace(/\*{1,3}([^*\n]+?)\*{1,3}/g, '$1'), terms, tl);
  }
  return allCaps ? result.toUpperCase() : result;
}

const isIdentifier = (s) => !/\p{L}{2,}/u.test(String(s).replace(/https?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.-]+|\b10\.\d{4,9}\/\S+|\b(?:ISSN|ISBN|DOI|ORCID)\b/gi, ' '));

/**
 * Translate the prose blocks on the device. Translated blocks get translatedBy: 'device' (they are not kept in the
 * translation memory, so a later model translation replaces them). Journal names, references and addresses come back as
 * printed, marked `kept`. `documentBlocks` is the whole paper when only part of it is given.
 * Throws when the browser has no translator for the pair.
 */
export async function translateBlocksOnDevice(blocks, { sourceLang = 'auto', targetLang = 'vi', domain = '', glossary = [], documentBlocks = null, docContext = null, onProgress = null, onDownload = null, signal = null } = {}) {
  let sl = sourceLang && sourceLang !== 'auto' ? sourceLang : detectLanguageFromBlocks(blocks);
  if (!sl) sl = targetLang === 'vi' ? 'en' : 'vi';
  if (bcp(sl).split('-')[0] === bcp(targetLang).split('-')[0]) return blocks;
  if (!deviceTranslatorSupported()) throw new Error('Trình duyệt này không có bộ dịch sẵn (cần Chrome hoặc Edge mới trên máy tính).');
  const todo = blocks.filter((b) => !SKIP_TYPES.has(b.type) && typeof b.source === 'string' && b.source.trim() && !isIdentifier(b.source));
  if (!todo.length) return blocks;

  const results = new Map(); // what the engine translated
  const curated = new Map(); // standard headings and cells: written from the lists, as good as a model's
  const open = todo.filter((b) => {
    if (isAlreadyInTargetLanguage(b.source, targetLang)) {
      curated.set(b.id, b.source);
      return false;
    }
    const cell = /^(tblcell|figtxt)_/.test(String(b.id)) ? translateCellTerm(b.source, sl, targetLang, domain) : null;
    const known = cell ?? translateStandardHeading(b.source, sl, targetLang, domain);
    if (known === null) return true;
    curated.set(b.id, known);
    return false;
  });
  const paper = documentBlocks || blocks;
  const keep = keptByFreeEngine(open, paper);
  const wanted = open.filter((b) => !keep.has(b.id));
  if (wanted.length) {
    const translator = await getDeviceTranslator(sl, targetLang, onDownload);
    // the user's glossary first, then the subject's terms and the fixes for known engine mistakes, then multi-word terms of the domain lists
    const fixes = sl === 'en' && targetLang === 'vi' ? EN_VI_TERM_FIXES : [];
    const subject = subjectTerms(paper, { sourceLang: sl, targetLang, domain, context: `${docContext?.title || ''}\n${docContext?.abstract || ''}` });
    const hints = (await suggestTerms(wanted.map((b) => b.source).join('\n'), domain, sl, targetLang, 80)).filter((h) => h.source.includes(' '));
    const terms = mergeGlossary(mergeGlossary(mergeGlossary(glossary, subject), fixes), hints);
    let done = 0;
    for (const b of wanted) {
      if (signal?.aborted) break;
      try {
        results.set(b.id, await translateBlockText(translator, b, terms, sl, targetLang));
      } catch (err) {
        console.warn('Device translation failed for a block:', err?.message || err);
      }
      done += 1;
      onProgress?.(done, wanted.length);
    }
  }
  return blocks.map((b) => {
    if (curated.has(b.id)) return { ...b, translated: curated.get(b.id), edited: false, translatedBy: undefined, kept: undefined };
    if (keep.has(b.id)) return { ...b, translated: b.source, edited: false, translatedBy: 'device', kept: true };
    return results.has(b.id) ? { ...b, translated: results.get(b.id), edited: false, translatedBy: 'device', kept: undefined } : b;
  });
}
