// The Groq fallback with a stand-in for the network: the next model is tried when one has no quota left, each gets the
// reasoning settings it accepts, and a request larger than the per-minute limit is never sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
process.env.WIKIMEDIA_HINTS = '0';
process.env.GROQ_API_KEY = 'gsk_test';
for (const k of ['GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GROQ_API_KEYS', 'GROQ_MODEL', 'OLLAMA_URL', 'LLM_PROVIDER', 'MONGODB_URI', 'DEEPLX_URL', 'LIBRETRANSLATE_URL']) delete process.env[k];

const groqCalls = [];
let groqReply = (body) => (body.model === 'openai/gpt-oss-120b' ? { status: 429 } : { status: 200 });
globalThis.fetch = async (url, init) => {
  if (/api\.groq\.com/.test(url)) {
    const body = JSON.parse(init.body);
    groqCalls.push(body);
    const { status } = groqReply(body);
    const prompt = body.messages[0].content;
    const items = JSON.parse(prompt.slice(prompt.lastIndexOf('\n[') + 1));
    const content = JSON.stringify(items.map((x) => ({ id: x.id, translated: 'Bản dịch tiếng Việt của đoạn nghiên cứu này được trình bày đầy đủ cho người đọc.' })));
    return { ok: status === 200, status, json: async () => ({ choices: [{ message: { content } }] }) };
  }
  if (/translate_a\/t\?/.test(url)) {
    const texts = new URLSearchParams(init.body).getAll('q');
    return { ok: true, status: 200, json: async () => texts.map(() => 'Bản dịch máy miễn phí.') };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};
const { translateBlocks } = require('../lib/translator.js');
const run = (source) => translateBlocks([{ id: 'p0', type: 'paragraph', source }], { sourceLang: 'en', targetLang: 'vi', domain: 'general', glossary: [], forceRetranslateFromSource: true });

test('a model without quota hands over to the next one', async () => {
  const res = await run('The study examines how the proposed method performs across several datasets and reports the results in detail.');
  assert.match(res.blocks[0].translated, /^Bản dịch tiếng Việt/);
  assert.deepEqual(groqCalls.map((c) => c.model), ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
  assert.equal(groqCalls[0].include_reasoning, false);
  assert.equal(groqCalls[1].reasoning_format, 'hidden');
  assert.ok(groqCalls.every((c) => c.max_completion_tokens > 0 && c.max_completion_tokens <= 6000));
});

test('paragraphs of a paper reach Groq in pieces that fit its limit', async () => {
  groqCalls.length = 0;
  groqReply = () => ({ status: 200 });
  const source = (i) => `Q${i} ` + 'The study examines how the proposed method performs across several datasets in detail. '.repeat(10);
  const res = await translateBlocks(Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, type: 'paragraph', source: source(i) })), { sourceLang: 'en', targetLang: 'vi', domain: 'general', glossary: [], forceRetranslateFromSource: true });
  assert.ok(groqCalls.length >= 2, String(groqCalls.length));
  assert.ok(res.blocks.every((b) => b.translated.startsWith('Bản dịch tiếng Việt') && b.translatedBy !== 'fallback'));
});

test('a request too large for the per-minute limit goes to the free engine instead', async () => {
  groqCalls.length = 0;
  const res = await run('This sentence is repeated to make one very long paragraph for the test. '.repeat(400));
  assert.equal(groqCalls.length, 0);
  assert.equal(res.blocks[0].translatedBy, 'fallback');
  assert.match(res.blocks[0].translated, /^Bản dịch máy miễn phí\./);
});
