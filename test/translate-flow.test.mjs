// The two translation paths (browser BYOK client, server) with a stub in place of the network: request count, id
// mapping, standard headings, cut-off replies, quota fallback and what gets cached.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.localStorage = { getItem: (k) => (k === 'ppp_gemini_api_key' ? 'AIzaClientTest' : null), setItem() {}, removeItem() {} };
process.env.WIKIMEDIA_HINTS = '0';
process.env.GEMINI_API_KEY = 'AIzaServerTest';
for (const k of ['GEMINI_API_KEYS', 'GEMINI_MODEL', 'GROQ_API_KEY', 'OLLAMA_URL', 'LLM_PROVIDER', 'MONGODB_URI', 'DEEPLX_URL', 'LIBRETRANSLATE_URL']) delete process.env[k];

// a Vietnamese answer that carries the block's own marker (Q0, Q1, …) so a wrong id mapping shows
const answerFor = (source) => `Đây là bản dịch tiếng Việt của đoạn ${source.split(' ')[0]} trong bài nghiên cứu này, với các kết quả và phương pháp được trình bày đầy đủ cho người đọc.`;
const block = (i) => ({ id: `blk-p1-${i}-abcdef`, type: 'paragraph', source: `Q${i} The study examines how the proposed method performs across several datasets and reports the results in detail for readers.` });
const blocks = [{ id: 'h1', type: 'heading', source: '1. Introduction' }, ...Array.from({ length: 90 }, (_, i) => block(i))];

let requests = [];
let gemini = () => null; // (url, items) => reply text, or { status, body }
globalThis.fetch = async (url, init) => {
  if (!/generateContent/.test(url)) return { ok: false, status: 404, json: async () => ({}) };
  const prompt = JSON.parse(init.body).contents[0].parts.at(-1).text;
  const items = JSON.parse(prompt.slice(prompt.lastIndexOf('\n[') + 1));
  requests.push({ model: /models\/([^:]+):/.exec(url)[1], items });
  const out = gemini(url, items);
  if (out && typeof out === 'object') return { ok: false, status: out.status, json: async () => out.body };
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: out }] } }] }) };
};
const good = (url, items) => JSON.stringify(items.map((x) => ({ id: x.id, translated: answerFor(x.source) })));

const checkAll = (out) => {
  assert.equal(out[0].translated, '1. Giới thiệu');
  out.slice(1).forEach((b, i) => assert.ok(b.translated.includes(`đoạn Q${i} `), `block ${i}: ${b.translated}`));
};

test('client: 90 paragraphs cost two requests, ids map back, the heading is not sent', async () => {
  const { translateBlocksWithGemini } = await import('../public/js/gemini-client.js?case=big');
  requests = [];
  gemini = good;
  const out = await translateBlocksWithGemini(blocks, { sourceLang: 'en', targetLang: 'vi', domain: 'general' });
  checkAll(out);
  assert.equal(requests.length, 2);
  assert.ok(requests.every((r) => r.items.every((x) => !/Introduction/.test(x.source) && x.id.length <= 3)));
});

test('client: a cut-off reply is salvaged and only the missing blocks are asked again', async () => {
  const { translateBlocksWithGemini } = await import('../public/js/gemini-client.js?case=cut');
  requests = [];
  let first = true;
  gemini = (url, items) => {
    const full = good(url, items);
    if (!first) return full;
    first = false;
    return full.slice(0, Math.floor(full.length / 2));
  };
  const out = await translateBlocksWithGemini(blocks, { sourceLang: 'en', targetLang: 'vi', domain: 'general' });
  checkAll(out);
  assert.equal(requests.length, 3);
  assert.ok(requests[2].items.length < 40, `retry carried ${requests[2].items.length} blocks`);
});

test('server: two requests for 90 paragraphs, and a spent daily quota moves to the next model', async () => {
  const { translateBlocks } = require('../lib/translator');
  requests = [];
  gemini = (url, items) => (/3\.8-flash/.test(url)
    ? { status: 429, body: { error: { message: 'quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } } }
    : good(url, items));
  const res = await translateBlocks(blocks, { sourceLang: 'en', targetLang: 'vi', domain: 'general', forceRetranslateFromSource: true });
  checkAll(res.blocks);
  assert.equal(res.engine, 'gemini-api');
  assert.equal(res.model, 'gemini-3.6-flash');
  assert.equal(res.blocks.filter((b) => b.translatedBy).length, 0);
  const used = requests.filter((r) => r.model !== 'gemini-3.8-flash');
  assert.ok(used.length <= 3, `${used.length} requests`); // 90 paragraphs of ~120 chars: two or three chunks
  assert.ok(requests.filter((r) => r.model === 'gemini-3.8-flash').length <= 2, 'the spent model is not asked for every chunk');
});
