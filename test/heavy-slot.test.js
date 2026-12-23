'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLimiter } = require('../lib/heavy-slot');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('runs jobs one at a time and keeps the order', async () => {
  const lim = createLimiter(1, 5);
  const log = [];
  let active = 0;
  let maxActive = 0;
  const job = (name, ms) => lim.run(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    log.push('start ' + name);
    await sleep(ms);
    log.push('end ' + name);
    active--;
    return name;
  });
  const res = await Promise.all([job('a', 30), job('b', 5), job('c', 5)]);
  assert.deepEqual(res, ['a', 'b', 'c']);
  assert.equal(maxActive, 1);
  assert.deepEqual(log, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
});

test('a full queue answers SERVER_BUSY (503) instead of piling up', async () => {
  const lim = createLimiter(1, 1);
  const slow = lim.run(() => sleep(40)); // running
  const queued = lim.run(() => sleep(1)); // waiting
  await assert.rejects(lim.run(() => 1), (e) => e.code === 'SERVER_BUSY' && e.statusCode === 503);
  await Promise.all([slow, queued]);
  assert.equal(await lim.run(() => 'free again'), 'free again');
  await sleep(0);
  assert.deepEqual(lim.stats(), { running: 0, queued: 0 });
});

test('a failing job does not block the next one', async () => {
  const lim = createLimiter(1, 3);
  await assert.rejects(lim.run(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await lim.run(() => 7), 7);
});
