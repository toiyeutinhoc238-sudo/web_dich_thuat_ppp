/**
 * Page-mirror helpers that decide where a block sits on the sheet (pure functions, no DOM).
 */

/** Resolve deterministic column index (-1 for full-width, 0..N-1 for column N). */
export function resolveBlockColIndex(block) {
  const l = block?.pdfLayout;
  if (!l) return -1;
  if (typeof l.colIndex === 'number' && l.colIndex >= 0) return l.colIndex;
  const z = l.colZone || 'full';
  if (z === 'left') return 0;
  if (z === 'right') return 1;
  const m = String(z).match(/^col-(\d+)$/);
  return m ? Number(m[1]) : -1;
}

/**
 * A narrow picture that sits beside body text on the original page ("text wraps around the figure") is floated to the same side, so the
 * mirror does not stack it above the text and waste a fifth of the page.
 *
 * Returns 'left' | 'right' | null. Text only on the left of the picture -> the picture floats right (and the other way round); text on both
 * sides, or on none, keeps the normal flow.
 */
export function floatSideForFigure(block, pageBlocks) {
  const l = block?.pdfLayout;
  if (!l || block.type !== 'figure' || block.isMathImage || block.mathTex || resolveBlockColIndex(block) >= 0) return null;
  if (!(l.wPct > 8 && l.wPct <= 46) || !(l.hPct >= 5)) return null;
  const fx0 = l.xPct;
  const fx1 = l.xPct + l.wPct;
  const fy0 = l.yPct;
  const fy1 = l.yPct + l.hPct;
  let leftText = 0;
  let rightText = 0;
  for (const o of pageBlocks || []) {
    const p = o?.pdfLayout;
    if (o === block || !p || (o.type !== 'paragraph' && o.type !== 'bullet') || p.wPct < 25) continue;
    const ov = Math.min(fy1, p.yPct + p.hPct) - Math.max(fy0, p.yPct);
    if (ov < Math.min(l.hPct, p.hPct) * 0.4) continue;
    if (p.xPct + p.wPct <= fx0 + 2) leftText++;
    else if (p.xPct >= fx1 - 2) rightText++;
  }
  if (leftText && !rightText) return 'right';
  if (rightText && !leftText) return 'left';
  return null;
}
