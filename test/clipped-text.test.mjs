// Text drawn wholly outside its clip (public/js/clipped-text.mjs): told apart from text that shows, over a bare operator list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clippedAwayItems } from '../public/js/clipped-text.mjs';

const OPS = Object.fromEntries(['save', 'restore', 'transform', 'paintFormXObjectBegin', 'paintFormXObjectEnd', 'beginAnnotation', 'constructPath', 'rectangle', 'moveTo', 'lineTo', 'curveTo', 'curveTo2', 'curveTo3', 'clip', 'eoClip', 'endPath', 'stroke', 'closeStroke', 'fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke', 'beginText', 'setTextMatrix', 'moveText', 'setLeadingMoveText', 'setLeading', 'nextLine', 'setCharSpacing', 'setWordSpacing', 'setHScale', 'setTextRise', 'setFont', 'setGState', 'showText'].map((n, i) => [n, i + 1]));
const PAGE = [0, 0, 600, 800];
const glyphs = (text, width = 500) => [...text].map((unicode) => ({ unicode, width, isSpace: unicode === ' ' }));
const show = (text, x, y, width) => [['beginText'], ['setFont', ['f', 10]], ['setTextMatrix', [1, 0, 0, 1, x, y]], ['showText', [glyphs(text, width)]]];
const clipTo = (...rects) => [...rects.map((r) => ['constructPath', [[OPS.rectangle], r]]), ['clip'], ['endPath']];
const list = (...steps) => { const all = steps.flat(); return { fnArray: all.map((s) => OPS[s[0]]), argsArray: all.map((s) => s[1] ?? null) }; };
const item = (str, x, y) => ({ str, transform: [10, 0, 0, 10, x, y] });
const hidden = (ops, items) => [...clippedAwayItems(ops, items, PAGE, () => null, OPS)];

test('a copy drawn outside its clip is hidden, the copy that shows is not', () => {
  const ops = list(show('visible line', 100, 500), [['save']], clipTo([400, 100, 50, 50]), show('visible line', 85, 500), [['restore']]);
  assert.deepEqual(hidden(ops, [item('visible line', 100, 500), item('visible line', 85, 500)]), [1]);
});

test('restore lifts a clip', () => {
  const ops = list([['save']], clipTo([400, 100, 50, 50]), [['restore']], show('after the box', 100, 500));
  assert.deepEqual(hidden(ops, [item('after the box', 100, 500)]), []);
});

test('two copies at one place, one of them showing: nothing is dropped', () => {
  const ops = list(show('tiled line', 100, 500), [['save']], clipTo([400, 100, 50, 50]), show('tiled line', 100, 500), [['restore']]);
  assert.deepEqual(hidden(ops, [item('tiled line', 100, 500), item('tiled line', 100, 500)]), []);
});

test('an accent of no width inside the clip is shown', () => {
  const ops = list(clipTo([50, 450, 200, 100]), show('^', 100, 500, 0));
  assert.deepEqual(hidden(ops, [item('^', 100, 500)]), []);
});

test('a clip built from two path operators covers both', () => {
  const ops = list(clipTo([50, 450, 200, 100], [50, 50, 200, 100]), show('upper patch', 100, 500), show('lower patch', 100, 80));
  assert.deepEqual(hidden(ops, [item('upper patch', 100, 500), item('lower patch', 100, 80)]), []);
});

test('text off the page is hidden, text that cannot be traced is left alone', () => {
  const ops = list(show('off the sheet', 100, 900));
  assert.deepEqual(hidden(ops, [item('off the sheet', 100, 900), item('never drawn', 300, 300)]), [0]);
});
