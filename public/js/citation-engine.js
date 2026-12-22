/**
 * Academic Citation Engine (CSL-JSON / BibTeX / APA 7th / IEEE / Chicago / Vancouver + Inline [n] Reference Index)
 * Inspired by citation-js/citation-js & Semantic Scholar interactive citation previews.
 */

/**
 * Expand bracketed citation strings such as "[1]", "[1, 3]", "[12–15]", "[2, 5-7]" into individual number strings.
 */
export function expandCitationNumbers(rawText) {
  const s = String(rawText || '').replace(/^\[|\]$/g, '').trim();
  const out = [];
  const seen = new Set();
  for (const part of s.split(/[,;]+/)) {
    const clean = part.trim();
    const range = clean.match(/^(\d{1,3})\s*[–—-]\s*(\d{1,3})$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (a > 0 && b >= a && b - a <= 25) {
        for (let n = a; n <= b; n++) {
          const k = String(n);
          if (!seen.has(k)) {
            seen.add(k);
            out.push(k);
          }
        }
      }
      continue;
    }
    const single = clean.match(/^(\d{1,3})$/);
    if (single && !seen.has(single[1])) {
      seen.add(single[1]);
      out.push(single[1]);
    }
  }
  return out;
}

/**
 * Index all reference blocks in a document by reference number ("1", "2", ...).
 */
export function buildReferenceIndex(doc) {
  const map = new Map();
  const list = [];
  for (const b of doc?.blocks || []) {
    if (b.type !== 'reference') continue;
    const rawText = String(b.source || b.translated || '').trim();
    const translatedText = String(b.translated || b.source || '').trim();
    let num = '';
    if (b.refNumber) {
      const m = String(b.refNumber).match(/\d{1,3}/);
      if (m) num = m[0];
    }
    if (!num) {
      const m = rawText.match(/^(?:\[(\d{1,3})\]|(\d{1,3})\.)\s+/);
      if (m) num = m[1] || m[2];
    }
    const entry = {
      num,
      blockId: b.id,
      page: b.pdfLayout?.page || null,
      source: rawText,
      translated: translatedText
    };
    list.push(entry);
    if (num && !map.has(num)) map.set(num, entry);
  }
  return { byNum: map, list };
}

/**
 * Extract structured bibliographic metadata (CSL-JSON style) from the active document blocks & sourceMeta.
 */
export function extractDocumentCitationMeta(doc) {
  const blocks = Array.isArray(doc?.blocks) ? doc.blocks : [];
  const allTopText = blocks
    .slice(0, 18)
    .map((b) => (typeof b.source === 'string' ? b.source : ''))
    .join('\n');

  const titleBlock = blocks.find((b) => b.type === 'title');
  const title = String(titleBlock?.source || doc?.title || 'Untitled Academic Paper').replace(/\s+/g, ' ').trim();

  const authorBlock = blocks.find((b) => b.type === 'authors');
  const rawAuthors = String(authorBlock?.source || '')
    .replace(/[✉*†‡\d¹²³⁴⁵⁶⁷⁸⁹]+/g, '')
    .replace(/\s*·\s*/g, ', ')
    .replace(/\s+and\s+/gi, ', ')
    .split(/[,;]+/)
    .map((a) => a.trim())
    .filter((a) => a.length >= 3 && !/@/.test(a));

  const doiMatch = (doc?.sourceMeta?.citationId + '\n' + allTopText).match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/);
  const doi = doiMatch ? doiMatch[1].replace(/[.,;)]+$/, '') : '';

  const arxivMatch = (doc?.sourceMeta?.citationId + '\n' + allTopText).match(/arXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)/i);
  const arxiv = arxivMatch ? arxivMatch[1] : '';

  const yearMatch = (allTopText + '\n' + (doc?.sourceMeta?.fileName || '')).match(/\b(199\d|20[0-3]\d)\b/);
  const year = yearMatch ? yearMatch[1] : String(new Date().getFullYear());

  const masthead = blocks.find((b) => b.type === 'masthead');
  const journalLine = String(masthead?.source || '').split('\n')[0]?.trim() || '';
  const journal = journalLine && !/^(ISSN|DOI|http)/i.test(journalLine) ? journalLine : (arxiv ? `arXiv preprint arXiv:${arxiv}` : '');

  return {
    title,
    authors: rawAuthors.length ? rawAuthors : ['Unknown Author'],
    year,
    journal,
    volume: '',
    issue: '',
    pages: '',
    doi,
    arxiv
  };
}

/**
 * Optionally enrich citation metadata from Crossref API when a DOI is present (fast 4s timeout, never throws).
 */
export async function enrichCitationFromCrossref(meta) {
  if (!meta?.doi) return meta;
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 4000) : null;
  try {
    const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(meta.doi)}`, {
      headers: { Accept: 'application/json' },
      ...(ctl ? { signal: ctl.signal } : {})
    });
    if (!res.ok) return meta;
    const j = await res.json();
    const msg = j?.message;
    if (!msg) return meta;
    const authors = Array.isArray(msg.author) && msg.author.length
      ? msg.author.map((a) => [a.given, a.family].filter(Boolean).join(' ').trim()).filter(Boolean)
      : meta.authors;
    const year =
      msg.published?.['date-parts']?.[0]?.[0] ||
      msg.issued?.['date-parts']?.[0]?.[0] ||
      meta.year;
    return {
      ...meta,
      title: (Array.isArray(msg.title) && msg.title[0]) || meta.title,
      authors,
      year: String(year),
      journal: (Array.isArray(msg['container-title']) && msg['container-title'][0]) || meta.journal,
      volume: String(msg.volume || meta.volume || ''),
      issue: String(msg.issue || meta.issue || ''),
      pages: String(msg.page || meta.pages || '')
    };
  } catch {
    return meta;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function splitName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { family: parts[0] || 'Author', given: '' };
  return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') };
}

function initials(given) {
  return String(given || '')
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => `${p[0].toUpperCase()}.`)
    .join(' ');
}

function formatApaAuthors(authors) {
  const formatted = authors.map((a) => {
    const { family, given } = splitName(a);
    return given ? `${family}, ${initials(given)}` : family;
  });
  if (formatted.length === 1) return formatted[0];
  if (formatted.length <= 20) return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`;
  return `${formatted.slice(0, 19).join(', ')}, ... ${formatted[formatted.length - 1]}`;
}

function formatIeeeAuthors(authors) {
  const formatted = authors.map((a) => {
    const { family, given } = splitName(a);
    return given ? `${initials(given)} ${family}` : family;
  });
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(', ')}, and ${formatted[formatted.length - 1]}`;
}

function formatVancouverAuthors(authors) {
  const formatted = authors.slice(0, 6).map((a) => {
    const { family, given } = splitName(a);
    const ini = String(given || '').split(/[\s-]+/).filter(Boolean).map((p) => p[0].toUpperCase()).join('');
    return ini ? `${family} ${ini}` : family;
  });
  return authors.length > 6 ? `${formatted.join(', ')}, et al.` : formatted.join(', ');
}

/**
 * Format bibliographic metadata into APA 7th, IEEE, Chicago, Vancouver, and BibTeX.
 */
export function formatAllCitations(meta) {
  const volIssue = meta.volume ? `${meta.volume}${meta.issue ? `(${meta.issue})` : ''}` : '';
  const doiUrl = meta.doi ? `https://doi.org/${meta.doi}` : '';

  const apa = [
    `${formatApaAuthors(meta.authors)} (${meta.year}).`,
    `${meta.title}.`,
    meta.journal ? `${meta.journal}${volIssue ? `, ${volIssue}` : ''}${meta.pages ? `, ${meta.pages}` : ''}.` : '',
    doiUrl
  ].filter(Boolean).join(' ');

  const ieee = [
    `${formatIeeeAuthors(meta.authors)},`,
    `"${meta.title},"`,
    meta.journal ? `${meta.journal},` : '',
    meta.volume ? `vol. ${meta.volume},` : '',
    meta.issue ? `no. ${meta.issue},` : '',
    meta.pages ? `pp. ${meta.pages},` : '',
    `${meta.year}.`,
    meta.doi ? `doi: ${meta.doi}.` : ''
  ].filter(Boolean).join(' ');

  const chicago = [
    `${formatApaAuthors(meta.authors).replace(', & ', ', and ')}.`,
    `"${meta.title}."`,
    meta.journal ? `${meta.journal}${meta.volume ? ` ${meta.volume}` : ''}${meta.issue ? `, no. ${meta.issue}` : ''}` : '',
    `(${meta.year})${meta.pages ? `: ${meta.pages}` : ''}.`,
    doiUrl
  ].filter(Boolean).join(' ');

  const vancouver = [
    `${formatVancouverAuthors(meta.authors)}.`,
    `${meta.title}.`,
    meta.journal ? `${meta.journal}.` : '',
    `${meta.year}${volIssue ? `;${volIssue}` : ''}${meta.pages ? `:${meta.pages}` : ''}.`,
    meta.doi ? `doi:${meta.doi}` : ''
  ].filter(Boolean).join(' ');

  const firstFamily = splitName(meta.authors[0]).family.toLowerCase().replace(/[^a-z0-9]/g, '') || 'author';
  const firstWord = meta.title.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).find((w) => w.length > 3) || 'paper';
  const citeKey = `${firstFamily}${meta.year}${firstWord}`;
  const bibLines = [
    `@article{${citeKey},`,
    `  title = {${meta.title}},`,
    `  author = {${meta.authors.join(' and ')}},`,
    meta.journal ? `  journal = {${meta.journal}},` : '',
    `  year = {${meta.year}},`,
    meta.volume ? `  volume = {${meta.volume}},` : '',
    meta.issue ? `  number = {${meta.issue}},` : '',
    meta.pages ? `  pages = {${meta.pages}},` : '',
    meta.doi ? `  doi = {${meta.doi}},` : '',
    meta.arxiv ? `  eprint = {${meta.arxiv}},` : '',
    `}`
  ].filter(Boolean);

  return { apa, ieee, chicago, vancouver, bibtex: bibLines.join('\n') };
}
