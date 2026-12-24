/**
 * The article's own title among the first blocks typed "title": journals print their name (and labels such as
 * "Original Article") in the same large type, usually above it. Used for the document name and the translation context.
 */
const JOURNAL_NAME_RE = /^(?:the\s+)?(?:journal|tạp chí|proceedings|bulletin|annals)(?![\p{L}])/iu;

/** Returns '' when no block reads like a title of four words or more (the caller keeps its own fallback). */
export function pickArticleTitle(blocks) {
  const titles = (blocks || [])
    .slice(0, 20)
    .filter((b) => b?.type === 'title' && typeof b.source === 'string')
    .map((b) => b.source.replace(/\*+/g, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.split(' ').length >= 4);
  const own = titles.filter((s) => !JOURNAL_NAME_RE.test(s));
  return (own.length ? own : titles).sort((a, b) => b.length - a.length)[0] || '';
}
