// Geometry of public/js/text-placement.mjs: joining boxes that lie on each other, who keeps its place, the room for each line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { areaOf, common, joinOverlapping, keepsPlace, lineSlots, outsideOf } from '../public/js/text-placement.mjs';

const rect = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
// a block on a 100 x 100 page, so percentages are points
const blk = (type, source, [x, y, w, h]) => ({ type, source, translated: `<${source}>`, pdfLayout: { page: 1, xPct: x, yPct: y, wPct: w, hPct: h } });
const join = (blocks) => joinOverlapping(blocks, 100, 100, (b) => b.translated);

test('outsideOf returns the parts that do not touch the hole', () => {
  const r = rect(0, 0, 10, 10);
  assert.deepEqual(outsideOf(r, rect(20, 20, 30, 30)), [r]);
  const parts = outsideOf(r, rect(3, 3, 7, 7));
  assert.equal(parts.reduce((n, p) => n + areaOf(p), 0), 100 - 16);
  for (const p of parts) assert.equal(areaOf(common(p, rect(3, 3, 7, 7))), 0);
});

test('text printed twice is kept once, the longer one', () => {
  const out = join([blk('heading', 'Methods', [10, 10, 30, 5]), blk('heading', 'Methods.', [10.2, 10.1, 30, 5])]);
  assert.equal(out.length, 1);
  assert.equal(join([blk('paragraph', 'the results', [10, 10, 40, 8]), blk('paragraph', 'and the results of it', [10, 10, 40, 10])]).length, 1);
});

test('paragraphs lying on each other are joined, top first', () => {
  const out = join([blk('paragraph', 'second half', [10, 16, 40, 10]), blk('note-line', 'first half', [10, 10, 40, 12])]);
  assert.equal(out.length, 1);
  assert.equal(out[0].translated, '<first half>\n<second half>');
  assert.equal(out[0].pdfLayout.yPct, 10);
  assert.equal(out[0].pdfLayout.hPct, 16);
});

test('a small fragment inside a paragraph, and blocks of different kinds, stay apart', () => {
  assert.equal(join([blk('paragraph', 'a long paragraph', [10, 10, 60, 30]), blk('paragraph', 'n2', [30, 20, 4, 3])]).length, 2);
  assert.equal(join([blk('heading', 'Results', [10, 10, 40, 8]), blk('paragraph', 'We found', [10, 13, 40, 10])]).length, 2);
});

test('who keeps its place where two boxes reach into each other', () => {
  const big = rect(0, 0, 100, 50);
  assert.equal(keepsPlace(rect(10, 10, 20, 15), big), true); // a fragment inside a paragraph
  assert.equal(keepsPlace(big, rect(10, 10, 20, 15)), false);
  assert.equal(keepsPlace(rect(0, 40, 100, 90), big), true); // the lower one: the upper ends where it begins
  assert.equal(keepsPlace(big, rect(0, 40, 100, 90)), false);
  assert.equal(keepsPlace(rect(80, 0, 180, 50), big), true); // side by side: the right one
});

test('line places go around obstacles', () => {
  const box = rect(0, 0, 200, 60);
  const free = lineSlots(box, 10, 12, []);
  assert.deepEqual(free.map((s) => s.i), [0, 1, 2, 3, 4]);
  assert.ok(free.every((s) => s.x === 0 && s.w === 200));
  // something on the right half beside the second and third lines: they are narrower
  const beside = lineSlots(box, 10, 12, [rect(120, 14, 200, 34)]);
  assert.deepEqual(beside.map((s) => Math.round(s.w)), [200, 119, 119, 200, 200]);
  // something across the whole width: no line at that height
  const across = lineSlots(box, 10, 12, [rect(0, 25, 200, 35)]);
  assert.deepEqual(across.map((s) => s.i), [0, 1, 3, 4]);
});
