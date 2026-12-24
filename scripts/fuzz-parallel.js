#!/usr/bin/env node
// Very large runs of the two property suites (fuzz.js and fuzz-deep.js), spread over the processor's threads.
//   node scripts/fuzz-parallel.js [cases per suite=100000000] [workers=threads-2] [--suite=fuzz|fuzz-deep] [--seed=N]
// The cases are cut into chunks of a million, each with its own seed; every chunk with a failure is listed with the command
// that repeats it, and a chunk that does not finish is counted as not run. --seed=N repeats a run (chunk k of the run uses N + k).
'use strict';
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const nums = args.filter((a) => /^\d+$/.test(a)).map(Number);
const CASES = nums[0] || 100000000;
const WORKERS = nums[1] || Math.max(1, os.availableParallelism() - 2);
const CHUNK = 1000000;
const only = (args.find((a) => a.startsWith('--suite=')) || '').slice(8);
const SUITES = ['fuzz', 'fuzz-deep'].filter((s) => !only || s === only);
const base = Number((args.find((a) => a.startsWith('--seed=')) || '').slice(7)) || Date.now() % 1000000;
const root = path.join(__dirname, '..');

const jobs = [];
for (const suite of SUITES) for (let at = 0; at < CASES; at += CHUNK) jobs.push({ suite, cases: Math.min(CHUNK, CASES - at), seed: base + jobs.length + 1 });
const totals = new Map(SUITES.map((s) => [s, { cases: 0, props: new Map() }]));
const lost = [];
const t0 = Date.now();
const fmt = (n) => n.toLocaleString('en-US');
const minutes = () => ((Date.now() - t0) / 60000).toFixed(1);

function read(job, out, err) {
  const head = /^cases=(\d+) properties=(\d+)/m.exec(out);
  if (!head) return lost.push({ ...job, why: (err || out).trim().slice(-300) || 'no output' });
  const total = totals.get(job.suite);
  const [ran, count] = [Number(head[1]), Number(head[2])];
  total.cases += ran;
  let index = 0;
  for (const line of out.split(/\r?\n/)) {
    const m = /^(ok {2}|FAIL) (.+?)(?: {2}\[(\d+) cases, \d+ ms\])?(?:: (\d+) (?:cases|failures), e\.g\. (.*))?$/.exec(line);
    if (!m) continue;
    const prop = total.props.get(m[2]) || { cases: 0, failed: 0 };
    prop.cases += m[3] ? Number(m[3]) : Math.floor(ran / count) + (index < ran % count ? 1 : 0);
    index++;
    if (m[1] === 'FAIL') {
      prop.failed += Number(m[4]) || 1;
      prop.example ||= m[5];
      (prop.repeat ||= []).push(`node scripts/${job.suite}.js ${job.cases} ${job.seed}`);
    }
    total.props.set(m[2], prop);
  }
  if (index !== count) lost.push({ ...job, why: `only ${index} of ${count} properties reported` });
}

let next = 0;
let finished = 0;
let step = 0;
function worker() {
  if (next >= jobs.length) return Promise.resolve();
  const job = jobs[next++];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join('scripts', `${job.suite}.js`), String(job.cases), String(job.seed)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    child.on('close', () => {
      read(job, out, err);
      finished++;
      if (Math.floor((finished * 20) / jobs.length) > step) {
        step = Math.floor((finished * 20) / jobs.length);
        const failed = [...totals.values()].reduce((n, t) => n + [...t.props.values()].reduce((m, p) => m + p.failed, 0), 0);
        console.log(`${step * 5}% (${finished}/${jobs.length} chunks, ${minutes()} min, ${fmt(failed)} failed cases, ${lost.length} chunks lost)`);
      }
      resolve();
    });
  }).then(worker);
}

(async () => {
  console.log(`${fmt(CASES)} cases per suite (${SUITES.join(', ')}), ${jobs.length} chunks, ${WORKERS} workers, first seed ${base + 1}`);
  await Promise.all(Array.from({ length: WORKERS }, worker));
  let failed = 0;
  let ran = 0;
  for (const [suite, t] of totals) {
    console.log(`\n${suite}: ${fmt(t.cases)} cases, ${t.props.size} properties`);
    ran += t.cases;
    for (const [name, p] of t.props) {
      failed += p.failed;
      console.log(`${p.failed ? 'FAIL' : 'ok  '} ${name}  [${fmt(p.cases)}]${p.failed ? `: ${fmt(p.failed)} failed, e.g. ${p.example}\n     repeat: ${p.repeat.slice(0, 20).join('\n             ')}` : ''}`);
    }
  }
  for (const l of lost.slice(0, 5)) console.log(`\nLOST chunk: node scripts/${l.suite}.js ${l.cases} ${l.seed}\n${l.why}`);
  console.log(`\nTOTAL ${fmt(ran)} cases run, ${fmt(failed)} failed, ${lost.length} chunks lost, ${minutes()} min`);
  process.exit(failed || lost.length ? 1 : 0);
})();
