// What the free engines must leave as printed (journal name, citation line, address, references), and the two rates of a
// health study, through the server's free path with a stand-in for Google's engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { keptByFreeEngine, subjectTerms } from '../public/js/free-engine-rules.mjs';
import { isClientBlockUnderTranslated } from '../public/js/untranslated.mjs';
import { restoreText } from '../public/js/device-translator.js';

const require = createRequire(import.meta.url);
process.env.WIKIMEDIA_HINTS = '0';
for (const k of ['GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GROQ_API_KEY', 'GROQ_API_KEYS', 'OLLAMA_URL', 'MONGODB_URI', 'DEEPLX_URL', 'LIBRETRANSLATE_URL']) delete process.env[k];

const sent = [];
globalThis.fetch = async (url, init) => {
  if (!/translate_a\/t\?/.test(url)) return { ok: false, status: 404, json: async () => ({}) };
  const texts = new URLSearchParams(init.body).getAll('q');
  sent.push(...texts);
  // "translates" by wrapping: the placeholders inside survive, as they do with the real engine
  // like the real engine, it sometimes writes "tỷ lệ" itself in front of a held rate
  return { ok: true, status: 200, json: async () => texts.map((q) => `Bản dịch tiếng Việt: ${q.replace(/[A-Za-z]+/g, 'ừ').replace(/§\s*\d+\s*§/g, (m) => `tỷ lệ ${m}`)}`) };
};
const { translateBlocks } = require('../lib/translator.js');

const at = (page, fsPct, colZone) => ({ page, fsPct, colZone });
const paper = [
  { id: 'journal', type: 'title', source: 'Parasitology', pdfLayout: at(1, 1.4, 'left') },
  { id: 'cite', type: 'paragraph', source: 'Cite this article: Mulenga GM, Chilongo K (2024). An evaluation of control strategies. Parasitology 151, 1269–1276.' },
  { id: 'label', type: 'affiliation', source: 'Corresponding author:' },
  { id: 'title', type: 'title', source: 'An evaluation of African animal trypanosomiasis control strategies', pdfLayout: at(1, 2.1, 'right') },
  { id: 'aff', type: 'affiliation', source: '1 Department of Veterinary Services, Research Station, Airport Road, Mfuwe, Zambia' },
  { id: 'body', type: 'paragraph', source: 'The prevalence of the disease was high and its incidence rose among infected cattle and patients.' },
  { id: 'ref', type: 'reference', source: 'Njiru ZK and Davila AM (2005) The use of ITS1 rDNA PCR. Parasitology Research 95, 186–192.' }
];

test('journal name, citation line, address and references are kept; the label and the article are not', () => {
  assert.deepEqual([...keptByFreeEngine(paper)].sort(), ['aff', 'cite', 'journal', 'ref']);
  // a part of the paper is judged against the whole of it
  assert.deepEqual([...keptByFreeEngine(paper.slice(0, 1), paper)], ['journal']);
});

test('a title cut in two, a sentence about a university and a short subtitle are translated', () => {
  const cut = [
    { id: 'a', type: 'title', source: 'Deep Learning', pdfLayout: at(1, 2.2, 'full') },
    { id: 'b', type: 'title', source: 'for Medical Image Analysis in Practice', pdfLayout: at(1, 2.2, 'full') },
    { id: 'c', type: 'title', source: 'A Survey', pdfLayout: at(1, 1.4, 'full') },
    { id: 'd', type: 'paragraph', source: '† This study was carried out at the University Hospital of Hue.', pdfLayout: at(1, 0.9, 'full') },
    { id: 'e', type: 'affiliation', source: 'J. Doe is with the Department of Physics, Example University.' }
  ];
  assert.deepEqual([...keptByFreeEngine(cut)], []);
});

test('the two rates are told apart in a health study only', () => {
  assert.ok(subjectTerms(paper).some((t) => t.source === 'prevalence' && t.target === 'tỷ lệ hiện mắc'));
  assert.deepEqual(subjectTerms([{ source: 'The prevalence of this design pattern grew with the incidence of errors.' }]), []);
  assert.ok(subjectTerms([], { domain: 'public-health' }).length > 0);
  assert.deepEqual(subjectTerms(paper, { targetLang: 'ja' }), []);
});

test('server free path: kept blocks come back as printed, are not sent out and do not count as missed', async () => {
  const res = await translateBlocks(paper, { sourceLang: 'en', targetLang: 'vi', domain: 'general' });
  const out = Object.fromEntries(res.blocks.map((b) => [b.id, b]));
  for (const id of ['journal', 'cite', 'aff']) {
    const b = out[id];
    assert.equal(b.translated, b.source, id);
    assert.equal(b.kept, true, id);
    assert.equal(b.translatedBy, 'fallback', id); // not stored as the model's work
    assert.equal(isClientBlockUnderTranslated(b, { sourceLang: 'en', targetLang: 'vi' }), false, id);
  }
  // a reference entry never reaches an engine, free or not: it is handed back like an author line
  assert.equal(out.ref.translated, out.ref.source);
  assert.equal(isClientBlockUnderTranslated(out.ref, { sourceLang: 'en', targetLang: 'vi' }), false);
  assert.notEqual(out.body.translated, out.body.source);
  assert.equal(out.body.kept, undefined);
  assert.match(out.body.translated, /tỷ lệ hiện mắc/i);
  assert.match(out.body.translated, /tỷ lệ mới mắc/i);
  assert.doesNotMatch(out.body.translated, /tỷ lệ tỷ lệ/i);
  assert.deepEqual(restoreText('Tỷ lệ §0§ của bệnh', ['tỷ lệ hiện mắc']).text, 'Tỷ lệ hiện mắc của bệnh');
  assert.ok(sent.every((q) => !/Cite this article|Airport Road|ITS1|prevalence|incidence/.test(q)) && !sent.includes('Parasitology'), sent.join(' | '));
});
