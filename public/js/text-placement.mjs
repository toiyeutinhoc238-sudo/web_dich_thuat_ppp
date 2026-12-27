/**
 * Where the lines of the in-place PDF export may go, so that translated text never lands on other text.
 *
 * The boxes found on a page can reach into one another (the scripts of a formula read as a block of their own, two
 * paragraphs cut from the same lines), and the page keeps text that is not replaced (authors, references, page furniture).
 * Rectangles here are {x0, y0, x1, y1} in the upright view of a page, in points, y from the top.
 */

export const areaOf = (r) => Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
export const common = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
/** The share of the smaller one that two rectangles have in common. */
export const sharedShare = (a, b) => areaOf(common(a, b)) / Math.max(1, Math.min(areaOf(a), areaOf(b)));
export const rectOfLayout = (l, pageW, pageH) => ({
  x0: (l.xPct / 100) * pageW,
  y0: (l.yPct / 100) * pageH,
  x1: ((l.xPct + l.wPct) / 100) * pageW,
  y1: ((l.yPct + l.hPct) / 100) * pageH
});

/** The parts of `r` that lie outside `hole`. */
export function outsideOf(r, hole) {
  const c = common(r, hole);
  if (!areaOf(c)) return [r];
  return [
    { x0: r.x0, y0: r.y0, x1: r.x1, y1: c.y0 },
    { x0: r.x0, y0: c.y1, x1: r.x1, y1: r.y1 },
    { x0: r.x0, y0: c.y0, x1: c.x0, y1: c.y1 },
    { x0: c.x1, y0: c.y0, x1: r.x1, y1: c.y1 }
  ].filter((p) => p.x1 - p.x0 > 0.5 && p.y1 - p.y0 > 0.5);
}

const BODY_KINDS = new Set(['paragraph', 'bullet', 'note-line', 'reference', 'footnote', 'copyright']);
const textKey = (s) => String(typeof s === 'string' ? s : '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * The blocks of one page as they are written back: text printed twice (bold faked by a second copy, a shadow) is written
 * once, and two blocks of one kind that lie largely on top of each other are written one after the other in one box.
 * @param {(block:object)=>string} textOf the translated text of a block as it will be drawn
 */
export function joinOverlapping(blocks, pageW, pageH, textOf) {
  const items = blocks.slice();
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      const ra = rectOfLayout(a.pdfLayout, pageW, pageH);
      const rb = rectOfLayout(b.pdfLayout, pageW, pageH);
      const share = sharedShare(ra, rb);
      if (share < 0.35) continue;
      const ka = textKey(a.source);
      const kb = textKey(b.source);
      if (share >= 0.5 && ka && kb && (ka.includes(kb) || kb.includes(ka))) {
        if (kb.length > ka.length) items[i] = b;
        items.splice(j--, 1);
        continue;
      }
      const sameKind = a.type === b.type || (BODY_KINDS.has(a.type) && BODY_KINDS.has(b.type));
      if (!sameKind || Math.min(areaOf(ra), areaOf(rb)) < Math.max(areaOf(ra), areaOf(rb)) * 0.35) continue;
      const bFirst = rb.y0 < ra.y0 - 2 || (Math.abs(rb.y0 - ra.y0) <= 2 && rb.x0 < ra.x0);
      const [first, second] = bFirst ? [b, a] : [a, b];
      const x0 = Math.min(ra.x0, rb.x0);
      const y0 = Math.min(ra.y0, rb.y0);
      items[i] = {
        ...first,
        source: `${first.source}\n${second.source}`,
        translated: `${textOf(first)}\n${textOf(second)}`,
        pdfLayout: {
          ...first.pdfLayout,
          xPct: (x0 / pageW) * 100,
          yPct: (y0 / pageH) * 100,
          wPct: ((Math.max(ra.x1, rb.x1) - x0) / pageW) * 100,
          hPct: ((Math.max(ra.y1, rb.y1) - y0) / pageH) * 100
        }
      };
      items.splice(j, 1);
      j = i; // the joined box is larger: look at the others again
    }
  }
  return items;
}

/** Of two boxes that reach into each other: does `b` keep its place while the lines of `a` go around it? */
export function keepsPlace(b, a, bIndex = 1, aIndex = 0) {
  const sa = areaOf(a);
  const sb = areaOf(b);
  if (sb < sa * 0.35) return true; // a fragment inside a paragraph stays where it is
  if (sa < sb * 0.35) return false;
  if (Math.abs(a.y0 - b.y0) > 2) return b.y0 > a.y0; // one above the other: the upper one ends where the lower begins
  if (Math.abs(a.x0 - b.x0) > 2) return b.x0 > a.x0; // side by side: the left one ends where the right one begins
  return bIndex > aIndex;
}

/**
 * The places for the lines of a block set in `size` with line distance `step`: line i has its baseline at
 * box.y0 + 0.86 size + i step, and takes the widest stretch of the box that no obstacle reaches into at that height.
 * A height where the stretch left is too narrow for words stays empty.
 * @returns {{i:number, x:number, w:number}[]}
 */
export function lineSlots(box, size, step, obstacles) {
  const slots = [];
  const last = Math.floor((box.y1 - box.y0 + 0.5 - size * 1.05) / step);
  const least = Math.min((box.x1 - box.x0) * 0.3, size * 4);
  for (let i = 0; i <= last; i++) {
    const base = box.y0 + size * 0.86 + i * step;
    const top = base - size * 0.75;
    const bottom = base + size * 0.2;
    let free = null;
    for (const o of obstacles) {
      if (Math.min(bottom, o.y1) - Math.max(top, o.y0) <= size * 0.25 || o.x1 <= box.x0 + 1 || o.x0 >= box.x1 - 1) continue;
      free = (free || [[box.x0, box.x1]]).flatMap(([a, b]) =>
        o.x1 <= a || o.x0 >= b ? [[a, b]] : [[a, o.x0 - 1.5], [o.x1 + 1.5, b]].filter(([c, d]) => d - c > 1)
      );
    }
    if (!free) {
      slots.push({ i, x: box.x0, w: box.x1 - box.x0 });
      continue;
    }
    let best = null;
    for (const f of free) if (!best || f[1] - f[0] > best[1] - best[0]) best = f;
    if (best && best[1] - best[0] >= least) slots.push({ i, x: best[0], w: best[1] - best[0] });
  }
  return slots;
}
