/**
 * Puts back bracket citations ("[83]", "[84], [85]", "[11–13]") that a translation dropped.
 * The model sometimes leaves a marker out; the PPP Check panel then reports it. Here the marker is re-inserted where it belongs:
 * after the same sentence (or, when the sentence counts differ, the sentence at the same relative position), before the closing
 * punctuation, in the way the source wrote it. Pure string function, no DOM.
 */

import { maskAcademicPlaceholders } from './rosettex-pipeline.js';

const CITE_RE = /\[\d+(?:\s*[,–—-]\s*\d+)*\]/g;
const END_PUNCT_RE = /[.!?。！？]/;

/** Digits of other scripts and full-width brackets as plain ASCII (so "［83］" or "[٨٣]" count as present). */
function asciiDigits(text) {
  let t = String(text || '').replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef\u0e50-\u0e59\uff10-\uff19]/g, (c) => {
    const cp = c.codePointAt(0);
    const zero = [0x0660, 0x06f0, 0x0966, 0x09e6, 0x0e50, 0xff10].find((b) => cp >= b && cp <= b + 9);
    return String(cp - zero);
  });
  return t.replace(/[［【]/g, '[').replace(/[］】]/g, ']').replace(/[，、]/g, ',');
}

function citedNumbers(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\[(\d+(?:\s*[,–—-]\s*\d+)*)\]/g)) {
    for (const p of m[1].split(/\s*,\s*/)) {
      const r = /^(\d+)\s*[–—-]\s*(\d+)$/.exec(p);
      if (r && Number(r[2]) - Number(r[1]) < 50) for (let i = Number(r[1]); i <= Number(r[2]); i++) out.add(i);
      else for (const q of p.split(/\s*[–—-]\s*/)) if (/^\d+$/.test(q)) out.add(Number(q));
    }
  }
  return out;
}

/** Sentence spans [start, end) (end = after the terminal punctuation and closing quotes/brackets, before the following blank). */
function sentenceSpans(text) {
  const spans = [];
  let start = 0;
  const re = /([.!?。！？]+["”’')\]]*)(\s+|$)/g;
  let m;
  while ((m = re.exec(text))) {
    const end = m.index + m[1].length;
    const rest = text.slice(m.index + m[0].length);
    // "et al. 2020", "Fig. 3", "No. 5", "e.g. foo", "1.5": a full stop followed by a lower-case word or a digit is not a sentence end
    const before = text.slice(start, m.index + 1);
    const abbr = /(?:\b(?:al|Fig|Figs|Eq|No|Nos|vs|etc|cf|e\.g|i\.e|Dr|Prof|Mr|Ms|St|ca|approx|Tab|Ref|Refs|Vol|pp|p)\.)$/i.test(before);
    if (m[2] && rest && (/^[\p{Ll}\d]/u.test(rest) || abbr) && !/[!?。！？]/.test(m[1])) continue;
    spans.push([start, end]);
    start = m.index + m[0].length;
    if (!rest) break;
  }
  if (start < text.length && text.slice(start).trim()) spans.push([start, text.length]);
  return spans;
}

function sentenceIndexAt(spans, pos) {
  for (let i = 0; i < spans.length; i++) if (pos >= spans[i][0] && pos <= spans[i][1]) return i;
  for (let i = 0; i < spans.length; i++) if (pos < spans[i][0]) return Math.max(0, i - 1);
  return Math.max(0, spans.length - 1);
}

/** Groups of citation markers written back to back in the source ("[84], [85]"). */
function sourceCiteGroups(src) {
  const items = [...src.matchAll(CITE_RE)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
  const groups = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (g && /^[\s,;]*$/.test(src.slice(g.items[g.items.length - 1].end, it.start))) {
      g.items.push(it);
      g.end = it.end;
    } else groups.push({ items: [it], start: it.start, end: it.end });
  }
  return groups;
}

/**
 * @param {string} source      source text of the block
 * @param {string} translated  its translation
 * @returns {string} translation with the missing citation markers put back (unchanged when none is missing)
 */
export function repairMissingCitations(source, translated) {
  const src = String(source || '');
  let trg = String(translated || '');
  if (!src || !trg.trim() || !CITE_RE.test(src)) return trg;
  CITE_RE.lastIndex = 0;

  const groups = sourceCiteGroups(src);
  const srcSpans = sentenceSpans(src);
  let guard = 0;
  for (const g of groups) {
    if (++guard > 40) break;
    const have = citedNumbers(asciiDigits(trg));
    const missing = g.items.filter((it) => {
      if (trg.includes(it.text)) return false;
      const need = citedNumbers(it.text);
      return ![...need].every((n) => have.has(n));
    });
    if (!missing.length) continue;
    const marker = missing.map((m) => m.text).join(', ');

    const after = src.slice(g.end);
    const atSentenceEnd = /^\s*(?:[.!?。！？;]|$)/.test(after);

    const trgSpans = sentenceSpans(trg);
    if (!trgSpans.length) continue;
    const k = sentenceIndexAt(srcSpans, g.start);
    let tIdx;
    if (srcSpans.length === trgSpans.length) tIdx = k;
    else {
      // same relative position in the text
      const ratio = (atSentenceEnd ? g.end : g.start) / Math.max(1, src.length);
      const target = ratio * trg.length;
      tIdx = 0;
      let best = Infinity;
      trgSpans.forEach(([a, b], i) => {
        const d = atSentenceEnd ? Math.abs(b - target) : target >= a && target <= b ? 0 : Math.min(Math.abs(a - target), Math.abs(b - target));
        if (d < best) {
          best = d;
          tIdx = i;
        }
      });
    }
    const [a, b] = trgSpans[Math.min(tIdx, trgSpans.length - 1)];

    let insertAt;
    if (atSentenceEnd) {
      // before the closing punctuation (and quotes/brackets after it)
      let e = b;
      while (e > a && /["”’')\]]/.test(trg[e - 1])) e--;
      while (e > a && END_PUNCT_RE.test(trg[e - 1])) e--;
      // an existing marker already closing the sentence: put the new one after it ("[84], [85]")
      insertAt = e;
    } else {
      // mid-sentence: the word boundary at the same relative position inside the sentence
      const sa = srcSpans[Math.min(k, srcSpans.length - 1)] || [0, src.length];
      const rel = Math.min(1, Math.max(0, (g.start - sa[0]) / Math.max(1, sa[1] - sa[0])));
      const want = a + rel * (b - a);
      let bestPos = b;
      let bestD = Infinity;
      const re = /[\s,;:)]+/g;
      const seg = trg.slice(a, b);
      let m;
      while ((m = re.exec(seg))) {
        const pos = a + m.index + (/^[,;:)]/.test(m[0]) ? 0 : 0);
        const d = Math.abs(pos - want);
        if (d < bestD) {
          bestD = d;
          bestPos = pos;
        }
      }
      insertAt = bestPos;
    }
    // never inside another marker ("[11, 12]" must not become "[11 [15], [16], 12]")
    for (const m of trg.matchAll(/\[[^\]\n]*\]/g)) if (insertAt > m.index && insertAt < m.index + m[0].length) insertAt = m.index + m[0].length;
    const lead = insertAt > 0 && !/\s/.test(trg[insertAt - 1]) ? ' ' : '';
    trg = trg.slice(0, insertAt) + lead + marker + trg.slice(insertAt);
  }
  return trg;
}

/**
 * A protected token (⟦CITE_1⟧, ⟦URL_5⟧, ⟦MATH_2⟧) that the model echoed back but that was never swapped for the real text would print as garbage.
 * The masking of a block is deterministic, so the token is looked up again from the block's source: restored when the source really had that
 * item, dropped when the model invented it.
 */
export function restoreLeakedPlaceholders(source, translated) {
  const trg = String(translated || '');
  if (!/⟦/.test(trg)) return trg;
  const src = String(source || '');
  const { map } = maskAcademicPlaceholders(src);
  const byToken = new Map(map.map((m) => [m.token, m.value]));
  // tokens the source itself holds (the ⟦F1⟧ formatting and ⟦N1⟧ footnote markers of a Word paragraph) belong to the text: kept
  const own = new Set((src.match(/⟦[^⟧\n]{0,30}⟧/g) || []).map((t) => t.replace(/\s+/g, '')));
  const keep = (all) => own.has(all.replace(/\s+/g, ''));
  let out = trg.replace(/⟦\s*([A-Z]+)\s*_\s*(\d+)\s*⟧/g, (all, kind, n) => {
    const key = `⟦${kind}_${n}⟧`;
    if (byToken.has(key)) return byToken.get(key);
    return keep(all) ? all : '';
  });
  out = out.replace(/⟦[^⟧\n]{0,30}⟧/g, (all) => (keep(all) ? all : '')); // any other bracketed leftover
  if (out === trg) return trg;
  out = out.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();
  const leftover = (out.match(/⟦[^⟧\n]{0,30}⟧/g) || []).some((t) => !keep(t));
  return leftover ? restoreLeakedPlaceholders(source, out) : out; // tidying can join two halves into a new pair
}

/** Block types whose text is running prose (reference rows keep their own [n] tag, tables/figures have none). */
export const CITE_REPAIR_TYPES = new Set(['paragraph', 'bullet', 'caption', 'note-line', 'abstract', 'heading']);

export function repairBlockCitations(block) {
  if (!block || !CITE_REPAIR_TYPES.has(block.type)) return block;
  if (typeof block.source !== 'string' || typeof block.translated !== 'string') return block;
  const fixed = repairMissingCitations(block.source, restoreLeakedPlaceholders(block.source, block.translated));
  return fixed === block.translated ? block : { ...block, translated: fixed };
}
