import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorsWe, metricWords } from '../public/js/vi-grammar.mjs';

test('the authors’ "we" is "chúng tôi"', () => {
  assert.equal(
    authorsWe('Chúng ta ước tính các hệ số.', 'We estimate the coefficients using ordinary least squares.'),
    'Chúng tôi ước tính các hệ số.'
  );
  assert.equal(
    authorsWe('Kết quả của chúng ta cho thấy mô hình ổn định.', 'Our results show that the model is stable.'),
    'Kết quả của chúng tôi cho thấy mô hình ổn định.'
  );
  assert.equal(authorsWe('Chúng ta cũng đã sử dụng ba bộ dữ liệu.', 'We have also used three datasets.'), 'Chúng tôi cũng đã sử dụng ba bộ dữ liệu.');
});

test('a "we" that takes the reader in stays "chúng ta"', () => {
  for (const [vi, en] of [
    ['Chúng ta hãy xét hàm f.', 'Let us consider the function f, which we define below.'],
    ['Biến đổi khí hậu đe dọa xã hội của chúng ta.', 'Climate change threatens our society.'],
    ['Chúng ta đều biết nước sôi ở 100 °C.', 'We all know that water boils at 100 °C.']
  ]) {
    assert.equal(authorsWe(vi, en), vi);
  }
  // both kinds in one sentence: only the opening subject is changed
  assert.equal(
    authorsWe('Chúng ta nghiên cứu cách công nghệ định hình cuộc sống của chúng ta.', 'We study how technology shapes our lives.'),
    'Chúng tôi nghiên cứu cách công nghệ định hình cuộc sống của chúng ta.'
  );
});

test('metric names are put right without touching the word order', () => {
  const p = 'Model precision improved while recall remained unchanged.';
  assert.equal(
    metricWords('Độ chính xác của mô hình được cải thiện trong khi việc thu hồi vẫn không thay đổi.', p),
    'Độ chuẩn xác của mô hình được cải thiện trong khi độ phủ vẫn không thay đổi.'
  );
  assert.equal(metricWords('Tỷ lệ thu hồi là 0,9.', 'The recall rate is 0.9.', 'precision and recall'), 'Độ phủ là 0,9.');
  // the verb, "accuracy", and a paragraph that is not about the metrics are left alone
  assert.equal(metricWords('Nhớ lại rằng f lồi.', 'Recall that f is convex.', 'precision and recall'), 'Nhớ lại rằng f lồi.');
  assert.equal(metricWords('Độ chính xác đạt 95%.', 'Accuracy and precision reached 95%.', 'precision, recall'), 'Độ chính xác đạt 95%.');
  assert.equal(metricWords('Công ty thu hồi sản phẩm.', 'The company issued a recall.'), 'Công ty thu hồi sản phẩm.');
});

test('"we state", "we attribute", "our mathematical method" are the authors’ too', () => {
  assert.equal(
    authorsWe('Ở đây, chúng ta quy sự khác biệt này cho sự khuếch tán.', 'Here, we attribute this discrepancy to diffusion.'),
    'Ở đây, chúng tôi quy sự khác biệt này cho sự khuếch tán.'
  );
  assert.equal(
    authorsWe('Trong § 2, chúng ta nêu bài toán và phương pháp của chúng ta.', 'In § 2, we state the problem and our mathematical method.'),
    'Trong § 2, chúng tôi nêu bài toán và phương pháp của chúng tôi.'
  );
});
