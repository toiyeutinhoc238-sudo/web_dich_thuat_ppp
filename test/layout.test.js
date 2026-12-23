'use strict';
// Layout extraction regression on real sample papers. Needs: the sample PDFs in the project folder (they are git-ignored),
// puppeteer-core and a Chrome binary (CHROME_PATH). Everything is skipped when one of them is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT, fileIfExists } = require('./helpers.js');

let puppeteerOk = true;
try { require.resolve('puppeteer-core'); } catch { puppeteerOk = false; }
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chromeOk = fs.existsSync(chrome);
const skipAll = !puppeteerOk ? 'puppeteer-core is not installed' : !chromeOk ? 'Chrome not found (set CHROME_PATH)' : false;

// maxLost: text items that lie inside a text block but are missing from it (known: math glyphs in Hieu_NCS, a diagram in 763c).
const SAMPLES = [
  { file: '11.+Nguyen+Thi+To+Uyen+-+97-106.pdf', maxLost: 0, minBlocks: 90 },
  { file: '38.Le-Hoang-Tho.pdf', maxLost: 0, minBlocks: 80, firstLines: ['ý nghĩa đối với trẻ', 'mục tiêu rõ ràng', 'Pô Ca Es'] },
  { file: '91824-925-199258-1-2-20240227.pdf', maxLost: 0, minBlocks: 55 },
  { file: 'Paper+5+(2026.8.3)+Developing+a+Game-Based+Learning+Repository.pdf', maxLost: 1, minBlocks: 100 },
  { file: 'bn-in-2616-final-cp-nht-ngy-03.9.2026-trang-10.pdf', maxLost: 1, minBlocks: 100 },
  { file: 's10904-018-0813-z.pdf', maxLost: 1, minBlocks: 130 },
  { file: '763c1db0-f8cc-4b02-a08f-4e6c78201a60.pdf', maxLost: 3, minBlocks: 120, bigFigures: { 2: 2, 3: 2 } },
  { file: 'UNESCO (2023). Guidance for Generative AI in Education and Research.pdf', maxLost: 1, minBlocks: 600 }
];

let port = 8700 + Math.floor(Math.random() * 200);
for (const s of SAMPLES) {
  const pdf = fileIfExists(s.file);
  test(`layout: ${s.file}`, { skip: skipAll || (!pdf && 'sample PDF not present'), timeout: 600000 }, () => {
    const out = path.join(os.tmpdir(), `layout-${process.pid}-${port}.json`);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/audit-layout.js'), pdf, out, String(port++)], { encoding: 'utf8', timeout: 580000, env: { ...process.env, CHROME_PATH: chrome } });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const rep = JSON.parse(fs.readFileSync(out, 'utf8'));
    fs.unlinkSync(out);
    const lost = rep.pages.reduce((n, p) => n + p.lost.length, 0);
    assert.ok(lost <= s.maxLost, `${lost} text items are inside a block but missing from it (max ${s.maxLost}): ` + JSON.stringify(rep.pages.flatMap((p) => p.lost.map((l) => `p${p.p} ${l.s}`)).slice(0, 5)));
    assert.ok(rep.blocks >= s.minBlocks, `only ${rep.blocks} blocks (expected at least ${s.minBlocks})`);
    // whole diagrams: pictures taller than 10% of the page (small stray pieces do not count)
    for (const [page, n] of Object.entries(s.bigFigures || {})) {
      assert.equal(rep.figures.filter((f) => f.page === Number(page) && f.h >= 10).length, n, `page ${page}: expected ${n} whole diagram(s)`);
    }
    for (const frag of s.firstLines || []) {
      const hit = rep.pages.some((p) => p.uncovered.some((u) => u.s.includes(frag.slice(0, 8)) && u.y > 6.5 && u.y < 92));
      assert.equal(hit, false, `"${frag}" lies outside every block (dropped as page header?)`);
    }
  });
}
