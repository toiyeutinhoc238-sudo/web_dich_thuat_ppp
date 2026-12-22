#!/usr/bin/env node
'use strict';
/**
 * Builds public/wordlists/examples-en-vi.json: English <-> Vietnamese example sentence pairs from Tatoeba (CC BY 2.0 FR).
 *   curl -O https://downloads.tatoeba.org/exports/per_language/vie/vie_sentences.tsv.bz2
 *   curl -O https://downloads.tatoeba.org/exports/per_language/vie/vie-eng_links.tsv.bz2
 *   curl -O https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences.tsv.bz2      (bunzip2 all three)
 *   node scripts/build-examples.js vie_sentences.tsv vie-eng_links.tsv eng_sentences.tsv public/wordlists/examples-en-vi.json
 */
const fs = require('fs');
const [, , vieFile, linksFile, engFile, out] = process.argv;
if (!out) {
  console.error('usage: build-examples.js vie_sentences.tsv vie-eng_links.tsv eng_sentences.tsv out.json');
  process.exit(1);
}
const vie = new Map();
for (const l of fs.readFileSync(vieFile, 'utf8').split('\n')) {
  const [id, , text] = l.split('\t');
  if (id && text) vie.set(id, text.trim());
}
const links = fs.readFileSync(linksFile, 'utf8').split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2);
const wantEng = new Set(links.map((p) => p[1]));
const eng = new Map();
for (const l of fs.readFileSync(engFile, 'utf8').split('\n')) {
  const t = l.indexOf('\t');
  if (t < 0) continue;
  const id = l.slice(0, t);
  if (wantEng.has(id)) eng.set(id, l.slice(l.lastIndexOf('\t') + 1).trim());
}
const seen = new Set();
const pairs = [];
for (const [v, e] of links) {
  const vi = vie.get(v);
  const en = eng.get(e);
  if (!vi || !en || en.length > 140 || vi.length > 160 || en.length < 12 || seen.has(en)) continue;
  seen.add(en);
  pairs.push([en, vi]);
}
pairs.sort((a, b) => a[0].length - b[0].length);
fs.writeFileSync(out, JSON.stringify(pairs));
console.error(`${pairs.length} sentence pairs`);
