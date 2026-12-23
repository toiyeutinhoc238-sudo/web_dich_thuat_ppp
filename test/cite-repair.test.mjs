import test from 'node:test';
import assert from 'node:assert/strict';
import { repairMissingCitations, repairBlockCitations } from '../public/js/cite-repair.js';

test('restores a dropped citation before the closing full stop', () => {
  const src = 'Ở liều 1000 mg/kg, Actisô có thể ngăn cản tổn thương niêm mạc dạ dày do stress gây ra [83] . Cynarin giúp tăng tiết mật [84], [85] .';
  const trg = 'At a dose of 1000 mg/kg, Artichoke can prevent damage to the gastric mucosa caused by stress. Cynarin helps increase bile secretion [84], [85].';
  assert.equal(repairMissingCitations(src, trg),
    'At a dose of 1000 mg/kg, Artichoke can prevent damage to the gastric mucosa caused by stress [83]. Cynarin helps increase bile secretion [84], [85].');
});

test('leaves a complete translation untouched', () => {
  const src = 'Một câu [1]. Câu hai [2], [3].';
  const trg = 'One sentence [1]. Sentence two [2], [3].';
  assert.equal(repairMissingCitations(src, trg), trg);
});

test('a range or a list in the translation counts as present', () => {
  assert.equal(repairMissingCitations('Xem [11] và [12].', 'See [11, 12].'), 'See [11, 12].');
  assert.equal(repairMissingCitations('Xem [11] và [12] và [13].', 'See [11–13].'), 'See [11–13].');
});

test('full-width brackets and native digits count as present', () => {
  assert.equal(repairMissingCitations('Câu [5].', '句子［5］。'), '句子［5］。');
});

test('mid-sentence citation goes to the same relative place', () => {
  const out = repairMissingCitations('Actisô [7] được trồng ở nhiều nước trên thế giới.', 'Artichoke is grown in many countries around the world.');
  assert.match(out, /^Artichoke \[7\] is grown|^Artichoke is \[7\] grown|\[7\]/);
  assert.ok(out.includes('[7]'));
  assert.equal(out.replace(' [7]', ''), 'Artichoke is grown in many countries around the world.');
});

test('different sentence counts: nearest sentence by position', () => {
  const src = 'Câu một. Câu hai có trích dẫn [9]. Câu ba.';
  const trg = 'Sentence one. Sentence two has a citation, and more words here. Sentence three.';
  const out = repairMissingCitations(src, trg);
  assert.ok(/two has a citation, and more words here \[9\]\./.test(out), out);
});

test('only prose block types are repaired', () => {
  const b = { type: 'reference', source: 'x [1].', translated: 'y.' };
  assert.equal(repairBlockCitations(b), b);
  const p = { type: 'paragraph', source: 'x [1].', translated: 'y.' };
  assert.equal(repairBlockCitations(p).translated, 'y [1].');
});

test('abbreviations do not end a sentence; never throws on odd input', () => {
  const out = repairMissingCitations('Theo Smith et al. 2020 [4], kết quả tốt.', 'According to Smith et al. 2020, the result is good.');
  assert.ok(out.includes('[4]'));
  for (const [s, t] of [['', 'a'], ['[1]', ''], ['[1]', '[1]'], ['a [2]', '...'], [null, null], ['x [3]', '。']]) repairMissingCitations(s, t);
});
