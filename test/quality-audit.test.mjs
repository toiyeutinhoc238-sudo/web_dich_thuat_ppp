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

// ---- checks added after measuring PPP Check with injected faults on real translations (scripts/eval-ppp-check.js) ----

test('an author-year citation that loses its year is caught even when the year is written elsewhere in the paragraph', () => {
  const src = 'Passed in 1998 before the web existed (Federal Trade Commission, 1998). The rule was extended in 2013.';
  const ok = audit([{ type: 'paragraph', source: src, translated: 'Được thông qua năm 1998 trước khi web ra đời (Federal Trade Commission, 1998). Quy tắc được mở rộng năm 2013.' }], { sourceLang: 'en', targetLang: 'vi' });
  assert.deepEqual(ok.issues, []);
  const lost = audit([{ type: 'paragraph', source: src, translated: 'Được thông qua năm 1998 trước khi web ra đời (Federal Trade Commission, ). Quy tắc được mở rộng năm 2013.' }], { sourceLang: 'en', targetLang: 'vi' });
  assert.ok(cats(lost).includes('Số liệu'));
  const suffixed = audit([{ type: 'paragraph', source: 'Reported earlier (Nazaretsky et al., 2022b) and again later.', translated: 'Đã được báo cáo trước đó (Nazaretsky et al., 6022b) và một lần nữa sau đó.' }], { sourceLang: 'en', targetLang: 'vi' });
  assert.ok(cats(suffixed).includes('Số liệu'));
});

test('numbers written with other separators or sub/superscripts are not lost numbers', () => {
  const a = audit([{ type: 'paragraph', source: 'The fund holds 1,000,000 dollars and the sample has 2.5 µg of CO₂ and 10⁻⁴ error.', translated: 'Quỹ có 1.000.000 đô la và mẫu có 2,5 µg CO₂ và sai số 10⁻⁴.' }], { sourceLang: 'en', targetLang: 'vi' });
  assert.deepEqual(a.issues, []);
});

test('an identifier such as a class name keeps its digits', () => {
  const src = 'Học sinh lớp 11B2 đạt điểm trung bình 8,25 trong khi lớp 11D1 đạt 7,94 điểm trong kỳ thi.';
  assert.deepEqual(audit([{ type: 'paragraph', source: src, translated: 'Students of class 11B2 averaged 8.25 while class 11D1 scored 7.94 in the exam.' }]).issues, []);
  assert.ok(cats(audit([{ type: 'paragraph', source: src, translated: 'Students of class 31B2 averaged 8.25 while class 11D1 scored 7.94 in the exam.' }])).includes('Số liệu'));
  // "K34" becoming "Cohort 34" keeps its number: fine
  assert.deepEqual(audit([{ type: 'paragraph', source: 'Học viên cao học khóa K34 của trường tham gia nghiên cứu này.', translated: 'Master students of Cohort 34 of the university took part in this study.' }]).issues, []);
});

test('loops are found next to accented letters and through markdown marks', () => {
  assert.equal(hasRepetitionLoop('Điều này rất quan trọng và và và và và hơn nữa.'), true);
  assert.equal(hasRepetitionLoop('**Tiếp cận và công **Tiếp cận và công **Tiếp cận và công'), true);
  assert.equal(hasRepetitionLoop('Он сказал, что что-то было не так, и это было очень хорошо.'), false);
  assert.equal(hasRepetitionLoop('Nghiên cứu này chỉ ra rằng sinh viên có mức độ căng thẳng cao hơn so với các nghiên cứu trước đây.'), false);
});

test('glossary terms that start or end with an accented letter are enforced', () => {
  const r = audit([{ type: 'paragraph', source: 'Bệnh nhân bị đột quỵ nhập viện muộn trong nhiều trường hợp.', translated: 'Patients with a cerebrovascular accident were admitted late in many cases.' }], { sourceLang: 'vi', targetLang: 'en' });
  assert.deepEqual(r.issues, []);
  const g = runQualityAudit({ sourceLang: 'vi', targetLang: 'en', blocks: [{ id: 'b', type: 'paragraph', source: 'Bệnh nhân bị đột quỵ nhập viện muộn trong nhiều trường hợp.', translated: 'Patients with a cerebrovascular accident were admitted late in many cases.' }] }, [{ source: 'đột quỵ', target: 'stroke' }]);
  assert.ok(g.issues.some((i) => i.category === 'Glossary'));
});

test('a verbatim copy of a block that contains links is still "not translated"; English keywords inside a Vietnamese paper are not', () => {
  const src = 'This publication is available in Open Access under the Attribution-ShareAlike licence (http://creativecommons.org/licenses/by-sa/3.0/igo/). Users accept the terms of use of the repository (https://www.unesco.org/en/open-access/cc-sa).';
  assert.ok(cats(audit([{ type: 'paragraph', source: src, translated: src }], { sourceLang: 'en', targetLang: 'vi' })).includes('Chưa dịch'));
  assert.deepEqual(audit([{ type: 'paragraph', source: 'Image processing, Active recall, Computer vision library.', translated: 'Image processing, Active recall, Computer vision library.' }]).issues, []);
});

test('a missing sentence is judged against the length this document usually has', () => {
  const s1 = 'Mẫu nghiên cứu gồm 360 sinh viên năm nhất của trường được chọn ngẫu nhiên. ', s2 = 'Dữ liệu được thu thập bằng bảng hỏi tự điền trong học kỳ một. ', s3 = 'Các biến số được mã hóa và nhập vào phần mềm thống kê. ', s4 = 'Kết quả cho thấy tỷ lệ căng thẳng cao hơn dự kiến ban đầu. ';
  const t1 = 'The sample consisted of 360 first-year students of the university selected at random. ', t2 = 'Data were collected with a self-completed questionnaire during the first semester. ', t3 = 'The variables were coded and entered into statistical software. ', t4 = 'The results showed a higher rate of stress than first expected.';
  const norm = Array.from({ length: 10 }, () => ({ type: 'paragraph', source: s1 + s2 + s3 + s4, translated: t1 + t2 + t3 + t4 }));
  const clean = audit(norm);
  assert.deepEqual(clean.issues, []);
  const cut = audit([...norm, { type: 'paragraph', source: s1 + s2 + s3 + s4, translated: t1 + t3 + t4 }]);
  assert.ok(cats(cut).includes('Thiếu ý'), 'dropping one of four sentences of a paragraph is reported once the document norm is known');
});
