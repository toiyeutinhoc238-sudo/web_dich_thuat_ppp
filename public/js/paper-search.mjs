/**
 * Paper search on OpenAlex (open, free, JSON, CORS-enabled): title, authors, year, venue, citations, abstract and the best
 * open-access PDF so a result can go straight into the translation flow. Shared by the browser and the server (`lib/lookup.js`
 * loads it too), like wikimedia.mjs. `opts.remote(params)` may answer first (the server endpoint with its shared MongoDB cache
 * and optional OPENALEX_API_KEY); without it the public API is called directly. Failures are never cached.
 */
import { cget, cset } from './lookup-cache.mjs';

const API = 'https://api.openalex.org/works';
const SELECT = [
  'id', 'doi', 'title', 'publication_year', 'cited_by_count', 'authorships', 'primary_location',
  'open_access', 'best_oa_location', 'locations', 'abstract_inverted_index', 'language', 'type', 'ids'
].join(',');

export const SORTS = {
  relevance: '',
  cited: 'cited_by_count:desc',
  newest: 'publication_date:desc'
};

/** OpenAlex ships abstracts as {word: [positions]}; put the words back in order. */
export function rebuildAbstract(inv) {
  if (!inv || typeof inv !== 'object') return '';
  const slots = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos || []) slots[p] = w;
  return slots.filter((w) => w != null).join(' ').replace(/\s+([,.;:)])/g, '$1').trim();
}

function arxivIdFrom(w) {
  const cands = [w.ids?.arxiv, ...(w.locations || []).flatMap((l) => [l.landing_page_url, l.pdf_url])];
  for (const c of cands) {
    const m = String(c || '').match(/arxiv\.org\/(?:abs|pdf)\/((?:[a-z-]+\/)?\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7})/i);
    if (m) return m[1].replace(/\.pdf$/i, '');
  }
  const d = String(w.doi || '').match(/10\.48550\/arxiv\.(.+)$/i);
  return d ? d[1] : '';
}

/** One OpenAlex work -> the small record the UI needs. */
export function normalizeWork(w) {
  const doi = String(w.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  const arxivId = arxivIdFrom(w);
  const locs = [w.best_oa_location, ...(w.locations || [])].filter(Boolean);
  let pdf = locs.map((l) => l.pdf_url).find((u) => /^https:\/\//i.test(u || '')) || '';
  if (arxivId) pdf = `https://arxiv.org/pdf/${arxivId}`;
  const landing = (w.best_oa_location?.landing_page_url || w.primary_location?.landing_page_url || (doi ? `https://doi.org/${doi}` : '')) || '';
  const names = (w.authorships || []).map((a) => a.author?.display_name).filter(Boolean);
  return {
    id: String(w.id || '').replace('https://openalex.org/', ''),
    title: String(w.title || '').replace(/<[^>]+>/g, '').trim() || '(không có tiêu đề)',
    authors: names.slice(0, 4).join(', ') + (names.length > 4 ? ` và ${names.length - 4} tác giả khác` : ''),
    year: w.publication_year || null,
    venue: w.primary_location?.source?.display_name || '',
    cited: w.cited_by_count || 0,
    type: w.type || '',
    lang: w.language || '',
    abstract: rebuildAbstract(w.abstract_inverted_index),
    doi,
    arxivId,
    pdf,
    isOa: Boolean(w.open_access?.is_oa || pdf),
    url: landing
  };
}

/** Builds the API query string (also the cache key and what the server endpoint receives). */
export function buildParams({ q, sort = 'relevance', oaOnly = false, page = 1, perPage = 10, yearFrom = 0 } = {}) {
  const p = new URLSearchParams();
  p.set('search', String(q || '').trim().slice(0, 300));
  p.set('per-page', String(Math.min(25, Math.max(1, perPage | 0 || 10))));
  p.set('page', String(Math.max(1, page | 0 || 1)));
  const filters = [];
  if (oaOnly) filters.push('open_access.is_oa:true');
  if (yearFrom > 1900) filters.push(`from_publication_date:${yearFrom}-01-01`);
  if (filters.length) p.set('filter', filters.join(','));
  if (SORTS[sort]) p.set('sort', SORTS[sort]);
  p.set('select', SELECT);
  return p;
}

/** @returns {Promise<{total:number, page:number, results:object[]}|null>} null = nothing usable (offline, rate limit) */
export async function searchPapers(opts = {}, ctx = {}) {
  const q = String(opts.q || '').trim();
  if (q.length < 2) return { total: 0, page: 1, results: [] };

  // a pasted DOI / arXiv id is a lookup, not a search
  const doi = q.match(/10\.\d{4,9}\/[^\s"<>]+/);
  const ax = q.match(/(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?/i);
  const params = buildParams(opts);
  if (doi) {
    params.delete('search');
    params.set('filter', `doi:https://doi.org/${doi[0].replace(/[.,;)]+$/, '')}`);
  } else if (ax && /^(?:https?:\/\/)?(?:arxiv\.org\/|arxiv:)?\d{4}\.\d{4,5}(?:v\d+)?(?:\.pdf)?$/i.test(q)) {
    params.delete('search');
    params.set('filter', `doi:https://doi.org/10.48550/arXiv.${ax[1]}`);
  }

  const key = `papers:${params.toString()}`;
  const hit = await cget(key).catch(() => null);
  if (hit) return hit.v;

  let data = null;
  if (ctx.remote) {
    try { data = await ctx.remote(opts); } catch { /* fall through to the public API */ }
  }
  if (!data) {
    try {
      if (ctx.apiKey) params.set('api_key', ctx.apiKey);
      const res = await fetch(`${API}?${params}`, { signal: AbortSignal.timeout?.(15000) });
      if (!res.ok) throw new Error(`OpenAlex ${res.status}`);
      const j = await res.json();
      data = { total: j.meta?.count || 0, page: j.meta?.page || 1, results: (j.results || []).map(normalizeWork) };
    } catch {
      const stale = await cget(key, { stale: true }).catch(() => null);
      return stale ? stale.v : null;
    }
  }
  await cset(key, data).catch(() => {});
  return data;
}
