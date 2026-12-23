import test from 'node:test';
import assert from 'node:assert/strict';
import { runQualityAudit, isUntranslatedCopy, extractLinks, hasRepetitionLoop } from '../public/js/rosettex-pipeline.js';

const audit = (blocks, extra = {}) => runQualityAudit({ sourceLang: 'vi', targetLang: 'en', blocks: blocks.map((b, i) => ({ id: 'b' + i, ...b })), ...extra });
const cats = (r) => r.issues.map((i) => i.category);

test('a clean translation has no issue and scores 100', () => {
  const r = audit([{ type: 'paragraph', source: 'Actisô được trồng ở Đà Lạt từ rất lâu rồi [1].', translated: 'Artichoke has been grown in Da Lat for a long time [1].' }]);
  assert.deepEqual(r.issues, []);
  assert.equal(r.score, 100);
});

test('empty and copied blocks are reported as not translated', () => {
  const r = audit([
    { type: 'paragraph', source: 'Đây là một đoạn văn khá dài cần được dịch sang tiếng Anh.', translated: '' },
    { type: 'paragraph', source: 'Đây là một đoạn văn khá dài cần được dịch sang tiếng Anh.', translated: 'Đây là một đoạn văn khá dài cần được dịch sang tiếng Anh.' }
  ]);
  assert.equal(cats(r).filter((c) => c === 'Chưa dịch').length, 2);
});

test('names, acronyms and short labels that stay unchanged are not "untranslated"', () => {
  assert.equal(isUntranslatedCopy('UNESCO 2023', 'UNESCO 2023'), false);
  assert.equal(isUntranslatedCopy('GenAI', 'GenAI'), false);
  assert.equal(isUntranslatedCopy('Stefania Giannini,', 'Stefania Giannini,'), false);
  assert.equal(isUntranslatedCopy('the choice of tools should be proportionate', 'the choice of tools should be proportionate'), true);
  const same = audit([{ type: 'paragraph', source: 'This sentence is already in English.', translated: 'This sentence is already in English.' }], { sourceLang: 'en', targetLang: 'en' });
  assert.deepEqual(same.issues, []);
});

test('leaked placeholders, lost links, lost heading numbers, loops', () => {
  const r = audit([
    { type: 'paragraph', source: 'Công thức ở đây rất quan trọng cho bài.', translated: 'The formula ⟦MATH_3⟧ here is very important for the paper.' },
    { type: 'paragraph', source: 'Xem thêm tại https://doi.org/10.1000/xyz123 để biết chi tiết.', translated: 'See more online for details.' },
    { type: 'heading', source: '2.1. Phân loại thực vật', translated: 'Plant classification' },
    { type: 'paragraph', source: 'Một đoạn văn bình thường về cây thuốc quý của Việt Nam.', translated: 'A normal paragraph about the plant plant plant plant plant plant of Vietnam.' }
  ]);
  const c = cats(r);
  for (const want of ['Ký hiệu giữ chỗ', 'Liên kết', 'Đánh số mục', 'Lặp từ']) assert.ok(c.includes(want), want + ' missing in ' + c);
});

test('links survive when the translation keeps them, even broken over a line', () => {
  assert.deepEqual(extractLinks('Xem https://doi.org/10.1000/xyz123. Email: a.b@uni.edu.vn, và 10.1016/j.x.2020.01.002)'), ['https://doi.org/10.1000/xyz123', 'a.b@uni.edu.vn', '10.1016/j.x.2020.01.002']);
  const r = audit([{ type: 'paragraph', source: 'Xem tại https://doi.org/10.1000/xyz123 để biết thêm chi tiết nhé.', translated: 'See https://doi.org/10.1000/\nxyz123 for more details.' }]);
  assert.ok(!cats(r).includes('Liên kết'));
});

test('heading numbers, brackets and repetition: no false alarms on normal text', () => {
  const r = audit([
    { type: 'heading', source: '3. Thành phần hóa học', translated: '3. Chemical composition' },
    { type: 'paragraph', source: 'Hợp chất (cynarin) có tác dụng tốt cho gan người bệnh.', translated: 'The compound (cynarin) has a good effect on the liver of patients.' },
    { type: 'paragraph', source: 'Nghiên cứu cho thấy rất rõ ràng và nhất quán trong nhiều năm.', translated: 'Studies show very clearly and consistently, year after year after year.' }
  ]);
  assert.deepEqual(r.issues, []);
  assert.equal(hasRepetitionLoop('the the the the the cat'), true);
  assert.equal(hasRepetitionLoop('very very good'), false);
});

test('unbalanced brackets are reported only when the source was balanced', () => {
  const r = audit([{ type: 'paragraph', source: 'Hợp chất (cynarin) có tác dụng tốt cho gan người bệnh.', translated: 'The compound (cynarin has a good effect on the liver of patients.' }]);
  assert.ok(cats(r).includes('Dấu ngoặc'));
});

test('references, tables and figures are left alone', () => {
  const r = audit([{ type: 'reference', source: '[1] Smith J. Title of the paper. Journal. 2020.', translated: '[1] Smith J. Title of the paper. Journal. 2020.' }]);
  assert.deepEqual(r.issues, []);
});

test('identifiers (ISBN, DOI) and text already in the target language are not "untranslated"', () => {
  assert.equal(isUntranslatedCopy('ISBN 978-92-3-100612-8 https://doi.org/10.54675/EWZM9535', 'ISBN 978-92-3-100612-8 https://doi.org/10.54675/EWZM9535'), false);
  const r = audit([{ type: 'paragraph', source: 'The impact of generative artificial intelligence tools on the academic achievement of the students.', translated: 'The impact of generative artificial intelligence tools on the academic achievement of the students.' }]);
  assert.deepEqual(r.issues.filter((i) => i.category === 'Chưa dịch'), []);
  const vi = audit([{ type: 'paragraph', source: 'Actisô được trồng nhiều ở Đà Lạt và Sa Pa từ rất lâu rồi.', translated: 'Actisô được trồng nhiều ở Đà Lạt và Sa Pa từ rất lâu rồi.' }], { sourceLang: 'vi', targetLang: 'vi' });
  assert.deepEqual(vi.issues, []);
});
