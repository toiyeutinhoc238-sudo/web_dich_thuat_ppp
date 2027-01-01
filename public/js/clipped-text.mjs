/**
 * Text a page never shows: drawn wholly outside the clipping path in force (or outside the page box). Some files draw the same
 * text several times, each copy cut by its own clip, and the text layer hands back every one of them.
 * Walks the operator list the page was drawn from, following the pdf.js 3.x canvas for where each string of glyphs lands.
 * Returns the indexes of the hidden items. Errs towards "shown": only a clip's bounding box is kept, and an item that cannot be
 * traced to a string is left alone.
 */
export function clippedAwayItems(opList, items, pageBox, fontOf, OPS) {
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const boxOf = (m, x0, y0, x1, y1) => {
    const xs = [], ys = [];
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) { xs.push(m[0] * x + m[2] * y + m[4]); ys.push(m[1] * x + m[3] * y + m[5]); }
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  const pathBox = (ops, args) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, k = 0;
    const take = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
    for (const op of ops) {
      if (op === OPS.rectangle) { take(args[k], args[k + 1]); take(args[k] + args[k + 2], args[k + 1] + args[k + 3]); k += 4; continue; }
      const points = op === OPS.curveTo ? 3 : op === OPS.curveTo2 || op === OPS.curveTo3 ? 2 : op === OPS.moveTo || op === OPS.lineTo ? 1 : 0;
      for (let i = 0; i < points; i++, k += 2) take(args[k], args[k + 1]);
    }
    return x0 <= x1 ? [x0, y0, x1, y1] : null;
  };

  let s = { ctm: [1, 0, 0, 1, 0, 0], clip: [...pageBox], tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0, leading: 0, size: 0, dir: 1, unit: 0.001, vertical: false, charSpace: 0, wordSpace: 0, hScale: 1, rise: 0 };
  const stack = [];
  const save = () => stack.push({ ...s });
  const restore = () => { if (stack.length) s = stack.pop(); };
  const move = (tx, ty) => { s.lineX += tx; s.lineY += ty; s.x = s.lineX; s.y = s.lineY; };
  const runs = [];
  let path = null;
  const paintsPath = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke, OPS.endPath]);
  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i], a = opList.argsArray[i];
    if (fn === OPS.save) save();
    else if (fn === OPS.restore) restore();
    else if (fn === OPS.transform) s.ctm = mul(s.ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) {
      save();
      if (a?.[0]) s.ctm = mul(s.ctm, a[0]);
      if (a?.[1]) s.clip = meet(s.clip, boxOf(s.ctm, Math.min(a[1][0], a[1][2]), Math.min(a[1][1], a[1][3]), Math.max(a[1][0], a[1][2]), Math.max(a[1][1], a[1][3])));
    } else if (fn === OPS.paintFormXObjectEnd) restore();
    else if (fn === OPS.beginAnnotation) break; // annotations come after the page itself and are not in its text
    else if (fn === OPS.constructPath) {
      const b = pathBox(a[0], a[1]);
      if (b) path = path ? [Math.min(path[0], b[0]), Math.min(path[1], b[1]), Math.max(path[2], b[2]), Math.max(path[3], b[3])] : b;
    } else if (paintsPath.has(fn)) path = null;
    else if ((fn === OPS.clip || fn === OPS.eoClip) && path) s.clip = meet(s.clip, boxOf(s.ctm, ...path));
    else if (fn === OPS.beginText) { s.tm = [1, 0, 0, 1, 0, 0]; s.x = s.y = s.lineX = s.lineY = 0; }
    else if (fn === OPS.setTextMatrix) { s.tm = Array.from(a.length === 6 ? a : a[0]); s.x = s.y = s.lineX = s.lineY = 0; }
    else if (fn === OPS.moveText) move(a[0], a[1]);
    else if (fn === OPS.setLeadingMoveText) { s.leading = a[1]; move(a[0], a[1]); }
    else if (fn === OPS.setLeading) s.leading = -a[0];
    else if (fn === OPS.nextLine) move(0, s.leading);
    else if (fn === OPS.setCharSpacing) s.charSpace = a[0];
    else if (fn === OPS.setWordSpacing) s.wordSpace = a[0];
    else if (fn === OPS.setHScale) s.hScale = a[0] / 100;
    else if (fn === OPS.setTextRise) s.rise = a[0];
    else if (fn === OPS.setFont) {
      const font = fontOf(a[0]);
      s.size = Math.abs(a[1]);
      s.dir = a[1] < 0 ? -1 : 1;
      s.unit = font?.fontMatrix?.[0] || 0.001;
      // (a Type3 font draws its glyphs in a space of its own: their height is not known from the size)
      s.vertical = Boolean(font?.vertical || font?.isType3Font);
    } else if (fn === OPS.setGState) {
      for (const [key, value] of a[0]) if (key === 'Font') { const font = fontOf(value[0]); s.size = Math.abs(value[1]); s.dir = value[1] < 0 ? -1 : 1; s.unit = font?.fontMatrix?.[0] || 0.001; s.vertical = Boolean(font?.vertical || font?.isType3Font); }
    } else if (fn === OPS.showText) {
      let w = 0;
      for (const g of a[0]) {
        if (typeof g === 'number') w += (s.vertical ? 1 : -1) * g * s.size / 1000;
        else if (g) w += (g.width || 0) * s.size * s.unit + ((g.isSpace ? s.wordSpace : 0) + s.charSpace) * s.dir;
      }
      const m = mul(s.ctm, s.tm);
      const x = s.x, y = s.y + s.rise, end = x + w * s.hScale * s.dir;
      // the letters reach from below the baseline to about a size above it
      // an accent or a vowel sign takes no width of its own and is drawn to the side of where it stands
      const slack = Math.abs(end - x) < s.size * 0.5 ? s.size * 0.5 : 0;
      const box = boxOf(m, Math.min(x, end) - slack, y - s.size * 0.3, Math.max(x, end) + slack, y + s.size);
      const seen = meet(box, s.clip);
      runs.push({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5], box, shown: s.vertical || !(s.size > 0) || (seen[2] > seen[0] && seen[3] > seen[1]) });
      s.x += w * s.hScale;
    }
  }

  const hidden = new Set();
  if (runs.every((r) => r.shown)) return hidden;
  const byBaseline = new Map();
  for (const r of runs) {
    const k = Math.round(r.y);
    if (!byBaseline.has(k)) byBaseline.set(k, []);
    byBaseline.get(k).push(r);
  }
  items.forEach((item, i) => {
    const t = item.transform;
    if (!t || !item.str?.trim()) return;
    const x = t[4], y = t[5];
    const near = [-1, 0, 1].flatMap((d) => byBaseline.get(Math.round(y) + d) || []).filter((r) => Math.abs(r.y - y) <= 0.6);
    let own = near.filter((r) => Math.abs(r.x - x) <= 0.6);
    // an item can start inside a string (a wide gap splits it)
    if (!own.length) own = near.filter((r) => x >= r.box[0] - 0.6 && x <= r.box[2] + 0.6);
    if (own.length && own.every((r) => !r.shown)) hidden.add(i);
  });
  return hidden;
}
