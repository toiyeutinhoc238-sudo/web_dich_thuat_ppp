/**
 * Vietnamese grammar and wording that a plain translation engine (the browser's Translator, Google gtx) gets wrong. No free grammar
 * checker covers Vietnamese (LanguageTool's language list and Harper, checked 2026-12, leave it out), so the rules live
 * here, one per mistake seen in real output. The model path gets its grammar rules in the prompt (translation-checks.mjs).
 *
 * "We": "chúng tôi" leaves the reader out, "chúng ta" takes the reader in (en.wiktionary, both entries). The engines
 * write "Chúng ta ước tính …" for the authors' "We estimate …".
 */
const AUTHORS_VERB =
  /\bwe\s+(?:(?:also|then|first|further|here|now|next|thus|hence|therefore|finally|have|had|will|can|\w+ly)\s+)*(?:propose|present|introduce|develop|design|buil[dt]|implement|investigate|stud(?:y|ied)|examine|explore|analy[sz]e|evaluate|assess|measure|estimate|compare|conduct|perform|carr(?:y|ied) out|report|show|demonstrate|find|found|observe|argue|conclude|hypothesi[sz]e|define|derive|describe|discuss|use|appl(?:y|ied)|employ|adopt|collect|select|recruit|train|test|validate|address|aim|focus|review|summari[sz]e|extend|improve|construct|formulate|model|prove|release|provide|identif(?:y|ied)|obtain|record|interview|survey|attribute|state|seek|suggest|solve|simulate|compute|calculate)(?:s|d|ed)?\b/i;
const AUTHORS_NOUN =
  /\bour\s+(?:(?:proposed|main|key|own|new|novel|experimental|preliminary|empirical|first|current|previous|mathematical|numerical|theoretical|computational|statistical|qualitative|quantitative|present)\s+)*(?:approach(?:es)?|methods?|methodology|models?|framework|study|studies|work|results?|findings?|analys[ei]s|experiments?|system|algorithm|data(?:sets?)?|knowledge|contributions?|paper|research|survey|proposal|network|architecture|technique|pipeline|samples?|hypothes[ei]s|implementation|code|goal|aim|objective|evaluation|observations?|estimates?|measurements?)\b(?!\s+(?:life|place))/i;
// "our lives", "our society": everyone's, the reader included
const EVERYONES =
  /\bour\s+(?:(?:daily|everyday|own)\s+)?(?:lives|life|society|societies|world|planet|bod(?:y|ies)|health|children|environment|culture|history|language|future)\b|\bwe\s+(?:all|humans)\b/i;

// a paragraph about these metrics: it names both, or the F1 score
const METRICS = /(?=[\s\S]*\bprecision\b)(?=[\s\S]*\brecall\b)|\bF1[- ]?(?:score|measure)\b/i;
const RECALL_VERB = /\b(?:we|to|can|may|us|you|i)\s+recall\b|\brecall\s+(?:that|from|the|how)\b/i;

/**
 * Metric names, put right after the engine has done the sentence, so that its word order stays: "recall" came out as
 * "thu hồi" (taking a product back) and "precision" as "độ chính xác", which is what "accuracy" is called.
 */
export function metricWords(translated, source, paragraph = source) {
  let out = String(translated || '');
  const from = String(source || '');
  if (!METRICS.test(String(paragraph || ''))) return out;
  const like = (hit, word) => (/^\p{Lu}/u.test(hit) ? word[0].toUpperCase() + word.slice(1) : word);
  if (/\brecall\b/i.test(from) && !RECALL_VERB.test(from)) {
    out = out.replace(/(?:(?:tỷ lệ|tỉ lệ|khả năng|việc|sự|mức) )?(?<!\p{L})(?:thu hồi|nhớ lại|gọi lại|triệu hồi)(?!\p{L})/giu, (m) => like(m, 'độ phủ'));
  }
  if (/\bprecision\b/i.test(from) && !/\baccurac/i.test(from)) out = out.replace(/độ chính xác/giu, (m) => like(m, 'độ chuẩn xác'));
  return out;
}

/** Both fixes, for one sentence or block: `source` is what was translated, `paragraph` the block it came from. */
export function polishVietnamese(translated, source, paragraph = source) {
  return metricWords(authorsWe(translated, source), source, paragraph);
}

/** The translation with "chúng ta" turned into "chúng tôi" where the source speaks of the authors. */
export function authorsWe(translated, source) {
  const text = String(translated || '');
  const from = String(source || '');
  if (!/chúng ta/i.test(text) || /\blet(?:['’]s|\s+us)\b/i.test(from)) return text;
  if (!AUTHORS_VERB.test(from) && !AUTHORS_NOUN.test(from)) return text;
  // with an everyone's "we" beside the authors', only the subject that opens a sentence is certainly theirs
  if (EVERYONES.test(from)) return text.replace(/(^|[.!?]\s+)Chúng ta(?!\p{L})/gu, '$1Chúng tôi');
  return text.replace(/(?<!\p{L})([Cc])húng ta(?!\p{L})/gu, '$1húng tôi');
}
