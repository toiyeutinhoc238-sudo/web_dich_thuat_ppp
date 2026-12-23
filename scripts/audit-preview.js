#!/usr/bin/env node
/**
 * Visual audit of the translated page mirror ("2 cột" view): opens a PDF in the real app, waits for the translation and measures every
 * page sheet: type scale, extra shrink, how much of the page the text fills and whether anything is cut at the bottom.
 *
 *   node scripts/audit-preview.js file.pdf [--shots dir]
 *
 * Needs puppeteer-core (npm i --no-save puppeteer-core) and Chrome (CHROME_PATH overrides the Windows default). It starts server.js on port 8795
 * with a throw-away session secret and a TEST user, so nothing touches the live site. Exit code 1 when a page is cut off or shrunk below 50%.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.AUDIT_PORT) || 8795;
const SECRET = 'audit-preview-secret-never-used-on-the-live-site-0123456789';
process.env.SESSION_SECRET = SECRET;
const auth = require(path.join(ROOT, 'lib', 'auth.js'));
const puppeteer = require('puppeteer-core');

const file = process.argv[2];
const shotsIdx = process.argv.indexOf('--shots');
const shotsDir = shotsIdx > 0 ? process.argv[shotsIdx + 1] : '';
if (!file) {
  console.error('usage: node scripts/audit-preview.js file.pdf [--shots dir]');
  process.exit(2);
}

(async () => {
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), SESSION_SECRET: SECRET, MONGODB_URI: '' }, stdio: 'ignore' });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox'],
    defaultViewport: { width: 1600, height: 1000 }
  });
  let code = 0;
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/api/health`);
        if (r.ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    const token = auth.buildSessionCookie({ sub: 'audit-' + Date.now(), email: 'audit@test.local', name: 'Audit', picture: '' }, false).token;
    const pg = await browser.newPage();
    await pg.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' });
    await pg.evaluate((t) => localStorage.setItem('ppp_session_token_v1', t), token);
    await pg.reload({ waitUntil: 'networkidle2' });
    await (await pg.$('#fileInput')).uploadFile(path.resolve(file));
    // wait until the loading overlay has been shown and gone again
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const busy = await pg.evaluate(() => {
        const o = document.getElementById('pdfLoadingOverlay');
        return !!o && !o.classList.contains('hidden') && getComputedStyle(o).display !== 'none';
      });
      if (i > 3 && !busy) break;
    }
    await new Promise((r) => setTimeout(r, 4000));
    // synchronized scrolling would drag the target pane back after every jump, which spoils both the lazy fitting pass and the shots
    await pg.evaluate(() => {
      const c = document.getElementById('syncScrollCheckbox');
      if (c && c.checked) c.click();
    });
    // render every sheet once so the lazy fitting has run
    const n = await pg.evaluate(() => document.querySelectorAll('#targetPane .paper-mirror-sheet').length);
    for (let i = 0; i < n; i++) {
      await pg.evaluate((k) => document.querySelectorAll('#targetPane .paper-mirror-sheet')[k].scrollIntoView({ block: 'start' }), i);
      await new Promise((r) => setTimeout(r, 450));
    }
    const rows = await pg.evaluate(() =>
      [...document.querySelectorAll('#targetPane .paper-mirror-sheet')].map((s, i) => {
        const inner = s.querySelector(':scope > .paper-sheet-inner');
        const sr = s.getBoundingClientRect();
        const m = /scale\(([\d.]+)\)/.exec(inner?.style.transform || '');
        const ratio = m ? Number(m[1]) : 1;
        const sc = Number(s.dataset.fittedScale || 1);
        const blocks = [...s.querySelectorAll('.paper-block, .paper-original-strip')];
        const bottom = blocks.reduce((mx, b) => Math.max(mx, b.getBoundingClientRect().bottom), sr.top);
        const clipped = blocks.filter((b) => b.getBoundingClientRect().bottom > sr.bottom + 1).length;
        const text = (s.textContent || '').trim().length;
        return { page: i + 1, scale: sc, ratio, effective: +(sc * ratio).toFixed(2), fill: +(((bottom - sr.top) / sr.height) * 100).toFixed(0), clipped, textLen: text };
      })
    );
    if (shotsDir) {
      fs.mkdirSync(shotsDir, { recursive: true });
      const sheets = await pg.$$('#targetPane .paper-mirror-sheet');
      for (let i = 0; i < sheets.length; i++) {
        await sheets[i].evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await new Promise((r) => setTimeout(r, 500));
        await sheets[i].screenshot({ path: path.join(shotsDir, `page-${String(i + 1).padStart(2, '0')}.png`) });
      }
    }
    console.log('page  scale  shrink  effective  fill%  clipped');
    for (const r of rows) console.log(`${String(r.page).padStart(4)}  ${r.scale.toFixed(2)}   ${r.ratio.toFixed(2)}    ${r.effective.toFixed(2)}       ${String(r.fill).padStart(3)}    ${r.clipped}`);
    const worst = rows.reduce((m, r) => Math.min(m, r.effective), 1);
    const cut = rows.filter((r) => r.clipped > 0).length;
    console.log(`pages ${rows.length} | smallest effective scale ${worst.toFixed(2)} | pages with cut-off text ${cut}`);
    if (!rows.length || cut > 0 || worst < 0.5) code = 1;
  } catch (e) {
    console.error('audit failed:', e.message);
    code = 1;
  } finally {
    await browser.close().catch(() => {});
    server.kill();
  }
  process.exit(code);
})();
