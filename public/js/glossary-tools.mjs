/**
 * Glossary helpers shared by the browser and the Node server.
 *
 *  1. glossaryForText   — only the glossary entries whose source term occurs in the text being translated go into a request
 *                         (fewer tokens, and the model follows a short, relevant list much better than a long one).
 *  2. Document-wide proper-name pass — one extra model call per document reads the whole text and fixes how every person,
 *                         place and organization is written in the target language, so each chunk (translated in separate
 *                         requests) uses the same spelling. Names that sit in blocks that are NOT translated (author lines,
 *                         journal mastheads) are locked to their original spelling so the body never disagrees with them.
 */

/** lower case, no accents, every run of non-letters/digits becomes one space; padded so whole-word tests are simple */
export function normForMatch(s) {
  const t = String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return ` ${t} `;
}

/**
 * Entries of `glossary` whose source term appears in `text`. Matching ignores case, accents and punctuation, needs a word start
 * and allows a longer ending (plural, inflection). A short glossary (<= keepAllBelow) is sent whole: filtering saves nothing there.
 */
export function glossaryForText(glossary, text, { keepAllBelow = 12 } = {}) {
  const list = (glossary || []).filter((g) => g && g.source);
  if (list.length <= keepAllBelow) return list;
  const hay = normForMatch(text);
  return list.filter((g) => {
    const needle = normForMatch(g.source).trimEnd();
    return needle.trim() && hay.includes(needle);
  });
}

/* ------------------------------------------------------------------ proper-name pass */

const SAMPLE_CAP = 26000;
const SKIP_FOR_NAMES = new Set(['reference', 'math', 'figure', 'table', 'footnote']);

/** Text the model reads: titles/headings first, then the prose in document order, up to a size cap (references are left out). */
export function pickNameSample(blocks, cap = SAMPLE_CAP) {
  const texts = (blocks || [])
    .filter((b) => typeof b.source === 'string' && b.source.trim() && !SKIP_FOR_NAMES.has(b.type))
    .map((b) => ({ head: b.type === 'title' || b.type === 'heading', t: b.source.replace(/\s+/g, ' ').trim() }));
  const total = texts.reduce((n, x) => n + x.t.length + 1, 0);
  if (total <= cap) return texts.map((x) => x.t).join('\n');
  // too long: keep every heading, then every k-th paragraph so the whole document is represented
  const heads = texts.filter((x) => x.head);
  const body = texts.filter((x) => !x.head);
  let budget = cap - heads.reduce((n, x) => n + x.t.length + 1, 0);
  const keep = new Set();
  const step = Math.max(1, Math.ceil(body.reduce((n, x) => n + x.t.length + 1, 0) / Math.max(budget, 1)));
  for (let i = 0; i < body.length && budget > 0; i += step) {
    keep.add(i);
    budget -= body[i].t.length + 1;
  }
  return texts.filter((x) => x.head || keep.has(body.indexOf(x))).map((x) => x.t).join('\n');
}

export function buildNamesPrompt(sample, { sourceName, targetName }) {
  return [
    'You are a terminologist preparing a style sheet for a scientific paper translation.',
    `Source language: ${sourceName || 'auto-detect'}. Target language: ${targetName}.`,
    'Read the text and list the PROPER NAMES that appear in it: people (authors, researchers, historical figures), places (countries, cities, regions), organizations / institutions / universities / journals / projects, and named datasets, tests or scales.',
    'For each one give how it must be written in the target language so that it is IDENTICAL everywhere in the translation:',
    '- use the standard, officially established target-language form when one exists (country names, major cities, well-known institutions);',
    '- if the target language uses a different script, give the standard transliteration for people;',
    '- if the original spelling is normally kept, give the original spelling unchanged.',
    'Second, list the KEY TECHNICAL TERMS of the paper: domain terms and recurring multi-word phrases (not proper names) that occur at least twice in the text and must be translated the same way every time. Give the best standard target-language term for the field.',
    'Rules:',
    '- "src" must be copied exactly as written in the text; list each name / term once, in its fullest form seen in the text.',
    '- Names: do NOT list common nouns, technical terms, acronyms of methods, formulas, citations, URLs, emails, or placeholders such as ⟦…⟧.',
    '- Terms: only specific terms of the field (1 to 6 words). Skip everyday words, section words ("results", "table"), acronyms that stay unchanged, and anything that is not a term of this paper. At most 40 terms.',
    '- Do NOT invent names or terms that are not in the text. At most 80 names. If there are none, use [].',
    '- Return ONLY a JSON object: {"names":[{"src":"<name as in text>","dst":"<name in the target language>"}],"terms":[{"src":"<term as in text>","dst":"<term in the target language>"}]}',
    '',
    'TEXT:',
    sample
  ].join('\n');
}

const BAD_DST = /[⟦⟧$\\{}<>]|https?:|@/;

/**
 * Model answer -> glossary entries ({source,target,mode}).
 * Only names that really occur in the sample are accepted; names that occur in not-translated blocks (`lockedText`) are
 * pinned to their original spelling; other names whose target spelling equals the source add nothing and are dropped.
 */
export function namesToGlossary(raw, sample, lockedText = '') {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.names) ? raw.names : [];
  const terms = termsToGlossary(Array.isArray(raw?.terms) ? raw.terms : [], sample, lockedText);
  const hay = normForMatch(sample);
  const locked = normForMatch(lockedText);
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    const src = typeof x?.src === 'string' ? x.src.replace(/\s+/g, ' ').trim() : '';
    const dst = typeof x?.dst === 'string' ? x.dst.replace(/\s+/g, ' ').trim() : '';
    if (src.length < 3 || src.length > 90 || !dst || dst.length > 140 || BAD_DST.test(dst) || BAD_DST.test(src)) continue;
    const n = normForMatch(src);
    if (!n.trim() || !hay.includes(n) || seen.has(n)) continue; // not in the text: the model made it up
    seen.add(n);
    const same = normForMatch(dst) === n;
    if (locked.includes(n)) out.push({ source: src, target: src, mode: 'keep' });
    else if (!same) out.push({ source: src, target: dst, mode: 'fixed' });
    if (out.length >= 80) break;
  }
  const taken = new Set(out.map((e) => normForMatch(e.source)));
  return [...out, ...terms.filter((t) => !taken.has(normForMatch(t.source)))];
}

/** Key technical terms: only terms that really occur at least twice in the sample, and whose target differs from the source. Mode "prefer" (context still decides). */
export function termsToGlossary(arr, sample, lockedText = '') {
  const hay = normForMatch(sample);
  const locked = normForMatch(lockedText);
  const count = (n) => {
    let c = 0;
    for (let i = hay.indexOf(n); i >= 0 && c < 3; i = hay.indexOf(n, i + n.length)) c++;
    return c;
  };
  const seen = new Set();
  const out = [];
  for (const x of arr || []) {
    const src = typeof x?.src === 'string' ? x.src.replace(/\s+/g, ' ').trim() : '';
    const dst = typeof x?.dst === 'string' ? x.dst.replace(/\s+/g, ' ').trim() : '';
    if (src.length < 4 || src.length > 60 || src.split(' ').length > 6 || !dst || dst.length > 100 || BAD_DST.test(dst) || BAD_DST.test(src)) continue;
    const n = normForMatch(src);
    if (!n.trim() || seen.has(n) || normForMatch(dst) === n || locked.includes(n) || count(n) < 2) continue;
    seen.add(n);
    out.push({ source: src, target: dst, mode: 'prefer' });
    if (out.length >= 40) break;
  }
  return out;
}

/** Text of the blocks that are carried over untranslated (author lines, mastheads, identifiers). */
export function lockedBlocksText(blocks) {
  return (blocks || [])
    .filter((b) => (b.type === 'authors' || b.type === 'masthead' || b.type === 'meta') && typeof b.source === 'string')
    .map((b) => b.source)
    .join('\n');
}
