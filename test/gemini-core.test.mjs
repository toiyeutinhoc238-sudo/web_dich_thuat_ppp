// Model chain, quota handling and reply salvage (public/js/gemini-core.mjs): the network is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  modelChain, thinkingConfigFor, geminiFailure, createModelState, salvageJsonItems, parseModelJson,
  generateContent, TRANSLATION_MODELS
} from '../public/js/gemini-core.mjs';

const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const ok = (text) => reply({ candidates: [{ content: { parts: [{ text }] } }] });
const daily = () => reply({ error: { message: 'You exceeded your current quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' }] }, { retryDelay: '16876s' }] } }, 429);
const minute = (s = 2) => reply({ error: { message: 'quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }, { retryDelay: `${s}s` }] } }, 429);
const modelOf = (url) => /models\/([^:]+):/.exec(url)[1];
const run = (fetchImpl, extra = {}) => generateContent({ apiKey: 'AIzaTest', models: modelChain(''), prompt: 'p', state: createModelState(), dead: createModelState(), fetchImpl, ...extra });

test('the model chain: retired names are replaced, the preferred model comes first', () => {
  assert.equal(modelChain('gemini-2.5-flash')[0], 'gemini-3.6-flash');
  assert.equal(modelChain('')[0], TRANSLATION_MODELS[0]);
  assert.equal(modelChain('gemini-3.1-flash-lite')[0], 'gemini-3.1-flash-lite');
  assert.equal(new Set(modelChain('gemini-3.6-flash')).size, modelChain('gemini-3.6-flash').length);
  assert.ok(modelChain('', { light: true })[0].includes('lite'));
});

test('thinking settings: level for 3.x (no "minimal" on 3.8), budget for 2.5', () => {
  assert.deepEqual(thinkingConfigFor('gemini-3.8-flash'), { thinkingLevel: 'low' });
  assert.deepEqual(thinkingConfigFor('gemini-3.6-flash'), { thinkingLevel: 'minimal' });
  assert.deepEqual(thinkingConfigFor('gemini-3.5-flash-lite'), { thinkingLevel: 'minimal' });
  assert.deepEqual(thinkingConfigFor('gemini-2.5-flash-lite'), { thinkingBudget: 0 });
});

test('a 429 is read as daily or per-minute, with the retry delay', () => {
  const d = geminiFailure(429, { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '16876s' }] });
  assert.equal(d.kind, 'daily');
  assert.equal(d.retryMs, 16876000);
  assert.equal(geminiFailure(429, { message: 'Please retry in 12.5s.' }).kind, 'minute');
  assert.equal(geminiFailure(400, { message: 'API key not valid' }).kind, 'auth');
  assert.equal(geminiFailure(503, {}).kind, 'overloaded');
});

test('salvage: complete items are kept from a cut-off or wrapped reply', () => {
  const cut = '[{"id":"1","translated":"Xin \\"chào\\" {a}"},{"id":"2","translated":"Hai"},{"id":"3","transl';
  assert.deepEqual(salvageJsonItems(cut).map((x) => x.id), ['1', '2']);
  assert.equal(salvageJsonItems(cut)[0].translated, 'Xin "chào" {a}');
  assert.deepEqual(salvageJsonItems('{"items":[{"id":"1","translated":"a"}]}').map((x) => x.id), ['1']);
  assert.deepEqual(salvageJsonItems('no json here'), []);
  assert.deepEqual(parseModelJson('```json\n[{"a":1}]\n```'), [{ a: 1 }]);
});

test('a model out of its daily quota is left for the next one and not asked again', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(modelOf(url));
    return modelOf(url) === 'gemini-3.8-flash' ? daily() : ok('[{"id":"1","translated":"x"}]');
  };
  const state = createModelState();
  const dead = createModelState();
  const first = await generateContent({ apiKey: 'AIzaTest', models: modelChain(''), prompt: 'p', state, dead, fetchImpl });
  assert.equal(first.model, 'gemini-3.6-flash');
  const second = await generateContent({ apiKey: 'AIzaTest', models: modelChain(''), prompt: 'p', state, dead, fetchImpl });
  assert.equal(second.model, 'gemini-3.6-flash');
  assert.deepEqual(calls, ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.6-flash']);
});

test('every model out of daily quota: the error says so and no wait happens', async () => {
  let n = 0;
  const waits = [];
  await assert.rejects(run(async () => { n++; return daily(); }, { sleep: async (ms) => waits.push(ms) }), (e) => e.kind === 'daily');
  assert.equal(n, TRANSLATION_MODELS.length);
  assert.equal(waits.length, 0);
});

test('every model only waiting for its minute window: wait, then answer', async () => {
  let n = 0;
  const waits = [];
  let t = 0;
  const state = createModelState(() => t);
  const out = await generateContent({
    apiKey: 'AIzaTest', models: ['gemini-3.6-flash'], prompt: 'p', state, dead: createModelState(),
    sleep: async (ms) => { waits.push(ms); t += ms; },
    fetchImpl: async () => (n++ === 0 ? minute(3) : ok('"y"'))
  });
  assert.equal(out.value, 'y');
  assert.ok(waits[0] >= 3000 && waits[0] < 4000, String(waits));
});

test('a rejected thinking setting is retried without it; an API key on the wrong host moves to the other', async () => {
  const seen = [];
  const out = await run(async (url, init) => {
    const cfg = JSON.parse(init.body).generationConfig;
    seen.push([new URL(url).host.split('.')[0], Boolean(cfg.thinkingConfig)]);
    if (url.includes('aiplatform')) return reply({ error: { message: 'API has not been used' } }, 403);
    if (cfg.thinkingConfig) return reply({ error: { message: 'Unknown name "thinkingLevel"' } }, 400);
    return ok('[]');
  }, { apiKey: 'AQ.vertexKey' });
  assert.deepEqual(out.value, []);
  assert.deepEqual(seen, [['aiplatform', true], ['generativelanguage', true], ['generativelanguage', false]]);
});

test('a bad key is not retried across models', async () => {
  let n = 0;
  await assert.rejects(run(async () => { n++; return reply({ error: { message: 'API key not valid' } }, 400); }), (e) => e.kind === 'auth');
  assert.equal(n, 1);
});

test('a cut-off JSON answer keeps the finished items when salvage is asked for', async () => {
  const cut = '[{"id":"1","translated":"a"},{"id":"2","trans';
  const out = await run(async () => ok(cut), { salvage: true });
  assert.deepEqual(out.value, [{ id: '1', translated: 'a' }]);
  await assert.rejects(run(async () => ok(cut)), (e) => e.kind === 'parse');
});
