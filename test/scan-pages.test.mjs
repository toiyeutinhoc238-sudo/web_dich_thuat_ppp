// Pages that are only pictures are read by OCR during translation: their words take the place of the picture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readScanPages, inOriginalOrder } from '../public/js/scan-pages.mjs';
import { buildBlocksFromPageOcr } from '../public/js/pdf-hard-shield.js';

const para = (id, page, source = id) => ({ id, type: 'paragraph', source, pdfLayout: { page, xPct: 10, yPct: 10, wPct: 80, hPct: 5 } });
const scan = (page) => ({ id: `pdf-t-p${page}-bscan`, type: 'figure', isPageScan: true, source: '', pdfLayout: { page, xPct: 0, yPct: 0, wPct: 100, hPct: 100 } });
const toBlocks = (items, page, block) => buildBlocksFromPageOcr(items, page, block.id.replace(/-p\d+-bscan$/, ''));
const imageOf = (b) => `picture of page ${b.pdfLayout.page}`;

test('a read page replaces its picture and the stamp on it, in the place of the page', async () => {
  const blocks = [para('a', 1), scan(2), para('stamp', 2, 'NII-Electronic Library Service'), para('c', 3)];
  const asked = [];
  const r = await readScanPages(blocks, { imageOf, toBlocks, ocrPage: async (url) => (asked.push(url), [{ type: 'heading', text: 'Results' }, { type: 'paragraph', text: 'The words of the page.' }]) });
  assert.deepEqual(asked, ['picture of page 2']);
  assert.deepEqual(r.blocks.map((b) => b.source), ['a', 'Results', 'The words of the page.', 'c']);
  assert.deepEqual([r.read, r.unread], [1, 0]);
  assert.deepEqual(r.blocks[1].id, 'pdf-t-p2-ocr1');
  assert.equal(r.blocks[1].ocrRecovered, true);
});

test('a page that cannot be read keeps its picture; running out of OCR stops asking', async () => {
  const blocks = [scan(1), scan(2), scan(3), scan(4)];
  let calls = 0;
  const r = await readScanPages(blocks, {
    imageOf,
    toBlocks,
    concurrency: 1,
    ocrPage: async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('could not read'), { transient: true });
      if (calls === 2) return [{ type: 'paragraph', text: 'Page two.' }];
      throw Object.assign(new Error('out of OCR'), { code: 'OCR_DAILY_LIMIT', status: 429 });
    }
  });
  assert.equal(calls, 3, 'the fourth page is not asked for');
  assert.deepEqual(r.blocks.map((b) => (b.isPageScan ? `picture ${b.pdfLayout.page}` : b.source)), ['picture 1', 'Page two.', 'picture 3', 'picture 4']);
  assert.deepEqual([r.read, r.unread], [1, 3]);
});

test('a lost session is not swallowed, a document without scans is left alone', async () => {
  await assert.rejects(readScanPages([scan(1)], { imageOf, toBlocks, ocrPage: async () => { throw Object.assign(new Error('sign in'), { status: 401 }); } }), /sign in/);
  const blocks = [para('a', 1)];
  const r = await readScanPages(blocks, { imageOf, toBlocks, ocrPage: async () => assert.fail('no page to read') });
  assert.equal(r.blocks, blocks);
});

test('pages read while split paragraphs were joined end up where their page was', () => {
  const original = [para('a', 1), scan(2), para('b', 3), para('c', 3)];
  // the step worked on a list in which "c" had been joined to "b", read page 2, and hands both halves back
  const result = [para('a', 1), ...buildBlocksFromPageOcr([{ text: 'read' }], 2, 'pdf-t'), { ...para('b', 3), translated: 'B' }, { ...para('c', 3), translated: 'C' }];
  const out = inOriginalOrder(original, result);
  assert.deepEqual(out.map((b) => b.source), ['a', 'read', 'b', 'c']);
  assert.equal(out[2].translated, 'B');
});

test('many blocks read from one page do not lie on each other', () => {
  const items = Array.from({ length: 45 }, (_, i) => ({ type: i ? 'paragraph' : 'title', text: 'word '.repeat(1 + (i % 7) * 12) }));
  const out = buildBlocksFromPageOcr(items, 3, 'pdf-t');
  assert.equal(out.length, 45);
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1].pdfLayout;
    assert.ok(out[i].pdfLayout.yPct >= a.yPct + a.hPct - 0.05, `block ${i} overlaps the one before`);
  }
  const last = out.at(-1).pdfLayout;
  assert.ok(last.yPct + last.hPct <= 94.5);
});
