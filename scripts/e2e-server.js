#!/usr/bin/env node
/**
 * End-to-end check of the heavy server routes under a memory cap that mimics a 512 MB Render instance.
 *
 *   node scripts/e2e-server.js [--repair a.pdf b.pdf ...] [--export file.pdf doc.json] [--heap 380] [--concurrent 3]
 *
 * It starts server.js as a child process (port 8790, no database, throw-away session secret), signs a TEST session with that secret
 * (this never touches the live site), calls /api/repair-pdf and /api/export-pdf-inplace and samples the child's resident memory
 * (RSS) while they run. Exit code 1 if a call fails or the peak RSS goes above 512 MB.
 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 8790;
const SECRET = 'e2e-test-secret-never-used-on-the-live-site-0123456789';
process.env.SESSION_SECRET = SECRET;
const auth = require(path.join(ROOT, 'lib', 'auth.js'));

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return [];
  const out = [];
  for (let j = i + 1; j < argv.length && !argv[j].startsWith('--'); j++) out.push(argv[j]);
  return out;
};
const repairFiles = opt('--repair');
const [exportPdf, exportDoc] = opt('--export');
const heapMb = Number((opt('--heap')[0] || 380)) || 380;
const concurrent = Math.max(1, Number(opt('--concurrent')[0] || 1) || 1);

function rssMb(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
      const m = /"([\d.,\s]+) K"\s*$/m.exec(out.trim());
      return m ? Number(m[1].replace(/[^\d]/g, '')) / 1024 : 0;
    }
    const st = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const m = /VmRSS:\s+(\d+) kB/.exec(st);
    return m ? Number(m[1]) / 1024 : 0;
  } catch {
    return 0;
  }
}

function request(method, urlPath, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

(async () => {
  const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, 'server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SESSION_SECRET: SECRET, MONGODB_URI: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  let peak = 0;
  const sampler = setInterval(() => {
    peak = Math.max(peak, rssMb(child.pid));
  }, 250);
  let failed = 0;
  const check = (ok, label, extra = '') => {
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${label} ${extra}`);
    if (!ok) failed++;
  };
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await request('GET', '/api/health');
        if (r.status === 200) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    const token = auth.buildSessionCookie({ sub: 'e2e-test', email: 'e2e@test.local', name: 'E2E', picture: '' }, false).token;
    const authz = { Authorization: `Bearer ${token}` };

    for (const f of repairFiles) {
      const bytes = fs.readFileSync(f);
      const t0 = Date.now();
      const r = await request('POST', '/api/repair-pdf', { body: bytes, headers: { ...authz, 'Content-Type': 'application/pdf', 'Content-Length': bytes.length } });
      const ok = r.status === 200 && r.body.subarray(0, 5).toString('latin1') === '%PDF-';
      check(ok, `repair ${path.basename(f)}`, `${r.status} ${r.body.length} bytes ${Date.now() - t0} ms`);
    }

    if (exportPdf && exportDoc) {
      const pdf = fs.readFileSync(exportPdf);
      const doc = JSON.parse(fs.readFileSync(exportDoc, 'utf8'));
      for (const bilingual of [false, true]) {
        const body = Buffer.from(JSON.stringify({ document: doc, pdfBase64: pdf.toString('base64'), bilingual }));
        const t0 = Date.now();
        const r = await request('POST', '/api/export-pdf-inplace', { body, headers: { ...authz, 'Content-Type': 'application/json', 'Content-Length': body.length } });
        const ok = r.status === 200 && r.body.subarray(0, 5).toString('latin1') === '%PDF-';
        check(ok, `export in-place${bilingual ? ' (song ngữ)' : ''}`, `${r.status} ${r.body.length} bytes, ${r.headers['x-ppp-blocks-placed'] || '?'} blocks, ${Date.now() - t0} ms${ok ? '' : ' ' + r.body.toString('utf8').slice(0, 200)}`);
      }
      if (concurrent > 1) {
        const body = Buffer.from(JSON.stringify({ document: doc, pdfBase64: pdf.toString('base64'), bilingual: false }));
        const t0 = Date.now();
        const rs = await Promise.all(
          Array.from({ length: concurrent }, () =>
            request('POST', '/api/export-pdf-inplace', { body, headers: { ...authz, 'Content-Type': 'application/json', 'Content-Length': body.length } })
          )
        );
        const okN = rs.filter((r) => r.status === 200).length;
        const busyN = rs.filter((r) => r.status === 503).length;
        check(okN + busyN === concurrent && okN >= 1, `${concurrent} exports at the same time`, `${okN} done, ${busyN} told to retry (503), ${Date.now() - t0} ms`);
      }
    }
  } catch (e) {
    check(false, 'harness', e.message);
  } finally {
    clearInterval(sampler);
    peak = Math.max(peak, rssMb(child.pid));
    child.kill();
  }
  check(peak > 0 && peak < 512, `peak RSS under the 512 MB limit`, `${peak.toFixed(0)} MB (heap cap ${heapMb} MB)`);
  if (failed) console.log(log.split('\n').slice(-8).join('\n'));
  process.exit(failed ? 1 : 0);
})();
