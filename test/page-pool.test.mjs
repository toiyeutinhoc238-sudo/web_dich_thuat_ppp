// Reading pages ahead in copies of a document (page-pool.mjs): order, one page under way per copy, and going on alone when a copy fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawAhead, withFontNames } from '../public/js/page-pool.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A pretend document: draw() takes a moment, and notes who drew each page and how many a copy ever had under way at once. */
function pretend({ fails = () => false, hangs = () => false, copyFails = () => false } = {}) {
  const log = { drawnBy: new Map(), copies: [], busy: new Map(), most: 0 };
  const pdf = { name: 'document' };
  const openCopy = async () => {
    const n = log.copies.length;
    const copy = { name: `copy ${n}`, destroyed: false, destroy: async () => { copy.destroyed = true; } };
    log.copies.push(copy);
    if (copyFails(n)) throw new Error('no worker');
    return copy;
  };
  const draw = async (source, p) => {
    log.busy.set(source, (log.busy.get(source) || 0) + 1);
    log.most = Math.max(log.most, log.busy.get(source));
    await sleep(8);
    if (fails(source, p)) throw new Error('broken copy');
    if (hangs(source, p)) await new Promise(() => {});
    log.busy.set(source, log.busy.get(source) - 1);
    log.drawnBy.set(p, source.name);
    return { p, by: source.name };
  };
  return { log, pdf, draw, openCopy };
}

async function readAll(reader, n) {
  const pages = [];
  for (let p = 1; p <= n; p++) {
    pages.push(await reader.take(p));
    await sleep(2); // the page is read
  }
  reader.close();
  return pages;
}
const inOrder = (pages) => pages.map((page) => page.p);
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);

test('after two slow pages the coming ones are drawn in the copies, one each at a time, and handed out in order', async () => {
  const fake = pretend();
  const pages = await readAll(drawAhead({ ...fake, lastPage: 12, workers: 3, slowMs: 1 }), 12);
  assert.deepEqual(inOrder(pages), upTo(12));
  assert.deepEqual(pages.slice(0, 2).map((page) => page.by), ['document', 'document']);
  assert.ok(pages.slice(3).every((page) => page.by.startsWith('copy')), JSON.stringify(pages.map((page) => page.by)));
  assert.equal(fake.log.copies.length, 3);
  assert.equal(fake.log.most, 1);
  assert.ok(fake.log.copies.every((copy) => copy.destroyed));
});

test('a paper of quick pages, a weak computer or a short rest of the paper: no copy is opened', async () => {
  for (const settings of [{ lastPage: 12, workers: 3, slowMs: 60000 }, { lastPage: 12, workers: 0, slowMs: 1 }, { lastPage: 5, workers: 3, slowMs: 1 }]) {
    const fake = pretend();
    const pages = await readAll(drawAhead({ ...fake, ...settings }), settings.lastPage);
    assert.deepEqual(inOrder(pages), upTo(settings.lastPage));
    assert.equal(fake.log.copies.length, 0, JSON.stringify(settings));
  }
});

test('a copy that fails, stops answering or cannot be opened: the document draws the rest itself', async () => {
  const cases = {
    'a page fails in a copy': { fails: (source, p) => source.name.startsWith('copy') && p === 6 },
    'a copy stops answering': { hangs: (source, p) => source.name.startsWith('copy') && p === 6 },
    'a copy cannot be opened': { copyFails: (n) => n === 1 }
  };
  for (const [name, trouble] of Object.entries(cases)) {
    const fake = pretend(trouble);
    const warn = console.warn;
    console.warn = () => {};
    try {
      const pages = await readAll(drawAhead({ ...fake, lastPage: 12, workers: 2, slowMs: 1, stuckMs: 100 }), 12);
      assert.deepEqual(inOrder(pages), upTo(12), name);
      assert.ok(pages.slice(7).every((page) => page.by === 'document'), `${name}: ${JSON.stringify(pages.map((page) => page.by))}`);
      assert.ok(fake.log.copies.every((copy) => copy.destroyed || trouble.copyFails?.(fake.log.copies.indexOf(copy))), name);
    } finally {
      console.warn = warn;
    }
  }
});

test('two documents read at once: only one of them has copies, the other gets them after it is done', async () => {
  const first = pretend();
  const second = pretend();
  const a = drawAhead({ ...first, lastPage: 12, workers: 2, slowMs: 1 });
  const b = drawAhead({ ...second, lastPage: 30, workers: 2, slowMs: 1 });
  for (let p = 1; p <= 8; p++) {
    await a.take(p);
    await b.take(p);
  }
  assert.equal(first.log.copies.length, 2);
  assert.equal(second.log.copies.length, 0);
  a.close();
  for (let p = 9; p <= 16; p++) {
    await b.take(p);
    await sleep(2);
  }
  assert.equal(second.log.copies.length, 2);
  b.close();
});

test('the items of a page a copy read are counted under the font names of the document, then get their own names back', () => {
  const items = [{ fontName: 'g_d2_f1' }, { fontName: 'g_d2_f2' }];
  const seen = withFontNames(items, ['g_d1_f4', 'g_d1_f7'], () => items.map((it) => it.fontName));
  assert.deepEqual(seen, ['g_d1_f4', 'g_d1_f7']);
  assert.deepEqual(items.map((it) => it.fontName), ['g_d2_f1', 'g_d2_f2']);
  assert.deepEqual(withFontNames(items, null, () => items.map((it) => it.fontName)), ['g_d2_f1', 'g_d2_f2']);
  assert.deepEqual(withFontNames(items, ['other'], () => items.map((it) => it.fontName)), ['g_d2_f1', 'g_d2_f2']);
});
