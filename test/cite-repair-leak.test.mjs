import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreLeakedPlaceholders, repairBlockCitations } from '../public/js/cite-repair.js';
import { maskAcademicPlaceholders } from '../public/js/rosettex-pipeline.js';

test('a leaked token is swapped for the real item of the source block', () => {
  const src = 'Xem hướng dẫn tại https://example.org/guide và công thức $x^2$ cùng [4].';
  const { masked, map } = maskAcademicPlaceholders(src);
  assert.match(masked, /⟦URL_/);
  const urlTok = map.find((m) => m.kind === 'URL').token;
  const out = restoreLeakedPlaceholders(src, `See the guide at ${urlTok} and the formula.`);
  assert.equal(out, 'See the guide at https://example.org/guide and the formula.');
});

test('a token the model invented is dropped, with the space and punctuation tidied', () => {
  assert.equal(restoreLeakedPlaceholders('Không có gì ở đây.', 'Nothing here ⟦CITE_1⟧.'), 'Nothing here.');
  assert.equal(restoreLeakedPlaceholders('x', 'a ⟦URL_5⟧ b'), 'a b');
});

test('tokens with stray spaces are still recognised; clean text is untouched', () => {
  const src = 'Theo [7] kết quả tốt.';
  const { map } = maskAcademicPlaceholders(src);
  assert.equal(restoreLeakedPlaceholders(src, 'According to ⟦ CITE_1 ⟧ the result is good.'), 'According to [7] the result is good.');
  assert.equal(restoreLeakedPlaceholders(src, 'No tokens here.'), 'No tokens here.');
  assert.equal(map.length, 1);
});

test('repairBlockCitations restores a leaked token first and then re-adds a still missing citation', () => {
  const b = { type: 'paragraph', source: 'Một câu có trích dẫn [9]. Câu hai [10].', translated: 'A sentence with a citation ⟦CITE_1⟧. Sentence two.' };
  const out = repairBlockCitations(b).translated;
  assert.ok(out.includes('[9]') && out.includes('[10]'), out);
  assert.ok(!out.includes('⟦'));
});
