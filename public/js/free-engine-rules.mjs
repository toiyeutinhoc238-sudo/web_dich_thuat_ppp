/**
 * What the free translation engines (server, browser translator, static build) must leave as printed, and the terms they can
 * only get right once they know the subject. A machine-translation engine reads one sentence at a time: it turns the
 * journal "Parasitology" into "Ký sinh trùng học", renames universities and roads, rewrites reference entries, and renders
 * "prevalence" as "sự phổ biến". Vietnamese academic writing keeps foreign references and journal names as printed.
 */
import { pickArticleTitle } from './article-title.mjs';
import { isReferenceEntry } from './translation-checks.mjs';

const plain = (b) => String(b?.source || '').replace(/\*+/g, '').replace(/\s+/g, ' ').trim();

const JOURNAL_WORDS = /(?<![\p{L}])(?:journal|proceedings|bulletin|annals|transactions|letters|gazette|archives?|tạp chí)(?![\p{L}])/iu;
// page-1 labels that are printed like a masthead but must be translated
const PAGE_LABEL = /^(?:(?:original|research|review|short|case)\s+)?(?:article|paper|research|report|review|communication|abstract|summary|introduction|keywords?|open access)\b/i;
const CITE_LINE = /^(?:to cite (?:this|the) (?:article|paper)|(?:please )?cite this (?:article|paper)(?: as)?|how to cite(?: this (?:article|paper))?|citation)\s*[:.]?\s/i;
const PERIODICAL_LINE = /\b(?:19|20)\d{2}\b/;
const VOLUME_PAGES = /(?<![\p{L}\p{N}])\d{1,4}\s*(?:\(\s*\d{1,3}\s*\))?\s*[,:]\s*(?:e?\d{1,7}\s*[–-]\s*\d{1,7}|e\d{4,})/u;
const INSTITUTION = /(?<![\p{L}])(?:universit(?:y|é|at|ät|eit|à)|universidad(?:e)?|institut(?:e|o)?|department|faculty|school of|college|hospital|laborator(?:y|ies|io)|cent(?:re|er)|clinic|academy|ministry|research station|division of|road|street|avenue)(?![\p{L}])/iu;
const AFFILIATION_MARK = /^(?:[¹²³⁴⁵⁶⁷⁸⁹†‡]|\d{1,2}\s*(?=(?:Department|Faculty|School|Institute|Laboratory|College|Cent(?:re|er)|Division|Unit)\b))/u;
// a sentence about an institution ("This study was done at the University Hospital") is prose, not an address
const SENTENCE_VERB = /\b(?:is|are|was|were|has|have|had|been)\b/i;

/** The name of the journal, printed in title type on the first page next to (not as) the article's title. */
function isMasthead(b, article, position) {
  if (b.id === article.id || b.type !== 'title' || (b.pdfLayout?.page || 1) !== 1) return false;
  const text = plain(b);
  const words = text.split(' ').length;
  if (!text || text.length > 90 || words > 12 || PAGE_LABEL.test(text)) return false;
  if (JOURNAL_WORDS.test(text)) return true;
  // a bare name ("Parasitology", "Cell Reports"): ahead of the title and set differently from it, unlike a title cut in two
  const a = article.pdfLayout;
  const m = b.pdfLayout;
  if (words > 3 || !a?.fsPct || !m?.fsPct || !(position.get(b.id) < position.get(article.id))) return false;
  return Math.abs(a.fsPct - m.fsPct) > 0.15 * a.fsPct || a.colZone !== m.colZone;
}

const isBibliographicLine = (text) => CITE_LINE.test(text) || (text.length <= 300 && PERIODICAL_LINE.test(text) && VOLUME_PAGES.test(text) && /doi\.org|\bdoi\s*:|\bISSN\b/i.test(text));

function isAffiliation(b, text) {
  if (text.endsWith(':') || SENTENCE_VERB.test(text) || !INSTITUTION.test(text)) return false; // ':' is a label ("Corresponding author:")
  if (b.type === 'affiliation') return true;
  return b.type === 'paragraph' && (b.pdfLayout?.page || 1) === 1 && text.length <= 600 && AFFILIATION_MARK.test(text);
}

/** Ids of the blocks a free engine must hand back unchanged. `documentBlocks` gives the context when only a part is being translated. */
export function keptByFreeEngine(blocks, documentBlocks = blocks) {
  const title = pickArticleTitle(documentBlocks);
  const article = title ? documentBlocks.find((b) => b?.type === 'title' && plain(b) === title) : null;
  const position = new Map((documentBlocks || []).map((b, i) => [b?.id, i]));
  const keep = new Set();
  for (const b of blocks || []) {
    const text = plain(b);
    if (!text) continue;
    if (isReferenceEntry(b) || isBibliographicLine(text) || isAffiliation(b, text) || (article && isMasthead(b, article, position))) keep.add(b.id);
  }
  return keep;
}

const HEALTH_DOMAIN = /^(?:health-medical|biomed|pharmacy|public-health|neuroscience|nursing-dentistry|veterinary)$/;
const HEALTH_SIGNALS = [
  /\bpatients?\b/i,
  /\bdiseases?\b/i,
  /\binfect(?:ion|ions|ed|ious)\b/i,
  /\bclinical\b/i,
  /\bepidemiolog\w*/i,
  /\b(?:mortality|morbidity)\b/i,
  /\bdiagnos\w*/i,
  /\bparasit\w*/i,
  /\b(?:symptoms?|syndrome)\b/i,
  /\bvaccin\w*/i,
  /\bpathogens?\b/i,
  /\boutbreaks?\b/i
];

const EN_VI_HEALTH_TERMS = [
  ['seroprevalence', 'tỷ lệ huyết thanh dương tính'],
  ['prevalence ratio', 'tỷ số hiện mắc'],
  ['prevalence ratios', 'tỷ số hiện mắc'],
  ['prevalence rate', 'tỷ lệ hiện mắc'],
  ['prevalence rates', 'tỷ lệ hiện mắc'],
  ['prevalence', 'tỷ lệ hiện mắc'],
  ['incidence rate', 'tỷ lệ mới mắc'],
  ['incidence rates', 'tỷ lệ mới mắc'],
  ['incidence', 'tỷ lệ mới mắc']
].map(([source, target]) => ({ source, target, mode: 'fixed' }));

/**
 * Terms that depend on the subject. In a study of health or disease, "prevalence" and "incidence" are two different rates
 * (hiện mắc / mới mắc) that engines both write as "tỷ lệ mắc bệnh"; elsewhere they are ordinary words and stay free.
 */
export function subjectTerms(blocks, { sourceLang = 'en', targetLang = 'vi', domain = '', context = '' } = {}) {
  if (targetLang !== 'vi' || !/^(?:en|auto)/i.test(sourceLang || 'auto')) return [];
  if (!HEALTH_DOMAIN.test(domain || '')) {
    const text = `${context}\n${(blocks || []).map((b) => (typeof b?.source === 'string' ? b.source : '')).join('\n')}`;
    if (HEALTH_SIGNALS.filter((re) => re.test(text)).length < 3) return [];
  }
  return EN_VI_HEALTH_TERMS;
}
