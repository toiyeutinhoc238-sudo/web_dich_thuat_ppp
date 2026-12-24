// Post-translation checks, ported in spirit from RosetTeX checks.py (MIT).
// Shared by the browser (gemini-client.js) and the Node server (lib/translator.js).
import LANG_STYLE from './lang-style-data.mjs';
import EXTRA_STYLE, { LANG_NOTES } from './lang-style-extra.mjs';
import { SIMPLIFIED_ONLY, TRADITIONAL_ONLY } from './han-variants.mjs';

const EN_STYLE =
  '(1) Write natural, precise scholarly English: concrete verbs and noun phrases instead of word-for-word calques of the source; no contractions; no colloquialisms. ' +
  '(2) Keep one spelling variety (American) and one term per concept throughout. ' +
  '(3) Use the conventional section wording (Introduction, Literature review, Methods, Results and discussion, Conclusion, References). ' +
  '(4) Put the main clause first and keep sentences readable: split a very long source sentence only where the meaning is unchanged. ' +
  '(5) Decimal point and comma thousands separators (3.5, 1,000); write dates unambiguously ("15 October 2025").';

/** Notes for the SOURCE language: what it leaves implicit and the target language must make explicit. */
export function getSourceLangNote(sourceLang, targetLang) {
  const sl = String(sourceLang || '').split('-')[0];
  const tl = String(targetLang || '').split('-')[0];
  if (sl === tl) return '';
  if (sl === 'vi') {
    return (
      'Source-language notes (Vietnamese): Vietnamese leaves subjects, articles, plural and tense implicit, so infer them from context: "các/những" signal plural, ' +
      '"đã" past, "đang" progressive, "sẽ" future, "được/bị" passive; supply the subject the sentence needs (this study, the authors, students) instead of leaving it out; ' +
      'add articles (a/an/the) where the target language needs them; render nominalisations ("sự/việc/quá trình + verb") as natural verbs or noun phrases, not word for word; ' +
      'split a Vietnamese sentence strung together with commas into the clauses it really contains; resolve "này/đó/nó/họ" to the right antecedent; ' +
      'translate classifier and filler words ("cái", "con", "những", "thực hiện", "tiến hành", "làm cho") by meaning, never literally; ' +
      'keep the author-given order of Vietnamese personal names (family name first) with every diacritic, and give an institution its official name in the target language ("Trường Đại học Mở Hà Nội" -> "Hanoi Open University"); ' +
      'Vietnamese uses a decimal comma and a thousands point (3,5 and 1.000): convert them to the target language convention; ' +
      'keep reference entries, DOIs and URLs exactly as written.'
    );
  }
  if (sl === 'zh' || sl === 'ja' || sl === 'ko') {
    return 'Source-language notes: the source leaves subjects, articles, plural and tense implicit: infer them from context and make them explicit in the target language; render long modifier chains as relative clauses; do not translate literally.';
  }
  return '';
}

// What a translation into Vietnamese most easily gets wrong in a paper: how strong a claim is. Added to the style rules.
const VI_CLAIMS =
  'Never make a claim stronger than the source: "suggests" → "gợi ý", "indicates" → "chỉ ra", "shows" → "cho thấy", "demonstrates" → "chứng tỏ"; ' +
  '"associated with" / "correlated with" / "linked to" → "liên quan đến" / "tương quan với", never "gây ra" or "dẫn đến" (causal verbs only where the source has one); ' +
  '"percentage points" → "điểm phần trăm"; "no evidence of X" → "không có bằng chứng về X", never "không có X"; "not all" → "không phải tất cả"; ' +
  '"only if" → "chỉ khi"; "necessary" ("cần") is not "sufficient" ("đủ").';

// RosetTeX files its Chinese rules under the script names; the app offers 'zh' and 'zh-TW'
const STYLE_CODE = { zh: 'zh-Hans', 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' };

export function getLangStyleRules(lang) {
  const base = String(lang || '').split('-')[0];
  if (base === 'en') return EN_STYLE;
  const code = STYLE_CODE[lang] || lang;
  const d = [LANG_STYLE[code], EXTRA_STYLE[code], LANG_STYLE[base], EXTRA_STYLE[base]].find((x) => x?.style?.length);
  if (!d) return '';
  // "=" in the term list means the word stays in English
  const terms = d.terms?.length
    ? ` Preferred terminology when the term appears: ${d.terms.map((t) => `${t[0]} → ${t[1] === '=' ? t[0] : t[1]}`).join('; ')}.`
    : '';
  const claims = base === 'vi' ? ` ${VI_CLAIMS}` : '';
  const note = LANG_NOTES[lang] || LANG_NOTES[base];
  return d.style.map((s, i) => `(${i + 1}) ${s}`).join(' ') + terms + claims + (note ? ` ${note}` : '');
}

/** Grammar fidelity rules for every translation direction (kept short: the model already knows each language's grammar). */
export const GRAMMAR_FIDELITY =
  'Grammar fidelity: keep the tense/aspect, voice (active vs passive) and modality of each sentence (may/can/should/must, hedges such as "suggests", "appears to"); never drop or flip a negation (not, no, never, cannot, neither/nor); keep quantifiers and scope words exactly ("only", "all", "most", "at least", "respectively", "both"; "not all X did Y" means some did not, never that none did; "no significant difference" keeps the word "difference"); in titles and headings keep every concept of the source; proofread each sentence for spelling and for agreement of number, gender and case (article, adjective, noun, participle); keep comparatives and superlatives as such; resolve pronouns (it, this, these, they) to the right noun instead of guessing; keep coordinated lists in the same order; translate one source sentence into one target sentence unless it is longer than about 40 words (then split at a clause boundary, never merge two sentences into one).';

/** Field conventions: how papers of each discipline cluster conventionally phrase methods / results (tense and voice). */
const DOMAIN_CLUSTERS = [
  [/^(cs-ai|data-science|cv-nlp|cybersecurity|software-eng|mathematics)$/, 'Computing / mathematics papers: general statements, definitions and results in the present tense ("we propose", "Theorem 1 states"); experiments that were run in the past tense; keep algorithm, model, metric and dataset names in English.'],
  [/^(physics|chemistry|biology|earth-env|materials-chem-eng|engineering|electrical-eng|mechanical-eng|civil-arch|energy-aero|textile-garment)$/, 'Natural-science / engineering papers: methods and results in the objective passive past ("samples were annealed at 500 °C", "peaks were observed at"); general laws and conclusions in the present; keep units, chemical formulas, symbols and sample codes untouched.'],
  [/^(biomed|pharmacy|public-health|neuroscience|nursing-dentistry|agriculture|veterinary|food-science|forestry)$/, 'Medical / life-science papers: methods and results in the past tense ("patients were randomised", "mortality was lower"), interpretation hedged in the present ("may indicate"); keep drug names (INN), gene/protein symbols, abbreviations and statistics (p, CI, OR, HR) exactly.'],
  [/^(economics|finance-banking|business-mgmt|tourism-hospitality|real-estate|trade-logistics)$/, 'Economics / business papers: hypotheses and theory in the present, data description and estimation in the past; keep model names, variable names and ticker / index names; "significant" means statistically significant only where a test is reported.'],
  [/^(education|psychology|law|sociology|media-comm)$/, 'Social-science / education / law papers (into Vietnamese, "engagement" of learners is "sự tham gia" / "mức độ gắn kết", never "đính hôn"): the study design, sample and procedure in the past tense, findings in the past, discussion in the present; keep instrument and scale names (e.g. TAM, SUS), legal citations and article numbers exactly; keep participants anonymised as in the source.'],
  [/^(linguistics|literature-culture|history-philosophy|arts-design)$/, 'Humanities papers: argumentative present tense for claims, past tense for historical events; keep quotations, titles of works and foreign-language terms (translate them only in brackets if the source does).']
];
export function getDomainStyleNote(domain) {
  const id = String(domain || '');
  for (const [re, note] of DOMAIN_CLUSTERS) if (re.test(id)) return note;
  return '';
}

const PLACEHOLDER = /⟦[^⟧]*⟧/g;
// Vietnamese: colloquial markers have no place in scholarly prose; function words never repeat back to back
const VI_COLLOQUIAL = /(?:^|[\s,.;:!?(])(nhé|nhỉ|nè|nha|ạ|hen|hén|đấy nhé|rất là|thật là|ok|okay|ừ|ờ|các bạn|bạn đọc ơi)(?=[\s,.;:!?)]|$)/iu;
const VI_REPEAT = /(?:^|[\s,.;:(])(của|và|là|được|các|những|trong|với|để|tại|theo|nếu)\s+\1(?=[\s,.;:)]|$)/iu;
const VI_NEGATION = /(không|chưa|chẳng|chả|đừng|khó|cấm|vô|phi|bất|thiếu|ngoại trừ|trừ khi|nếu không|chớ|ngăn|tránh|từ chối)/iu;
const EN_NEGATION_SRC = /\b(?:not|cannot|can't|isn't|aren't|doesn't|don't|didn't|won't|wasn't|weren't|never|neither)\b/i;
const EN_REPEAT = /\b(the|a|an|of|to|in|is|are|that|and)\s+\1\b/i;
const VI_DIAC_G = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/gi;
const NON_ASCII_DIGITS = /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\u09E6-\u09EF\uFF10-\uFF19]/;

function numberTokens(text) {
  const t = String(text || '').replace(PLACEHOLDER, ' ').replace(/\[[\d,\s–-]+\]/g, ' ');
  return (t.match(/\d+(?:[.,]\d{1,3}|\s\d{3}(?!\d))*(?:[.,]\d+)?/g) || []).map((n) => n.replace(/[.,\s]/g, ''));
}

// A month given by its number is written by its name in most languages ("tháng 3" → "March", "3/2022" → "March 2022").
const MONTHS_BY_NUMBER = [
  /(?<!\p{L})tháng\s+(1[0-2]|0?[1-9])(?!\d|[.,]\d)(?:\s*(?:[-–]|đến|và)\s*(?:tháng\s+)?(1[0-2]|0?[1-9])(?!\d|[.,]\d))?/giu,
  /(?<![\d.,])(1[0-2]|0?[1-9])\/(?=(?:19|20)\d{2}(?!\d))/g,
  /(?<![\d.,])(1[0-2]|0?[1-9])\s*(?=月)/g
];
const monthNumbers = (text) => MONTHS_BY_NUMBER.flatMap((re) => [...text.matchAll(re)].flatMap((m) => m.slice(1).filter(Boolean)));

// languages written in their own letters: any of those left in a translation into another language is a word not translated
const SOURCE_SCRIPTS = [
  { re: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu, targets: /^(zh|ja)/ },
  { re: /\p{Script=Hangul}+/gu, targets: /^ko/ },
  { re: /\p{Script=Cyrillic}+/gu, targets: /^(ru|uk|bg|sr|mk|be|kk|ky|mn|tg)/ },
  { re: /\p{Script=Thai}+/gu, targets: /^th/ },
  { re: /\p{Script=Arabic}+/gu, targets: /^(ar|fa|ur|ps|sd|ckb|ug)/ },
  { re: /\p{Script=Devanagari}+/gu, targets: /^(hi|mr|ne|sa|mai)/ }
];
const VI_LETTER = new RegExp(VI_DIAC_G.source, 'i');
// a quoted, bracketed or italic passage: deliberate when it is mostly the source language (an example, the original of a term)
const SET_ASIDE = /"[^"\n]{1,300}"|“[^”]{1,300}”|‘[^’\n]{1,300}’|«[^»]{1,300}»|「[^」]{1,300}」|\([^()]{1,300}\)|（[^（）]{1,300}）|\[[^[\]]{1,300}\]|\*[^*\n]{1,300}\*/g;

/**
 * Single words of the source language left inside an otherwise translated sentence ("a good friend of tôi"). Personal and
 * place names (capitalised) are not counted, nor are whole examples quoted in the source language.
 */
export function leftoverSourceWords(source, translated, targetLang) {
  const tl = String(targetLang || '').split('-')[0];
  const src = String(source || '').normalize('NFC');
  const dst = String(translated || '').normalize('NFC').replace(PLACEHOLDER, ' ').replace(/\$[^$\n]*\$/g, ' ');
  if (!tl || !src || !dst) return [];
  const isSourceWord = [];
  if (tl !== 'vi' && VI_LETTER.test(src)) {
    const words = new Set((src.toLowerCase().match(/\p{L}+/gu) || []).filter((w) => w.length >= 2 && VI_LETTER.test(w)));
    // lower-case only: "Nguyễn", "Hà Nội" are names and keep their marks
    isSourceWord.push({ find: (t) => (t.match(/(?<![\p{L}\p{M}])\p{Ll}{2,}(?![\p{L}\p{M}])/gu) || []).filter((w) => words.has(w)), mostly: (w) => VI_LETTER.test(w) });
  }
  for (const { re, targets } of SOURCE_SCRIPTS) {
    if (targets.test(tl) || (src.match(re) || []).join('').length < 4) continue;
    const one = new RegExp(re.source, 'u');
    isSourceWord.push({ find: (t) => t.match(re) || [], mostly: (w) => one.test(w) });
  }
  const found = new Set();
  for (const { find, mostly } of isSourceWord) {
    const text = dst.replace(SET_ASIDE, (span) => {
      const words = span.match(/[\p{L}\p{M}]+/gu) || [];
      return words.length && words.filter(mostly).length / words.length >= 0.5 ? ' ' : span;
    });
    for (const w of find(text)) found.add(w);
  }
  return [...found].slice(0, 6);
}

// marks of a reference list entry: a year, a DOI or web address, "et al.", volume (issue) and page numbers, authors with initials
const BIB_MARK_RE = /(?<!\d)(?:19|20)\d{2}[a-z]?(?!\d)|\b10\.\d{4,9}\/|\b(?:doi|DOI)\b|https?:\/\/|\bwww\.|\bet al\b|\b(?:vol|pp|ed|eds)\.|\[(?:CrossRef|PubMed|Google Scholar)\]|[\d)]\s*[,:;]\s*\d+\s*[–-]\s*\d{2,}|^\p{Lu}[\p{L}'’-]+,(?:\s+\p{Lu}[\p{L}'’.-]*){1,8}\.|\d\s?\(\d+(?:\s?[–-]\s?\d+)?\)\s*[,:]|(?:\p{Lu}\.\s*){1,3}\p{Lu}\p{Ll}|\p{Lu}\p{Ll}+,\s*\p{Lu}\./u;
// how an entry opens: "Surname, A." or two authors the Vancouver way, "Surname AB, Other CD"
const ENTRY_START = /^(?:\[\d{1,3}\]\s*|\d{1,3}\.\s+)?\p{Lu}[\p{L}'’-]+(?:,\s*\p{Lu}\.|\s+\p{Lu}{1,3},\s*\p{Lu}[\p{L}'’-]+\s+\p{Lu}{1,3}(?!\p{L}))/u;
// words a title rarely holds several of, sentences do
const SENTENCE_WORDS = /(?<![\p{L}])(?:is|are|was|were|be|been|has|have|had|we|our|this|these|which|can|will|would|should)(?![\p{L}])/giu;

/**
 * An entry of the paper's reference list: kept as printed, the way academic writing does. The layout engine calls every block
 * of that section a "reference", also what follows the list when it does not see it end (acknowledgements, a licence, the
 * next article of a proceedings): those read like sentences, or are long with no mark of an entry, and are translated.
 */
export function isReferenceEntry(b) {
  if (b?.type !== 'reference' || typeof b.source !== 'string') return false;
  const s = b.source.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  // a short piece, cut by a column or a page, holds no sentence to judge; authors first: an entry whatever its title says
  if (s.length <= 120 || ENTRY_START.test(s)) return true;
  const verbs = (s.match(SENTENCE_WORDS) || []).length;
  if (verbs >= 3 && verbs >= s.split(' ').length * 0.03) return false;
  return Boolean(b.refNumber) || BIB_MARK_RE.test(s);
}

const CJK_CHARS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/**
 * A translation many times longer than its source: the model wrote other items into a short one (a fragment such as
 * "of mine"), or made text up. Such an answer is never kept: on the page it runs far out of its box, over everything else.
 */
export function isRunawayTranslation(source, translated) {
  if (typeof source !== 'string' || typeof translated !== 'string') return false;
  const tight = (s) => s.replace(/\s+/g, ' ').trim();
  const src = tight(source);
  // a CJK character is worth about a word, so it counts four times
  return tight(translated).length > 60 + 4 * (src.length + 3 * (src.match(CJK_CHARS) || []).length);
}

const listed = (chars) => [...new Set(chars)].slice(0, 8).join(', ');

// Chinese written in the other form's characters. A character the source itself holds (a name, a quoted title) is left alone.
function wrongHanForm(src, dst, targetLang) {
  if (!/^zh\b/i.test(targetLang || '')) return null;
  const traditional = /^zh-(TW|HK|Hant)\b/i.test(targetLang);
  const other = traditional ? SIMPLIFIED_ONLY : TRADITIONAL_ONLY;
  const found = [...dst].filter((ch) => other.has(ch) && !src.includes(ch));
  if (!found.length) return null;
  return {
    kind: 'hanform',
    level: 'error',
    msg: `write every character in ${traditional ? 'Traditional' : 'Simplified'} Chinese: ${listed(found)} belong to the ${traditional ? 'Simplified' : 'Traditional'} form`
  };
}

// scripts that do not glue Latin letters into the middle of a word
const INSIDE_WORD = {
  th: /(?<=\p{Script=Thai})[a-z]{1,2}(?=\p{Script=Thai})/gu,
  hi: /(?<=\p{Script=Devanagari})[A-Za-z]{1,2}(?=\p{Script=Devanagari})/gu,
  ar: /(?<=\p{Script=Arabic})[A-Za-z]{1,2}(?=\p{Script=Arabic})/gu
};

/** Characters a model sometimes drops into a word, which no correct sentence holds. */
function garbledText(src, dst, targetLang) {
  const tl = String(targetLang || '').split('-')[0];
  const out = [];
  const words = new Set(src.match(/[A-Za-z]+/g) || []);
  // a mark that sits on nothing (after a space or a full stop), or the same mark twice on one letter
  const orphan = /(?:^|[\s\p{P}])(?![\uFE00-\uFE0F])\p{M}|(\p{Mn})\1/u;
  const mark = dst.match(orphan);
  if (mark && !orphan.test(src)) out.push('a stray or doubled vowel / accent mark');
  if (INSIDE_WORD[tl]) {
    const inside = (dst.match(INSIDE_WORD[tl]) || []).filter((w) => !words.has(w));
    // Hindi, Thai and Arabic: a lone capital letter the source never had ("ऑड N अनुपात")
    const alone = (dst.match(/(?<![^\s])[A-Z](?![^\s])/g) || []).filter((w) => !words.has(w));
    if (inside.length || alone.length) out.push(`the Latin letter(s) ${listed([...inside, ...alone])} in the middle of the text`);
  }
  // a scrap typed after the closing danda ("…है।ब्"); not when the source itself breaks off in mid-sentence
  if (tl === 'hi' && /[।॥]\s*[\p{L}\p{M}]{1,3}$/u.test(dst.trim()) && /[.!?][)\]"'”’]*\s*$/.test(src) && !/[।॥]/.test(src)) out.push('a stray fragment after the last full stop');
  if (tl === 'ru') {
    // one or two Latin letters in a longer Russian word (often look-alikes: "логистическoй"); "tп" is a variable
    const mixed = (dst.match(/\p{L}+/gu) || []).filter((w) => {
      const latin = (w.match(/[A-Za-z]/g) || []).length;
      return latin > 0 && latin <= 2 && (w.match(/\p{Script=Cyrillic}/gu) || []).length > latin && !src.includes(w);
    });
    if (mixed.length) out.push(`Latin letters inside Russian words: ${listed(mixed)}`);
  }
  return out.length ? { kind: 'garbled', level: 'error', msg: `the text is garbled (${out.join('; ')}): rewrite those words correctly` } : null;
}

// section lead-ins ("Limitations: …") with the languages that spell the word the same way
const LEAD_INS = {
  abstract: ['de', 'it', 'pt', 'nl'], introduction: ['fr'], background: [], objective: [], objectives: [], aim: [], aims: [], purpose: [],
  methods: [], results: [], findings: [], discussion: ['fr'], conclusion: ['fr'], conclusions: ['fr'], limitations: ['fr'], keywords: [],
  participants: ['fr'], implications: ['fr'], significance: [], summary: [], funding: ['nl']
};

// the label that opens a caption
const CAPTION_LABEL = /^[\s*_#>•-]*(Figure|Table)\s*\d/;

/** An English lead-in or caption label left as it was in an otherwise translated block. */
function untranslatedLeadIn(src, dst, targetLang) {
  const tl = String(targetLang || '').split('-')[0];
  if (tl === 'en') return null;
  const kept = Object.entries(LEAD_INS)
    .filter(([word, same]) => !same.includes(tl) && new RegExp(`(?<![\\p{L}])${word}\\s*[:：]`, 'iu').test(src))
    .filter(([word]) => new RegExp(`(?<![\\p{L}])${word}\\s*[:：]`, 'iu').test(dst))
    .map(([word]) => word[0].toUpperCase() + word.slice(1));
  // French writes "Figure" and "Table" too
  const label = src.match(CAPTION_LABEL)?.[1];
  if (label && tl !== 'fr' && dst.match(CAPTION_LABEL)?.[1] === label) kept.push(label);
  return kept.length ? { kind: 'leadin', level: 'error', msg: `translate the lead-in title or caption label too: "${kept.join('", "')}" is still in English` } : null;
}

// "not all of them did" must not read as "none of them did": in these languages the plain "all … not" says just that
const ALL_NOT = {
  ko: { bad: /(?:모든|전원|전부)[^.]{0,60}(?:않|못)/, good: /아니|아닌|일부/, say: '"…한 것은 아니다" or "일부 …은(는) …하지 않았다"' },
  ja: { bad: /(?:すべて|全て|全員|全参加者)[^。]{0,60}(?:なかった|ない|ません|ず)/, good: /わけでは|とは限|一部|ではな/, say: '"…したわけではない" or "一部の…は…しなかった"' },
  zh: { bad: /(?<![并並非不是])(?:所有|全部|全体|全體)[^。]{0,40}(?:没有|沒有|未|不)/, good: /部分|一些|有些/, say: '"并非所有…都…" or "部分…未…"' },
  hi: { bad: /(?:सभी|सारे)[^।]{0,80}नहीं/, good: /ऐसा नहीं|कुछ/, say: '"कुछ … ने … नहीं …"' },
  tr: { bad: /(?:tamamı|tümü|hepsi|bütün|tüm)[^.]{0,80}?(?:ma|me)(?:mış|miş|dı|di|du|dü|yacak|yecek)/i, good: /değil|bazı|kimi/i, say: '"Bazı … …mamıştır"' },
  // any tense; "Tous les patients qui n'ont pas … " is a relative clause, not the negation of "tous"
  fr: { bad: /\b(?:Tous|Toutes)\b(?:(?!\bqu)[^.]){0,120}?(?:\bne\b|\bn['’])[^.]{0,40}?\bpas\b/i, good: /pas tou(?:s|tes)/i, say: '"Les … ne … pas tous …" or "Certains … ne … pas …"' }
};

/** Meaning and wording mistakes that real translations made: a negation that now covers everyone, a wrong everyday word. */
function wrongWording(src, dst, targetLang) {
  const tl = String(targetLang || '').split('-')[0];
  const out = [];
  const rule = ALL_NOT[tl];
  if (rule && /\bnot (?:all|every(?:one)?)\b/i.test(src) && dst.split(/(?<=[。！？।؟])|(?<=[.!?])\s+/).some((part) => rule.bad.test(part) && !rule.good.test(part))) {
    out.push({ kind: 'scope', level: 'error', msg: `the source says "not all … did", which your sentence can be read as "none did". Say it the other way round, as if the source said "some … did not": ${rule.say}` });
  }
  if (tl === 'ko' && /\bsleep/i.test(src) && /(?<!\p{L})잠(?=$|[\s,.:;)]|[은는이가을를의에과와도만])/u.test(dst)) {
    out.push({ kind: 'term', level: 'error', msg: 'academic Korean writes 수면 (and 수면의 질) for "sleep", not the everyday word 잠' });
  }
  if (tl === 'ru' && /\bstudents?\b/i.test(src) && !/\bschool|pupil/i.test(src) && /ученик/i.test(dst)) {
    out.push({ kind: 'term', level: 'error', msg: '"students" of a university are «студенты»; «ученики» means school pupils' });
  }
  return out;
}

/** Returns [{kind, level:'error'|'warning', msg}] */
export function checkTranslation({ source, translated, type }, targetLang) {
  const issues = [];
  const src = String(source || '');
  const dst = String(translated || '');
  if (!src.trim() || !dst.trim()) return issues;

  // 1. Numbers present in the source must survive (extras are fine: "December" -> "tháng 12").
  const have = new Map();
  for (const n of numberTokens(dst)) have.set(n, (have.get(n) || 0) + 1);
  const lost = [];
  // (the month numbers of the source may be missing where the target writes months by name)
  const months = /^(vi|zh|ja|ko)\b/i.test(targetLang || '') ? [] : monthNumbers(src);
  for (const n of numberTokens(src)) {
    const c = have.get(n) || 0;
    if (c > 0) have.set(n, c - 1);
    else if (months.includes(n)) months.splice(months.indexOf(n), 1);
    else lost.push(n);
  }
  if (lost.length) issues.push({ kind: 'numbers', level: 'error', msg: `these numbers from the source are missing or altered: ${[...new Set(lost)].slice(0, 6).join(', ')}` });

  // 2. Non-ASCII digits when the source only uses ASCII digits.
  if (NON_ASCII_DIGITS.test(dst) && !NON_ASCII_DIGITS.test(src) && !/^(ar|fa|ur|ps|sd|ckb|ug|hi|mr|ne|bn|as|mai)/.test(targetLang)) {
    issues.push({ kind: 'digits', level: 'error', msg: 'use ASCII digits 0-9 as in the source' });
  }

  // 2b. Unicode math letters (𝑁 𝑝 𝑡 𝑑 …) must not be flattened into plain Latin letters.
  const MATH_ALNUM = /[\u{1D400}-\u{1D7FF}]/gu;
  const mathSrc = (src.match(MATH_ALNUM) || []).length;
  if (mathSrc > 0 && (dst.match(MATH_ALNUM) || []).length < mathSrc) {
    issues.push({ kind: 'mathletters', level: 'error', msg: 'keep the Unicode mathematical letters (such as 𝑁, 𝑝, 𝑡, 𝑑, 𝑇) exactly as in the source; do not replace them with plain letters' });
  }

  // 3. Placeholders (when the text still contains them).
  const ps = (src.match(PLACEHOLDER) || []).sort().join('|');
  const pd = (dst.match(PLACEHOLDER) || []).sort().join('|');
  if (ps && ps !== pd) issues.push({ kind: 'placeholders', level: 'error', msg: 'every ⟦...⟧ placeholder must be kept exactly once' });

  // 4. Length ratio (prose only, warning).
  const d = LANG_STYLE[targetLang] || LANG_STYLE[String(targetLang || '').split('-')[0]];
  const cleanSrc = src.replace(PLACEHOLDER, ' ').trim();
  const cleanDst = dst.replace(PLACEHOLDER, ' ').trim();
  if (isRunawayTranslation(cleanSrc, cleanDst)) {
    issues.push({ kind: 'length', level: 'error', msg: 'translation is far longer than the source: translate only this item, never the text of other items' });
  } else if (d?.ratio && cleanSrc.length >= 60 && (!type || /paragraph|bullet|abstract/i.test(type))) {
    const r = cleanDst.length / cleanSrc.length;
    if (r < d.ratio[0] * 0.6) issues.push({ kind: 'length', level: 'error', msg: `translation is far too short (ratio ${r.toFixed(2)}); do not omit any sentence` });
    else if (r > d.ratio[1] * 1.8) issues.push({ kind: 'length', level: 'error', msg: `translation is far too long (ratio ${r.toFixed(2)}); do not add commentary` });
    else if (r < d.ratio[0] || r > d.ratio[1]) issues.push({ kind: 'length', level: 'warning', msg: `length ratio ${r.toFixed(2)} outside [${d.ratio[0]}, ${d.ratio[1]}]` });
  }
  // 5. A Vietnamese source that still shows Vietnamese words in the translation was only partly translated
  if (String(targetLang || '').split('-')[0] !== 'vi' && (!type || !/reference/i.test(type))) {
    const viCount = (s) => (s.match(VI_DIAC_G) || []).length;
    const letters = (s) => (s.match(/\p{L}/gu) || []).length;
    const sl = letters(cleanSrc) || 1;
    const dl = letters(cleanDst) || 1;
    if (viCount(cleanSrc) / sl > 0.03 && viCount(cleanDst) >= 6 && viCount(cleanDst) / dl > 0.05) {
      issues.push({ kind: 'untranslated', level: 'error', msg: 'part of the text is still in Vietnamese: translate every sentence into the target language (only personal names may keep their diacritics)' });
    }
  }
  // 6. A stray source word left inside the sentence
  if (!type || !/reference/i.test(type)) {
    const left = leftoverSourceWords(cleanSrc, cleanDst, targetLang);
    if (left.length) {
      issues.push({ kind: 'leftover', level: 'error', msg: `these source-language words are still in the translation: ${left.map((w) => `"${w}"`).join(', ')}. Translate them (keep a word only if it is a name, or a quoted example that the source presents as such)` });
    }
  }
  // 7. Characters, lead-ins and wording no finished translation holds (a reference entry is printed as it was)
  if (!type || !/reference/i.test(type)) {
    for (const issue of [wrongHanForm(src, dst, targetLang), garbledText(src, dst, targetLang), untranslatedLeadIn(cleanSrc, cleanDst, targetLang), ...wrongWording(cleanSrc, cleanDst, targetLang)]) {
      if (issue) issues.push(issue);
    }
  }
  issues.push(...checkGrammar(src, dst, targetLang));
  return issues;
}

/** Rule-based grammar / register checks on the translation (no external service). */
function checkGrammar(src, dst, targetLang) {
  const out = [];
  const tl = String(targetLang || '').split('-')[0];
  const clean = dst.replace(PLACEHOLDER, 'X').replace(/\$[^$]*\$/g, 'X');
  if (tl === 'vi') {
    const m = clean.match(VI_COLLOQUIAL);
    if (m && !new RegExp('\\b' + m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(src)) {
      out.push({ kind: 'register', level: 'error', msg: `remove the colloquial word "${m[1]}": use formal academic Vietnamese (no particles such as nhé/nè/ạ, no "mình", no "các bạn")` });
    }
    // a classic false friend: "engagement" (learner involvement) is "sự tham gia / gắn kết", never "đính hôn" (betrothal)
    if (/đính hôn/i.test(clean) && /engage/i.test(src) && !/\b(?:engaged to|fianc|wedding|marriage|marry|married)\b/i.test(src)) {
      out.push({ kind: 'falsefriend', level: 'error', msg: '"engagement" here means involvement / participation: translate it as "sự tham gia" or "mức độ gắn kết", not "đính hôn"' });
    }
    const r = clean.match(VI_REPEAT);
    if (r) out.push({ kind: 'repeat', level: 'error', msg: `the word "${r[1]}" is repeated twice in a row: fix the grammar` });
    if (/\s[,.;:!?]/.test(clean.replace(/\d\s[.,]\s?\d/g, '')) && !/\.\.\./.test(clean)) {
      out.push({ kind: 'spacing', level: 'warning', msg: 'stray space before punctuation' });
    }
  }
  if (tl === 'en') {
    const r = clean.match(EN_REPEAT);
    if (r && !new RegExp('\\b' + r[1] + '\\s+' + r[1] + '\\b', 'i').test(src)) {
      out.push({ kind: 'repeat', level: 'error', msg: `the word "${r[1]}" is repeated twice in a row: fix the grammar` });
    }
    const an = clean.match(/\b(a)\s+([aeiou]\w+)/i);
    if (an && !/^(un|uni|use|usu|eu|one|once|ubiq|ufo|ur)/i.test(an[2])) out.push({ kind: 'article', level: 'warning', msg: `"a ${an[2]}" should be "an ${an[2]}"` });
  }
  // a negation of the source must survive (dropping "not" flips the meaning of a scientific claim)
  if (src.length < 500 && EN_NEGATION_SRC.test(src)) {
    if (tl === 'vi' && !VI_NEGATION.test(dst) && /[ăâđêôơưáàảãạ]/i.test(dst)) {
      out.push({ kind: 'negation', level: 'error', msg: 'the source contains a negation (not / cannot / never ...) that is missing from the translation: do not drop or flip it' });
    }
  }
  return out;
}

/**
 * The failing blocks to ask for again, when only so many can be afforded: lost numbers, lost text and the like first, then
 * wrong characters or an untranslated lead-in, then stray source words.
 */
export function pickRepairs(bad, limit = 60) {
  const rank = (x) => (x.minor ? 2 : x.cosmetic ? 1 : 0);
  return bad.length <= limit ? bad : [...bad].sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}

/** How pickRepairs ranks a failing block. */
export const repairRank = (issues) => ({
  minor: issues.every((i) => i.kind === 'leftover'),
  cosmetic: issues.every((i) => ['leftover', 'hanform', 'garbled', 'leadin', 'term'].includes(i.kind))
});

export const blockingIssues = (issues) => issues.filter((i) => i.level === 'error');
export const issueNote = (issues) => blockingIssues(issues).map((i) => i.msg).join('; ');
