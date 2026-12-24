// The click-to-file behaviour of the browser PDF export: finished files are kept, a click never waits behind a stale
// background build, and the server is used only when the browser really cannot build the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPdfExporter, exportKey } from '../public/js/pdf-export.js';

const docOf = (id, translated = 'Xin chào') => ({
  id,
  title: `Paper ${id}`,
  targetLang: 'vi',
  blocks: [{ id: 'b1', type: 'paragraph', source: 'Hello', translated, pdfLayout: { page: 1, xPct: 10, yPct: 10, wPct: 50, hPct: 5 } }]
});

/** A stand-in for the worker: `answer(message, send)` decides what comes back. */
function fakeWorkers(answer) {
  const made = [];
  const makeWorker = () => {
    const worker = {
      terminated: false,
      sent: [],
      onmessage: null,
      onerror: null,
      postMessage(message) {
        worker.sent.push(message);
        setImmediate(() => answer(message, (data) => !worker.terminated && worker.onmessage({ data: { id: message.id, ...data } })));
      },
      terminate() {
        worker.terminated = true;
      }
    };
    made.push(worker);
    return worker;
  };
  return { made, makeWorker, sent: () => made.flatMap((w) => w.sent) };
}

const succeed = (message, send) => {
  const bytes = new TextEncoder().encode(`%PDF ${message.cmd} ${message.doc.title}`);
  send({ type: 'done', result: { bytes, filename: `${message.cmd}.pdf`, blocksPlaced: 1 } });
};

function exporter(workers, extra = {}) {
  const server = [];
  const ex = createPdfExporter({
    getPdfBytes: async () => new Uint8Array([37, 80, 68, 70, 45]).buffer,
    composeFigures: async () => ({}),
    serverExport: async (doc, opts) => {
      server.push({ doc: doc.id, ...opts });
      return { blob: new Blob(['server']), filename: 'server.pdf' };
    },
    makeWorker: workers.makeWorker,
    ...extra
  });
  return { ex, server };
}

test('a finished file is kept: the next click does not build again, an edit does', async () => {
  const workers = fakeWorkers(succeed);
  const { ex, server } = exporter(workers);
  const doc = docOf('a');
  assert.equal(ex.isReady(doc), false);
  const first = await ex.exportPdf(doc);
  assert.equal(ex.isReady(doc), true);
  assert.equal(await ex.exportPdf(doc), first);
  assert.equal(workers.sent().length, 1);
  const edited = docOf('a', 'Chào bạn');
  assert.notEqual(exportKey(edited), exportKey(doc));
  assert.equal(ex.isReady(edited), false);
  await ex.exportPdf(edited);
  assert.equal(workers.sent().length, 2);
  assert.equal(server.length, 0);
});

test('the file prepared in the background is the one a click gets; two clicks share one build', async () => {
  const workers = fakeWorkers(succeed);
  const { ex } = exporter(workers);
  const doc = docOf('a');
  assert.equal(await ex.prepare(doc), true);
  await ex.exportPdf(doc);
  assert.equal(workers.sent().length, 1);
  const other = docOf('b');
  const [x, y] = await Promise.all([ex.exportPdf(other), ex.exportPdf(other)]);
  assert.equal(x, y);
  assert.equal(workers.sent().length, 2);
});

test('bilingual reuses the translated file and only adds the side-by-side step', async () => {
  const workers = fakeWorkers(succeed);
  const { ex } = exporter(workers);
  const doc = docOf('a');
  await ex.prepare(doc);
  const file = await ex.exportPdf(doc, { bilingual: true });
  assert.equal(file.filename, 'spread.pdf');
  assert.deepEqual(workers.sent().map((m) => m.cmd), ['build', 'spread']);
});

test('a browser that cannot build the file falls back to the server; a document error does not', async () => {
  const broken = fakeWorkers((m, send) => send({ type: 'error', message: 'importScripts failed' }));
  const { ex, server } = exporter(broken);
  const stages = [];
  const file = await ex.exportPdf(docOf('a'), { onProgress: (v, stage) => stages.push(stage) });
  assert.equal(file.filename, 'server.pdf');
  assert.equal(server.length, 1);
  assert.ok(stages.includes('server'));

  const refuses = fakeWorkers((m, send) => send({ type: 'error', message: 'chưa có bản dịch', statusCode: 422 }));
  const second = exporter(refuses);
  await assert.rejects(second.ex.exportPdf(docOf('b')), /chưa có bản dịch/);
  assert.equal(second.server.length, 0);
});

test('background preparation never uses the server', async () => {
  const broken = fakeWorkers((m, send) => send({ type: 'error', message: 'out of memory' }));
  const { ex, server } = exporter(broken);
  assert.equal(await ex.prepare(docOf('a')), false);
  assert.equal(server.length, 0);
});

test('a worker that stops answering is dropped instead of waiting forever', async () => {
  const silent = fakeWorkers(() => {});
  const { ex, server } = exporter(silent, { stallMs: 60 });
  const file = await ex.exportPdf(docOf('a'));
  assert.equal(file.filename, 'server.pdf');
  assert.equal(server.length, 1);
  assert.equal(silent.made[0].terminated, true);
});

test('a click does not wait behind a background build of another document', async () => {
  const workers = fakeWorkers((m, send) => {
    if (m.doc.title !== 'Paper slow') succeed(m, send); // the background one never finishes
  });
  const { ex, server } = exporter(workers);
  const background = ex.prepare(docOf('slow'));
  await new Promise((r) => setTimeout(r, 30));
  const file = await ex.exportPdf(docOf('b'));
  assert.equal(file.filename, 'build.pdf');
  assert.equal(await background, false);
  assert.equal(workers.made.length, 2);
  assert.equal(workers.made[0].terminated, true);
  assert.equal(server.length, 0);
});
