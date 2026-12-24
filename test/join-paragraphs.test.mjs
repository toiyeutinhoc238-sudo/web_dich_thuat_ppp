// Sentences cut by a column or a page: which block carries on which.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSplitParagraphs } from '../public/js/pdf-layout-engine.js';

const block = (id, source, at = {}) => {
  const { type = 'paragraph', page = 1, col = 0, y = 50, fs = 1.2, indent = false } = at;
  return { id, type, source, pdfLayout: { page, colIndex: col, yPct: y, fsPct: fs, hasIndent: indent } };
};
const joins = (blocks) => {
  linkSplitParagraphs(blocks);
  return Object.fromEntries(blocks.filter((b) => b.joinNext).map((b) => [b.id, b.joinNext]));
};
const CUT = 'The treatment reduced the number of admissions in the older group, and the';

test('a paragraph carries on in the next column, past the footnotes and page furniture between them', () => {
  assert.deepEqual(joins([
    block('a', CUT, { y: 80 }),
    block('f', 'corresponding author: someone@example.org', { type: 'pagenote', y: 92, fs: 0.9 }),
    block('c', '© 2024 The Authors', { type: 'copyright', y: 95, fs: 0.9 }),
    block('b', 'effect was still there after one year.', { col: 1, y: 8 })
  ]), { a: 'b' });
});

test('a running header or a DOI line in smaller type is not the rest of the sentence', () => {
  assert.deepEqual(joins([
    block('a', CUT, { y: 90 }),
    block('h', 'journal of examples, volume twelve', { page: 2, y: 3, fs: 0.8 }),
    block('b', 'effect was still there after one year.', { page: 2, y: 10 })
  ]), { a: 'b' });
  // the same line with nothing after it: joined to nothing
  assert.deepEqual(joins([block('a', CUT, { y: 90 }), block('h', 'doi 10.1234/example.5678', { page: 2, y: 3, fs: 0.8 })]), {});
});

test('a citation number does not end a sentence; a superscript after a full stop does', () => {
  const tail = (head) => joins([block('a', head, { y: 90 }), block('b', 'which was not seen before.', { page: 2, y: 10 })]);
  assert.deepEqual(tail('The same pattern was reported in two earlier cohorts of patients [12, 14]'), { a: 'b' });
  assert.deepEqual(tail('The same pattern was reported in two earlier cohorts of patients.¹⁹'), {});
  assert.deepEqual(tail('The same pattern was reported in two earlier cohorts of patients [12].'), {});
});
