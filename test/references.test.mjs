// The reference list stays in the language it was printed in (the owner's choice, and academic custom): its entries are
// never sent to the model. Also: the claim-strength rules travel with every request into Vietnamese.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isReferenceEntry } from '../public/js/translation-checks.mjs';
import { isClientSkippedBlock } from '../public/js/untranslated.mjs';

const require = createRequire(import.meta.url);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'references-'));
Object.assign(process.env, { PPP_DATA_DIR: dataDir, WIKIMEDIA_HINTS: '0', GEMINI_API_KEY: 'AIzaServerTest' });
for (const k of ['GEMINI_API_KEYS', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_API_KEYS', 'OLLAMA_URL', 'LLM_PROVIDER', 'MONGODB_URI', 'DEEPLX_URL', 'LIBRETRANSLATE_URL']) delete process.env[k];
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

let prompts = [];
globalThis.fetch = async (url, init) => {
  if (!/generateContent/.test(url)) return { ok: false, status: 404, json: async () => ({}) };
  const prompt = JSON.parse(init.body).contents[0].parts.at(-1).text;
  prompts.push(prompt);
  const items = JSON.parse(prompt.slice(prompt.lastIndexOf('\n[') + 1));
  const out = items.map((x) => ({ id: x.id, translated: `Bản dịch của đoạn số ${x.id}.` }));
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }) };
};

const ENTRIES = [
  'Smith, J. and Doe, A. (2020). Sleep and screen time in older adults. Journal of Sleep Research, 29(4), 112–121.',
  'A. Vaswani, N. Shazeer, N. Parmar et al., "Attention is all you need," in Advances in Neural Information Processing Systems, vol. 30.',
  'World Health Organization. Global status report on road safety. Geneva: WHO; 2023. https://www.who.int/publications',
  'Nguyễn Văn An (2019). Ứng dụng học máy trong nông nghiệp. Tạp chí Khoa học, số 5, tr. 12-20.',
  // the second half of an entry cut by a column break: short, no mark of its own
  'in patients with diabetes: a systematic review. Diabetes Care'
];
// an appendix the layout engine did not recognise: every block after "References" is typed as one
const PROSE = 'The questionnaire was given to every participant before the first session and again after the last one. Each answer was rated on a five point scale by two readers who did not know which group the participant belonged to.';

const page = () => [
  { id: 'h', type: 'heading', source: 'References' },
  { id: 'p', type: 'paragraph', source: 'The results suggest that screen time is associated with poorer sleep.' },
  ...ENTRIES.map((source, i) => ({ id: `r${i}`, type: 'reference', source })),
  { id: 'x', type: 'reference', source: PROSE }
];
const options = { sourceLang: 'en', targetLang: 'vi', domain: 'general' };
const sent = () => prompts.map((p) => p.slice(p.lastIndexOf('\n[') + 1)).join('\n');

test('a reference entry is told apart from prose typed as a reference', () => {
  for (const source of ENTRIES) assert.ok(isReferenceEntry({ type: 'reference', source }), source);
  assert.ok(!isReferenceEntry({ type: 'reference', source: PROSE }));
  assert.ok(!isReferenceEntry({ type: 'paragraph', source: ENTRIES[0] }), 'only the reference section');
  assert.ok(isClientSkippedBlock({ type: 'reference', source: ENTRIES[0] }, 'vi'), 'never counted as untranslated');
});

test('server: entries are not sent and come back as printed, even when an older run had translated them', async () => {
  const { translateBlocks } = require('../lib/translator');
  prompts = [];
  const blocks = page().map((b) => (b.id === 'r0' ? { ...b, translated: 'Giấc ngủ và thời gian dùng màn hình.' } : b));
  const res = await translateBlocks(blocks, { ...options, skipCache: true });
  for (const [i, source] of ENTRIES.entries()) assert.equal(res.blocks[2 + i].translated, source);
  assert.match(res.blocks.at(-1).translated, /^Bản dịch/, 'prose in that section is still translated');
  assert.doesNotMatch(sent(), /Journal of Sleep Research|Attention is all you need/);
  assert.match(prompts[0], /never "gây ra"/);
});

test('browser AI: entries are not sent and come back as printed', async () => {
  globalThis.localStorage = { getItem: () => 'AIzaBrowserTest', setItem() {}, removeItem() {} };
  const { translateBlocksWithGemini } = await import('../public/js/gemini-client.js');
  prompts = [];
  const out = await translateBlocksWithGemini(page(), options);
  for (const [i, source] of ENTRIES.entries()) assert.equal(out[2 + i].translated, source);
  assert.match(out.at(-1).translated, /^Bản dịch/);
  assert.doesNotMatch(sent(), /Journal of Sleep Research/);
  assert.match(prompts[0], /never "gây ra"/);
});
