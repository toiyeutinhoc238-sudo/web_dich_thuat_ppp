import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { checkAcademicGrammar } = createRequire(import.meta.url)('../lib/grammar-vale.js');

test('the whole document is checked, not only its first paragraphs', async () => {
  const blocks = Array.from({ length: 120 }, (_, i) => ({ id: `b${i}`, type: 'paragraph', source: `Paragraph ${i}.`, translated: `Đây là là đoạn văn số ${i} .` }));
  blocks.push({ id: 'left', type: 'paragraph', source: 'Not translated yet , so it is left alone.', translated: '' });
  const res = await checkAcademicGrammar(blocks, 'vi');
  assert.equal(res.checkedBlocks, 120);
  assert.equal(res.fixes.length, 120);
  assert.equal(res.fixes[119].fixed, 'Đây là đoạn văn số 119.');
  assert.equal(res.ltCheckedBlocks, undefined); // LanguageTool has no Vietnamese
});

test('LanguageTool gets a few large requests and its matches land in the right paragraphs', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const text = new URLSearchParams(opts.body).get('text');
    sent.push(text);
    const matches = [...text.matchAll(/teh|Vasvani/g)].map((m) => ({
      offset: m.index,
      length: m[0].length,
      replacements: [{ value: m[0] === 'teh' ? 'the' : 'Vaseline' }],
      rule: { id: 'SPELL', issueType: 'misspelling' }
    }));
    return { ok: true, json: async () => ({ matches }) };
  });
  const blocks = Array.from({ length: 100 }, (_, i) => ({
    id: `b${i}`,
    type: 'paragraph',
    source: 'x',
    translated: `Block ${i}: Vasvani shows that teh model [1] works. ${'More words follow here. '.repeat(15)}`
  }));
  const res = await checkAcademicGrammar(blocks, 'en');
  assert.ok(sent.length >= 2 && sent.length <= 3, `requests: ${sent.length}`);
  assert.ok(sent.every((s) => Buffer.byteLength(s) <= 20000));
  assert.equal(res.ltCheckedBlocks, 100);
  assert.equal(res.fixes.length, 100);
  // the spelling is corrected, the name is only reported, the citation survives
  assert.ok(res.fixes[57].fixed.startsWith('Block 57: Vasvani shows that the model [1] works.'));
  assert.equal(res.issueCount, 200);
});

test('when LanguageTool refuses, the local rules still stand', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  const res = await checkAcademicGrammar([{ id: 'b1', type: 'paragraph', source: 'x', translated: 'We don\'t know why this happens here.' }], 'en');
  assert.equal(res.engine, 'vale-academic');
  assert.equal(res.ltCheckedBlocks, 0);
  assert.equal(res.fixes[0].fixed, 'We do not know why this happens here.');
});
