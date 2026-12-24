// The server's free path (no model key) with a stand-in for Google's engine: known terms are held back and put in
// as written, without doubling a word the engine already wrote, and the authors' "we" is put right afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
process.env.WIKIMEDIA_HINTS = '0';
for (const k of ['GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GROQ_API_KEY', 'GROQ_API_KEYS', 'OLLAMA_URL', 'MONGODB_URI', 'DEEPLX_URL', 'LIBRETRANSLATE_URL']) delete process.env[k];

const sent = [];
const engine = (q) => {
  if (/received a placebo/.test(q)) return 'Bệnh nhân trong nhóm §0§ nhận giả dược.';
  if (/^We estimate/.test(q)) return 'Chúng ta ước tính độ tuổi §0§.';
  if (/will extend/.test(q)) return '§0§ sẽ mở rộng mô hình.';
  if (/was reported/.test(q)) return 'Đã báo cáo §0§.';
  return q;
};
globalThis.fetch = async (url, init) => {
  if (!/translate_a\/t\?/.test(url)) return { ok: false, status: 404, json: async () => ({}) };
  const texts = new URLSearchParams(init.body).getAll('q');
  sent.push(...texts);
  return { ok: true, status: 200, json: async () => texts.map(engine) };
};
const { translateBlocks } = require('../lib/translator.js');
const run = async (sources, glossary = []) => {
  const res = await translateBlocks(sources.map((source, i) => ({ id: `p${i}`, type: 'paragraph', source })), { sourceLang: 'en', targetLang: 'vi', domain: 'general', glossary, forceRetranslateFromSource: true });
  return res.blocks.map((b) => b.translated);
};

test('known terms are held back and put in as written', async () => {
  const out = await run(['Patients in the control group received a placebo.', 'We estimate the median age of the participants.', 'Future work will extend the model.']);
  assert.deepEqual(out, ['Bệnh nhân trong nhóm đối chứng nhận giả dược.', 'Chúng tôi ước tính độ tuổi trung vị.', 'Nghiên cứu trong tương lai sẽ mở rộng mô hình.']);
  assert.ok(sent.every((q) => !/control group|median|Future work/.test(q)), sent.join(' | '));
});

test('the user’s own glossary wins over the built-in terms', async () => {
  assert.deepEqual(await run(['The median was reported.'], [{ source: 'median', target: 'giá trị giữa' }]), ['Đã báo cáo giá trị giữa.']);
});
