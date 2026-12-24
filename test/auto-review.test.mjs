// The title and the abstract are proofread by the model once, without the reader asking; the rest of the paper is not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoreview-'));
Object.assign(process.env, { PPP_DATA_DIR: dataDir, WIKIMEDIA_HINTS: '0', GEMINI_API_KEY: 'AIzaServerTest' });
for (const k of ['GEMINI_API_KEYS', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_API_KEYS', 'OLLAMA_URL', 'LLM_PROVIDER', 'MONGODB_URI', 'DEEPLX_URL', 'LIBRETRANSLATE_URL', 'AUTO_REVIEW']) delete process.env[k];
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const TITLE = 'Screen time and sleep quality among medical students: a cross-sectional study';
const ABSTRACT = 'Abstract: We surveyed 1,250 medical students about their daily screen time and the quality of their sleep, and we compared both measures across the years of study in order to describe how they are related.';
const METHODS = 'Methods: A questionnaire was completed by every student between March and June 2022 at one university.';
const BODY = 'Sleep is known to affect learning, and several earlier studies have reported that students sleep less than recommended.';

const DRAFT = {
  [TITLE]: 'Thời gian dùng màn hình và giấc ngủ ở sinh viên y khoa: một nghiên cứu cắt ngang',
  [ABSTRACT]: 'Tóm tắt: Chúng tôi khảo sát 1.250 sinh viên y khoa về thời gian dùng màn hình hằng ngày và chất lượng giấc ngủ, rồi so sánh cả hai số đo giữa các năm học để mô tả mối liên quan giữa chúng.',
  [METHODS]: 'Phương pháp: Mỗi sinh viên hoàn thành một bộ câu hỏi trong khoảng tháng 3 đến tháng 6 năm 2022 tại một trường đại học.',
  [BODY]: 'Giấc ngủ được biết là ảnh hưởng đến việc học, và một số nghiên cứu trước đã ghi nhận sinh viên ngủ ít hơn mức khuyến nghị.'
};
const BETTER_TITLE = 'Thời gian dùng màn hình và chất lượng giấc ngủ ở sinh viên y khoa: một nghiên cứu cắt ngang';

let reviews = [];
let review = () => [];
globalThis.fetch = async (url, init) => {
  if (!/generateContent/.test(url)) return { ok: false, status: 404, json: async () => ({}) };
  const prompt = JSON.parse(init.body).contents[0].parts.at(-1).text;
  const items = JSON.parse(prompt.slice(prompt.lastIndexOf('\n[') + 1));
  const reviewing = /senior academic peer reviewer/.test(prompt);
  if (reviewing) reviews.push({ items, prompt });
  const out = reviewing ? { items: review(items) } : items.map((x) => ({ id: x.id, translated: DRAFT[x.source] || `Bản dịch của đoạn ${x.id} có nội dung khác.` }));
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }) };
};

const { translateBlocks } = require('../lib/translator');
const paper = () => [
  { id: 't', type: 'title', source: TITLE },
  { id: 'a', type: 'paragraph', source: ABSTRACT },
  { id: 'm', type: 'paragraph', source: METHODS },
  { id: 'b', type: 'paragraph', source: BODY }
];
const options = { sourceLang: 'en', targetLang: 'vi', domain: 'general', skipCache: true, docContext: { title: TITLE, abstract: ABSTRACT.slice(0, 700) } };
const of = (res, id) => res.blocks.find((b) => b.id === id).translated;

test('one review request, for the title and the abstract with its labelled parts, and its corrections are used', async () => {
  reviews = [];
  // the abstract comes back with a Chinese full stop, which Vietnamese does not use
  review = (items) => items.map((x) => ({ id: x.id, final: x.source === TITLE ? BETTER_TITLE : x.source === ABSTRACT ? x.draft.replace(/\.$/, '。') : x.draft }));
  const res = await translateBlocks(paper(), options);
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0].items.map((x) => x.source), [TITLE, ABSTRACT, METHODS]);
  assert.match(reviews[0].prompt, /Correct only what is wrong/);
  assert.equal(of(res, 't'), BETTER_TITLE);
  assert.equal(of(res, 'a'), DRAFT[ABSTRACT]);
  assert.equal(of(res, 'b'), DRAFT[BODY]);
});

test('an answer that cuts the draft short, or fails more checks than it, is not used', async () => {
  reviews = [];
  review = (items) => items.map((x) => ({
    id: x.id,
    final: x.source === TITLE ? 'Màn hình và giấc ngủ' : x.source === METHODS ? DRAFT[METHODS].replace('2022', 'đó') : x.draft
  }));
  const res = await translateBlocks(paper(), options);
  assert.equal(reviews.length, 1);
  assert.equal(of(res, 't'), DRAFT[TITLE]);
  assert.equal(of(res, 'm'), DRAFT[METHODS]);
});

test('a fault the rule checks still find in a draft is told to the reviewer', async () => {
  reviews = [];
  const whole = DRAFT[METHODS];
  DRAFT[METHODS] = whole.replace(' năm 2022', ''); // the year lost, and lost again when asked a second time
  review = (items) => items.map((x) => ({ id: x.id, final: x.source === METHODS ? whole : x.draft }));
  const res = await translateBlocks(paper(), options);
  DRAFT[METHODS] = whole;
  assert.equal(reviews.length, 1);
  assert.match(reviews[0].items.find((x) => x.source === METHODS).fix, /2022/);
  assert.equal(reviews[0].items.find((x) => x.source === TITLE).fix, undefined);
  assert.match(reviews[0].prompt, /has that problem in its draft/);
  assert.equal(of(res, 'm'), whole);
});

test('a request that holds neither title nor abstract costs no review', async () => {
  reviews = [];
  await translateBlocks([{ id: 'b', type: 'paragraph', source: BODY }], options);
  assert.equal(reviews.length, 0);
});

test('AUTO_REVIEW=0 turns the unasked review off; the switch still reviews the whole text', async () => {
  reviews = [];
  review = () => [];
  process.env.AUTO_REVIEW = '0';
  await translateBlocks(paper(), options);
  assert.equal(reviews.length, 0);
  await translateBlocks(paper(), { ...options, reflection: true });
  delete process.env.AUTO_REVIEW;
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0].items.map((x) => x.source), [TITLE, ABSTRACT, METHODS, BODY]);
  assert.doesNotMatch(reviews[0].prompt, /Correct only what is wrong/);
});
