import test from 'node:test';
import assert from 'node:assert/strict';
import { floatSideForFigure, resolveBlockColIndex } from '../public/js/figure-float.js';

const fig = (xPct, yPct, wPct, hPct, extra = {}) => ({ id: 'f', type: 'figure', pdfLayout: { xPct, yPct, wPct, hPct, colZone: 'full', colIndex: -1 }, ...extra });
const para = (xPct, yPct, wPct, hPct, type = 'paragraph') => ({ id: `p${xPct}-${yPct}`, type, pdfLayout: { xPct, yPct, wPct, hPct, colZone: 'full', colIndex: -1 } });

test('resolveBlockColIndex: explicit index wins, zones map to columns, full width is -1', () => {
  assert.equal(resolveBlockColIndex({ pdfLayout: { colIndex: 2, colZone: 'left' } }), 2);
  assert.equal(resolveBlockColIndex({ pdfLayout: { colZone: 'left' } }), 0);
  assert.equal(resolveBlockColIndex({ pdfLayout: { colZone: 'right' } }), 1);
  assert.equal(resolveBlockColIndex({ pdfLayout: { colZone: 'col-3' } }), 3);
  assert.equal(resolveBlockColIndex({ pdfLayout: { colZone: 'full' } }), -1);
  assert.equal(resolveBlockColIndex({ pdfLayout: {} }), -1);
  assert.equal(resolveBlockColIndex({}), -1);
  assert.equal(resolveBlockColIndex(null), -1);
});

test('a narrow figure with body text only on its left floats to the right (the VJE layout)', () => {
  const f = fig(70, 13, 28, 18);
  const text = [para(8, 13, 60, 6), para(8, 19, 60, 6), para(8, 25, 60, 6)];
  assert.equal(floatSideForFigure(f, [f, ...text]), 'right');
});

test('a narrow figure with body text only on its right floats to the left', () => {
  const f = fig(5, 40, 30, 20);
  const text = [para(40, 40, 55, 7), para(40, 47, 55, 7), para(40, 54, 55, 7)];
  assert.equal(floatSideForFigure(f, [f, ...text]), 'left');
});

test('text on both sides, or no text beside the figure, keeps the normal flow', () => {
  const f = fig(35, 30, 30, 15);
  assert.equal(floatSideForFigure(f, [f, para(5, 30, 28, 15), para(68, 30, 28, 15)]), null);
  assert.equal(floatSideForFigure(f, [f, para(5, 60, 90, 10)]), null);
  assert.equal(floatSideForFigure(f, [f]), null);
});

test('wide, tiny, formula, column-bound and non-figure blocks never float', () => {
  const text = [para(8, 13, 60, 18)];
  assert.equal(floatSideForFigure(fig(60, 13, 38, 18, { isMathImage: true }), text), null, 'formula picture');
  assert.equal(floatSideForFigure(fig(60, 13, 38, 18, { mathTex: 'x^2' }), text), null, 'formula with TeX');
  assert.equal(floatSideForFigure(fig(40, 13, 58, 18), text), null, 'wider than 46% of the page');
  assert.equal(floatSideForFigure(fig(70, 13, 28, 3), text), null, 'shorter than 5% of the page');
  assert.equal(floatSideForFigure(fig(70, 13, 5, 18), text), null, 'a sliver');
  const inColumn = fig(70, 13, 28, 18);
  inColumn.pdfLayout.colIndex = 1;
  assert.equal(floatSideForFigure(inColumn, text), null, 'figures that already sit in a grid column stay there');
  assert.equal(floatSideForFigure({ type: 'paragraph', pdfLayout: { xPct: 70, yPct: 13, wPct: 28, hPct: 18 } }, text), null, 'not a figure');
  assert.equal(floatSideForFigure(null, text), null);
  assert.equal(floatSideForFigure({ type: 'figure' }, text), null, 'no layout');
});

test('narrow neighbours (captions, labels) and text that is not beside the figure are ignored', () => {
  const f = fig(70, 13, 28, 18);
  // a narrow label (< 25% of the width) beside the picture does not count as wrapping body text
  assert.equal(floatSideForFigure(f, [f, para(8, 13, 20, 18)]), null);
  // text above or below the picture (no vertical overlap) does not count either
  assert.equal(floatSideForFigure(f, [f, para(8, 40, 60, 10), para(8, 2, 60, 8)]), null);
  // headings are not body text
  assert.equal(floatSideForFigure(f, [f, para(8, 13, 60, 18, 'heading')]), null);
  // bullets are
  assert.equal(floatSideForFigure(f, [f, para(8, 13, 60, 18, 'bullet')]), 'right');
});
