'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../lib/pdf2zh-core');

test('vflag: TeX/math fonts and symbols are formula, text fonts are not', () => {
  assert.equal(c.isFormulaChar('ABCDEF+CMSY10', 'x'), true);
  assert.equal(c.isFormulaChar('CMR10', 'a'), false);
  assert.equal(c.isFormulaChar('Times', 'a'), false);
  assert.equal(c.isFormulaChar('Times', 'α'), true);
  assert.equal(c.isFormulaChar('Times', '+'), true);
  assert.equal(c.isFormulaChar('Times', '(cid:12)'), true);
});
test('{vN} markers restore even with spaces/case; out-of-range dropped', () => {
  assert.equal(c.restoreFormulaMarks('a { v 1 } b {V0} {v9}', ['X', 'Y']), 'a Y b X ');
  assert.equal(c.isUntranslatable('{v3}'), true);
  assert.equal(c.isUntranslatable('  '), true);
  assert.equal(c.isUntranslatable('hi {v3}'), false);
});
test('mask/unmask round-trip keeps formulas, even when a marker is dropped', () => {
  const { masked, slots } = c.maskFormulasPdf2zh('Energy $E=mc^2$ and NiFe₂O₄ here');
  assert.match(masked, /\{v0\}/);
  assert.equal(c.unmaskFormulasPdf2zh(masked, slots), 'Energy $E=mc^2$ and NiFe₂O₄ here');
  assert.ok(c.unmaskFormulasPdf2zh('chỉ văn bản', slots).includes('$E=mc^2$'));
});
test('line height map and cache key', () => {
  assert.equal(c.defaultLineHeight('zh'), 1.4);
  assert.equal(c.defaultLineHeight('vi'), 1.1);
  assert.equal(c.makeCacheKey('a', { targetLang: 'vi' }), c.makeCacheKey(' a ', { targetLang: 'vi' }));
  assert.notEqual(c.makeCacheKey('a', { targetLang: 'vi' }), c.makeCacheKey('a', { targetLang: 'en' }));
  assert.ok(c.shouldSkipPdf2zhBlock({ type: 'figure' }));
});
