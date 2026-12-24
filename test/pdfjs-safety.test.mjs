// pdf.js before 4.2.67 runs script hidden in a crafted font when isEvalSupported is left on (CVE-2024-4367).
// The app loads pdf.js 3.11.174, so every call that opens a PDF has to turn it off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]);

test('every pdf.js getDocument call turns eval off', () => {
  const calls = [];
  for (const file of [...walk(path.join(root, 'public')), ...walk(path.join(root, 'scripts'))]) {
    if (!/\.(m?js|html)$/.test(file)) continue;
    fs.readFileSync(file, 'latin1').split('\n').forEach((line, i) => {
      if (/(pdfjs|pdfjsLib|lib)\.getDocument\s*\(/.test(line)) calls.push({ where: `${path.relative(root, file)}:${i + 1}`, line });
    });
  }
  assert.ok(calls.length >= 3, 'the calls were found');
  const open = calls.filter((c) => !/getDocument\s*\(\s*\{\s*isEvalSupported\s*:\s*false\b/.test(c.line)).map((c) => c.where);
  assert.deepEqual(open, []);
});

// pdf.js draws in steps timed by animation frames unless the intent is 'print', and a tab the user has switched away
// from gets no frames: reading a PDF would stand still until they came back.
test('pages drawn off screen do not wait for animation frames', () => {
  const calls = [];
  for (const file of walk(path.join(root, 'public'))) {
    if (!/\.(m?js|html)$/.test(file)) continue;
    fs.readFileSync(file, 'latin1').split('\n').forEach((line, i) => {
      if (/\bpage\.render\s*\(\s*\{/.test(line)) calls.push({ where: `${path.relative(root, file)}:${i + 1}`, line });
    });
  }
  assert.ok(calls.length >= 1, 'the calls were found');
  assert.deepEqual(calls.filter((c) => !/intent\s*:\s*['"]print['"]/.test(c.line)).map((c) => c.where), []);
});
