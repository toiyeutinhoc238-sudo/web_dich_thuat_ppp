'use strict';

/**
 * Runs memory-hungry jobs (in-place PDF export, PDF repair: MuPDF WASM + pdf-lib) one or a few at a time.
 * On a 512 MB instance two exports at once can push the process over the limit, so the extra callers wait in a short queue
 * and, when even the queue is full, get a "busy" answer they can retry instead of taking the whole server down.
 */
function createLimiter(maxRunning = 1, maxQueued = 4) {
  let running = 0;
  const queue = [];

  const next = () => {
    while (running < maxRunning && queue.length) {
      const job = queue.shift();
      running++;
      Promise.resolve()
        .then(job.fn)
        .then(job.resolve, job.reject)
        .finally(() => {
          running--;
          next();
        });
    }
  };

  /** @returns {Promise<*>} result of fn; rejects with err.code === 'SERVER_BUSY' (statusCode 503) when the queue is full */
  function run(fn) {
    if (running >= maxRunning && queue.length >= maxQueued) {
      const err = new Error('Máy chủ đang xử lý nhiều file nặng. Vui lòng thử lại sau ít giây.');
      err.code = 'SERVER_BUSY';
      err.statusCode = 503;
      return Promise.reject(err);
    }
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
  }

  return { run, stats: () => ({ running, queued: queue.length }) };
}

module.exports = { createLimiter };
