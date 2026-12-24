// A short block (here the end of a sentence) must never receive other paragraphs. Seen on a real page: "tôi”]" came back
// from the model with half a page of English, which was then drawn in its tiny box over everything else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isRunawayTranslation } from '../public/js/translation-checks.mjs';
import { isClientBlockUnderTranslated } from '../public/js/untranslated.mjs';
import { lookupTmBlocks, storeTmBlocks } from '../public/js/translation-memory.js';

const require = createRequire(import.meta.url);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runaway-'));
Object.assign(process.env, { PPP_DATA_DIR: dataDir, WIKIMEDIA_HINTS: '0', GEMINI_API_KEY: 'AIzaServerTest' });
for (const k of ['GEMINI_API_KEYS', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_API_KEYS', 'OLLAMA_URL', 'LLM_PROVIDER', 'MONGODB_URI', 'DEEPLX_URL', 'LIBRETRANSLATE_URL']) delete process.env[k];
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const LONG = 'b) Verb Phrase (VP) describes a verb phrase, a sequence of words containing verbs and their complements. '.repeat(8).trim();

let requests = [];
let answerFragment = () => 'me”]';
globalThis.fetch = async (url, init) => {
  if (!/generateContent/.test(url)) return { ok: false, status: 404, json: async () => ({}) }; // the free engine is unreachable
  const prompt = JSON.parse(init.body).contents[0].parts.at(-1).text;
  const items = JSON.parse(prompt.slice(prompt.lastIndexOf('\n[') + 1));
  requests.push(items);
  const out = items.map((x) => ({
    id: x.id,
    translated: x.source.startsWith('tôi') ? answerFragment(items) : x.source.startsWith('a)')
      ? 'a) Noun Phrase (NP) describes a noun phrase, for example: He is [“a good friend of'
      : 'b) Verb Phrase (VP) describes a verb phrase, a sequence of words containing verbs and their complements.'
  }));
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }) };
};

const page = () => [
  { id: 'a', type: 'paragraph', source: 'a) Noun Phrase (NP) Mô tả một cụm danh từ ví dụ Anh ấy là [“người bạn tốt của' },
  { id: 'f', type: 'paragraph', source: 'tôi”]' },
  { id: 'b', type: 'paragraph', source: 'b) Verb Phrase (VP) Mô tả một cụm động từ, là một dãy các từ bao gồm các động từ và các từ bổ trợ.' }
];
const options = { sourceLang: 'vi', targetLang: 'en', domain: 'general' };

test('an answer many times longer than its block is recognised, honest expansions are not', () => {
  assert.ok(isRunawayTranslation('tôi”]', LONG));
  assert.ok(isRunawayTranslation('b) Verb Phrase (VP )', LONG));
  const honest = [['tôi”]', 'of mine”]'], ['KQ:', 'Results of the study:'], ['摘要', 'Abstract'], ['本研究', 'The present study'],
    ['ĐH, CĐ, THCS', 'universities, colleges and lower secondary schools'], ['Xem hình 2.', 'See Figure 2.']];
  for (const [src, dst] of honest) assert.ok(!isRunawayTranslation(src, dst), `${src} -> ${dst}`);
  // such a block counts as still to be translated
  assert.ok(isClientBlockUnderTranslated({ id: 'f', type: 'paragraph', source: 'tôi”]', translated: LONG }, options));
});

test('the translation memory neither keeps nor serves such an answer', async () => {
  const b = { id: 'x', type: 'paragraph', source: 'b) Verb Phrase (VP )', translated: LONG };
  await storeTmBlocks([b], options);
  assert.equal((await lookupTmBlocks([b], options)).hitCount, 0);
});

test('server: a fragment answered with other paragraphs is asked for again on its own', async () => {
  const { translateBlocks } = require('../lib/translator');
  requests = [];
  answerFragment = (items) => (items.length > 1 ? LONG : 'me”]');
  const res = await translateBlocks(page(), { ...options, skipCache: true });
  assert.equal(res.blocks[1].translated, 'me”]');
  assert.equal(requests[1].length, 1, 'the retry carries the fragment alone');
});

test('server: when every answer runs away, the block stays as printed, on this call and from the cache', async () => {
  const { translateBlocks } = require('../lib/translator');
  answerFragment = () => LONG;
  // another fragment (nothing cached for it), in a saved document that already holds a runaway answer
  const blocks = page().map((b) => (b.id === 'f' ? { ...b, source: 'tôi đấy”]', translated: LONG } : b));
  for (const run of [1, 2]) {
    const res = await translateBlocks(blocks, options);
    assert.equal(res.blocks[1].translated, 'tôi đấy”]', `run ${run}`);
    assert.match(res.blocks[2].translated, /verb phrase/);
  }
});

test('browser AI: a fragment answered with other paragraphs is asked for again and never keeps one', async () => {
  globalThis.localStorage = { getItem: () => 'AIzaBrowserTest', setItem() {}, removeItem() {} };
  const { translateBlocksWithGemini } = await import('../public/js/gemini-client.js');
  requests = [];
  answerFragment = () => LONG;
  const blocks = page().map((b) => (b.id === 'f' ? { ...b, translated: LONG } : b)); // what an earlier run left in it
  const out = await translateBlocksWithGemini(blocks, options);
  assert.equal(out[1].translated, 'tôi”]');
  assert.match(out[2].translated, /verb phrase/);
  assert.equal(requests[1].length, 1, 'the retry carries the fragment alone');
});
