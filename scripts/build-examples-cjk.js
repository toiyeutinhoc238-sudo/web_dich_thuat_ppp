#!/usr/bin/env node
'use strict';
/**
 * Builds public/wordlists/examples-en-{zh,ja,ko}.json: English <-> Chinese/Japanese/Korean sentence pairs [en, cjk] from Tatoeba (CC BY 2.0 FR).
 *   per language (cmn->zh, jpn->ja, kor->ko): download {l}_sentences.tsv.bz2, {l}-eng_links.tsv.bz2 and eng_sentences.tsv.bz2 from
 *   https://downloads.tatoeba.org/exports/per_language/<l>/ (bunzip2 them), then
 *   node scripts/build-examples-cjk.js <cjk_sentences.tsv> <cjk-eng_links.tsv> <eng_sentences.tsv> <out.json> [maxPairs=30000]
 */
const fs = require('fs');
const [, , cjkFile, linksFile, engFile, out, maxArg] = process.argv;
if (!out) { console.error('usage: build-examples-cjk.js cjk_sentences.tsv links.tsv eng_sentences.tsv out.json [max]'); process.exit(1); }
const MAX = Number(maxArg) || 30000;
const cjk = new Map();
for (const l of fs.readFileSync(cjkFile, 'utf8').split('\n')) {
  const [id, , text] = l.split('\t');
  if (id && text) cjk.set(id, text.trim());
}
const links = fs.readFileSync(linksFile, 'utf8').split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2);
const want = new Set(links.map((p) => p[1]));
const eng = new Map();
for (const l of fs.readFileSync(engFile, 'utf8').split('\n')) {
  const t = l.indexOf('\t');
  if (t < 0) continue;
  const id = l.slice(0, t);
  if (want.has(id)) eng.set(id, l.slice(l.lastIndexOf('\t') + 1).trim());
}
const seen = new Set();
let pairs = [];
for (const [c, e] of links) {
  const zh = cjk.get(c), en = eng.get(e);
  if (!zh || !en || en.length < 14 || en.length > 110 || zh.length < 4 || zh.length > 70 || seen.has(en) || seen.has(zh)) continue;
  seen.add(en); seen.add(zh);
  pairs.push([en, zh]);
}
pairs.sort((a, b) => a[0].length - b[0].length);
if (pairs.length > MAX) { const step = pairs.length / MAX; pairs = Array.from({ length: MAX }, (_, i) => pairs[Math.floor(i * step)]); }
fs.writeFileSync(out, JSON.stringify(pairs));
console.error(`${pairs.length} sentence pairs`);
