// The review after translation: a single word of the source language left inside a sentence must be caught, a deliberate
// quotation or a name must not (each false alarm costs a retry).
import test from 'node:test';
import assert from 'node:assert/strict';
import { leftoverSourceWords, checkTranslation } from '../public/js/translation-checks.mjs';

const source = 'a) Noun Phrase (NP) Mô tả một cụm danh từ ví dụ Anh ấy là [“người bạn tốt của tôi”]';

test('a Vietnamese word left inside an English sentence is reported', () => {
  assert.deepEqual(leftoverSourceWords(source, 'He is [“a good friend of tôi”]', 'en'), ['tôi']);
  const issues = checkTranslation({ source, translated: 'a) Noun Phrase (NP) Describes a noun phrase, e.g. He is [“a good friend of tôi”]', type: 'paragraph' }, 'en');
  assert.ok(issues.some((i) => i.kind === 'leftover' && i.level === 'error' && i.msg.includes('"tôi"')), JSON.stringify(issues));
});

test('quoted examples, names and references are left alone', () => {
  assert.deepEqual(leftoverSourceWords(source, 'He is [“người bạn tốt của tôi”] (a good friend of mine)', 'en'), []);
  assert.deepEqual(leftoverSourceWords('Theo Nguyễn Văn Đông ở Hà Nội, kết quả rất tốt.', 'According to Nguyễn Văn Đông in Hà Nội, the results are very good.', 'en'), []);
  assert.deepEqual(leftoverSourceWords('Từ “đường” có hai nghĩa.', 'The word *đường* has two meanings.', 'en'), []);
  assert.deepEqual(leftoverSourceWords('Kết quả cho thấy.', 'Kết quả cho thấy.', 'vi'), []);
  const ref = checkTranslation({ source: 'Lê Văn A. Xử lý tiếng Việt.', translated: 'Le Van A. Processing tiếng Việt.', type: 'reference' }, 'en');
  assert.equal(ref.some((i) => i.kind === 'leftover'), false);
});

test('characters of the source script left in the translation are reported, a bracketed original is not', () => {
  const zh = '本文研究了深度学习方法在文本分类中的应用。';
  assert.deepEqual(leftoverSourceWords(zh, 'This paper studies the application of 深度学习 methods to text classification.', 'en'), ['深度学习']);
  assert.deepEqual(leftoverSourceWords(zh, 'This paper studies deep learning (深度学习) for text classification.', 'en'), []);
  assert.deepEqual(leftoverSourceWords(zh, '本論文はテキスト分類を研究する。', 'ja'), []);
});
