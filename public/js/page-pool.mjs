// Reading a long scanned PDF is mostly waiting for pdf.js, which decodes each page's pictures in its one worker: several seconds a page.
// On a strong computer, extra copies of the document, each with a worker of its own, draw the coming pages while the current one is read.
// The pages are still read one at a time and in order: only the drawing happens early.

let copiesHeldBy = null; // documents read at the same time do not each open copies: together they would take too much memory

/**
 * Hands out the drawn pages of a document in order.
 *
 *   draw(source, p)  opens and draws page p with that copy of the document; resolves to whatever the reader needs
 *   openCopy()       another copy of the same document, with a worker of its own
 *   workers          how many copies this computer can take (0: never open any)
 *
 * The document draws its own pages until two of them have been slow, so an ordinary text paper is never copied. take(p) is awaited
 * before the next call, and the page before it has been released by then: the copy that drew it goes on further ahead.
 * Only one reader has copies at a time.
 * A copy that fails or stops answering ends the reading ahead; the document draws the rest itself.
 */
export function drawAhead({ pdf, draw, openCopy, lastPage, workers = 0, slowMs = 1200, stuckMs = 120000 }) {
  const ahead = new Map(); // page number -> its drawing, under way in a copy
  let copies = [];
  let opening = null;
  let closed = !workers;
  let slow = 0;

  const close = () => {
    closed = true;
    ahead.clear();
    for (const copy of copies.splice(0)) Promise.resolve(copy.destroy()).catch(() => {});
    if (copiesHeldBy === close) copiesHeldBy = null;
  };

  const open = async () => {
    const opened = await Promise.allSettled(Array.from({ length: workers }, async () => openCopy()));
    copies = opened.filter((o) => o.status === 'fulfilled').map((o) => o.value);
    if (closed || copies.length < workers) close();
  };

  const inTime = (job) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no page after ${stuckMs / 1000} s`)), stuckMs);
    job.then(resolve, reject).finally(() => clearTimeout(timer));
  });

  return {
    async take(p) {
      // one page under way in each copy
      for (let q = p; q < p + copies.length && q <= lastPage; q++) {
        if (ahead.has(q)) continue;
        const job = draw(copies[q % copies.length], q);
        job.catch(() => {}); // awaited when its turn comes; one that is dropped must not count as an unhandled error
        ahead.set(q, job);
      }
      const job = ahead.get(p);
      if (job) {
        ahead.delete(p);
        try {
          return await inTime(job);
        } catch (err) {
          console.warn('Reading pages ahead stopped, going on one page at a time:', err);
          close();
        }
      }
      const started = performance.now();
      const drawn = await draw(pdf, p);
      if (!closed && !opening && performance.now() - started > slowMs && ++slow >= 2 && !copiesHeldBy && lastPage - p >= 4) {
        copiesHeldBy = close;
        opening = open().catch(close);
      }
      return drawn;
    },
    close
  };
}

/**
 * Runs fn with the text items under other font names. A copy of a document names the fonts its own way, while evidence that adds up
 * over the pages is kept by font name: a page a copy read is counted under the names the document itself gives.
 */
export function withFontNames(items, names, fn) {
  if (!names || names.length !== items.length) return fn();
  const kept = items.map((it) => it.fontName);
  items.forEach((it, i) => { it.fontName = names[i]; });
  try {
    return fn();
  } finally {
    items.forEach((it, i) => { it.fontName = kept[i]; });
  }
}
