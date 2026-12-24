/**
 * Which blocks need no translation, and which were left (partly) untranslated: used for the retry passes, the on-device
 * finishing step and the completion report. Every false alarm here costs a paid request, so names, web addresses, citation
 * groups and kept terms must not count.
 */
export function isClientSkippedBlock(b) {
  if (!b) return true;
  if (
    b.type === 'math' ||
    b.type === 'figure' ||
    b.type === 'table' ||
    b.type === 'masthead' ||
    b.type === 'authors' ||
    b.type === 'pagenote'
  ) {
    return true;
  }
  if (typeof b.source !== 'string' || !b.source.trim()) return true;
  const s = b.source.trim();
  if (/^(ISSN:|DOI:|Journal Homepage:|https?:\/\/|www\.|E-?mail:|Page\s*\|\s*\d+)/i.test(s)) return true;
  const stripped = s
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ')
    .replace(/\b10\.\d{4,9}\/\S+/gi, ' ')
    // bare web addresses and groups of author-year citations carry nothing to translate
    .replace(/\b(?:[a-z0-9-]+\.)+(?:org|com|net|edu|gov|int|io|ac|vn|uk|au|info)\b(?:\/\S*)?/gi, ' ')
    .replace(/\((?:[^()]{0,60}?,\s*(?:19|20)\d{2}[a-z]?\s*;?\s*)+\)/g, ' ')
    .replace(/[\d.,:;()[\]{}\-–—/\\|+%$@#*^~`"'!?]+/g, ' ')
    .trim();
  return !/[A-Za-zÀ-ỹ\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]{2,}/.test(stripped);
}

// one person's name with an initial or an affiliation mark ("Gloria M. Mulenga¹,²"): right to stay as it is
const NAME_LINE = /^(?:(?:\p{Lu}[\p{Ll}'’-]+|\p{Lu}{1,2}\.)\s*){1,3}\p{Lu}[\p{Ll}'’-]+\s*[¹²³⁴⁵⁶⁷⁸⁹⁰*†‡\d,]*\s*[;,]?$/u;
const isNameLine = (t) => t.length <= 80 && NAME_LINE.test(t) && /\p{Lu}\.|[¹²³⁴⁵⁶⁷⁸⁹⁰*†‡]/u.test(t) && !/^(?:fig|figure|table|appendix|section|part|chapter|annex)\b/i.test(t);

/** A whole English sentence left inside a Vietnamese translation: 10+ plain words in a row with everyday English ones. */
function hasEnglishSentence(text) {
  const cleaned = String(text || '').replace(/https?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.-]+|\([^()]{1,90}\)|"[^"\n]{1,90}"|“[^”\n]{1,90}”|\$[^$\n]+\$/g, ' ');
  let streak = 0;
  let common = 0;
  for (const raw of cleaned.split(/\s+/)) {
    const w = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    if (!w) continue;
    if (/^(?:[A-Za-z'’-]{2,}|a)$/i.test(w)) {
      streak += 1;
      if (/^(?:the|of|and|to|in|is|are|was|were|that|with|for|on|by|as|from|be|been|this|which|an|it|we|our|not|or|has|have|can|may)$/i.test(w)) common += 1;
      if (streak >= 10 && common >= 3) return true;
    } else {
      streak = 0;
      common = 0;
    }
  }
  return false;
}

// the marks of languages written in their own letters: text without any of them is not waiting for a translation
const OWN_LETTERS = {
  vi: /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/i,
  zh: /\p{Script=Han}/u,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  ko: /\p{Script=Hangul}/u,
  ru: /\p{Script=Cyrillic}/u,
  uk: /\p{Script=Cyrillic}/u,
  th: /\p{Script=Thai}/u,
  ar: /\p{Script=Arabic}/u,
  hi: /\p{Script=Devanagari}/u
};

export function hasNoSourceLetters(text, sourceLang) {
  const own = OWN_LETTERS[String(sourceLang || '').split('-')[0]];
  return Boolean(own) && !own.test(String(text || '').normalize('NFC'));
}

export function isClientBlockUnderTranslated(b, options) {
  if (isClientSkippedBlock(b)) return false;
  const targetLang = options?.targetLang || 'vi';
  const sourceLang = options?.sourceLang || 'auto';
  if (sourceLang !== 'auto' && sourceLang === targetLang) return false;

  const src = String(b.source || '').replace(/\s+/g, ' ').trim();
  const val = String(b.translated || '').replace(/\s+/g, ' ').trim();
  if (!val) return true;
  // a journal name, reference or address a free engine was told to leave as printed
  if (b.kept && b.translatedBy && val === src) return false;

  const viRe = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;
  if (targetLang === 'vi' && (src.match(viRe) || []).length >= 3) return false;
  // Vietnamese source that still reads as Vietnamese in the translation: unfinished
  if (targetLang !== 'vi' && b.type !== 'reference') {
    const dia = (t) => (t.match(new RegExp(viRe.source, 'gi')) || []).length;
    const lets = (t) => (t.match(/\p{L}/gu) || []).length || 1;
    if (dia(src) / lets(src) > 0.03 && dia(val) >= 6 && dia(val) / lets(val) > 0.05) return true;
  }

  const norm = (t) =>
    t
      .toLowerCase()
      .replace(/^[\s|•\-–—.,:;!?()[\]"']+|[\s|•\-–—.,:;!?()[\]"']+$/g, '')
      .trim();

  if (norm(src).length >= 4 && norm(val) === norm(src)) {
    // "Science and Technology" under a Vietnamese author's name is already in the other language
    if (isNameLine(src) || hasNoSourceLetters(src, sourceLang)) return false;
    const proseWords = norm(src)
      .replace(/\b(?:hsk|tam|gbl|lms|html|pdf|doi|issn|isbn|ai|ml|nlp|api|url)\b/gi, '')
      .match(/[a-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{3,}/gi);
    if (proseWords && proseWords.length >= 1) return true;
  }

  if (targetLang === 'vi' && b.type !== 'reference') {
    const srcWords = src
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' ')
      .match(/[A-Za-z]{3,}/g) || [];
    if (srcWords.length >= 4 && !viRe.test(val)) return true;

    // capitalised words are mostly names, places and products that stay in English: only ordinary words count
    const longSrc = srcWords.filter((w) => w.length >= 5 && /^[a-z]/.test(w));
    if (longSrc.length >= 6) {
      const vl = val.toLowerCase();
      const retained = longSrc.filter((w) => vl.includes(w)).length;
      if (retained / longSrc.length >= 0.55) return true;
    }
    if (srcWords.length >= 12 && hasEnglishSentence(val)) return true;
  }
  return false;
}
