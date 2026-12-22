#!/usr/bin/env node
'use strict';
/**
 * Offline Chinese / Japanese / Korean <-> English / Vietnamese word lists from the English Wiktionary (kaikki.org, CC BY-SA 4.0):
 * every English entry lists its translations into zh / ja / ko / vi, so one pass over the English extract gives
 *   en -> zh|ja|ko     (with the reading in brackets)
 *   zh|ja|ko -> en     (inverted)
 *   zh|ja|ko -> vi and vi -> zh|ja|ko   (pivot through the English entry that has both translations)
 *
 *   node scripts/build-cjk-wordlist.js <kaikki-en.jsonl> <outDir>
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const [, , IN, OUT] = process.argv;
if (!IN || !OUT) {
  console.error('usage: build-cjk-wordlist.js kaikki-en.jsonl outDir');
  process.exit(1);
}
const CJK = { zh: ['zh', 'cmn'], ja: ['ja'], ko: ['ko'] };
const LANG_OF = {};
for (const [k, codes] of Object.entries(CJK)) for (const c of codes) LANG_OF[c] = k;
const MAX = 5;

const okEn = (w) => typeof w === 'string' && w.length >= 2 && w.length <= 40 && !/[\d()[\]{}_/\\|<>=]/.test(w) && w.split(' ').length <= 3 && /\p{L}/u.test(w);
const okX = (w) => typeof w === 'string' && w.length >= 1 && w.length <= 12 && !/[\d()[\]{}_/\\|<>=,;a-zA-Z]/.test(w);
const okVi = (w) => typeof w === 'string' && w.length >= 1 && w.length <= 30 && !/[\d()[\]{}_/\\|<>=,;]/.test(w) && w.split(' ').length <= 5 && /\p{L}/u.test(w);

const add = (map, key, val) => {
  let a = map.get(key);
  if (!a) map.set(key, (a = []));
  if (a.length < MAX && !a.includes(val)) a.push(val);
};
const maps = {};
for (const k of Object.keys(CJK)) {
  maps[k] = { en2x: new Map(), x2en: new Map(), x2vi: new Map(), vi2x: new Map(), read: new Map() };
}

(async () => {
  const rl = readline.createInterface({ input: fs.createReadStream(IN), crlfDelay: Infinity });
  let n = 0;
  let kept = 0;
  for await (const line of rl) {
    n++;
    if (n % 200000 === 0) process.stderr.write(`${n} lines, ${kept} entries used\r`);
    if (line.indexOf('"translations"') < 0) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const en = String(e.word || '').toLowerCase();
    if (!okEn(en) || !Array.isArray(e.translations)) continue;
    const bundle = { vi: [] };
    for (const k of Object.keys(CJK)) bundle[k] = [];
    for (const t of e.translations) {
      const k = LANG_OF[t.lang_code];
      const w = String(t.word || '').trim();
      if (k && okX(w)) bundle[k].push({ w, r: t.roman || '' });
      else if (t.lang_code === 'vi' && okVi(w.toLowerCase())) bundle.vi.push(w.toLowerCase());
    }
    let any = false;
    for (const k of Object.keys(CJK)) {
      const m = maps[k];
      for (const { w, r } of bundle[k]) {
        any = true;
        add(m.en2x, en, r ? `${w} (${r})` : w);
        add(m.x2en, w, en);
        if (r && !m.read.has(w)) m.read.set(w, r);
        for (const v of bundle.vi) {
          add(m.x2vi, w, v);
          add(m.vi2x, v, r ? `${w} (${r})` : w);
        }
      }
    }
    if (any) kept++;
  }
  process.stderr.write(`\n${n} lines, ${kept} entries used\n`);
  fs.mkdirSync(OUT, { recursive: true });
  const write = (name, map) => {
    const obj = {};
    for (const [k, v] of map) obj[k] = v;
    fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj));
    console.log(name, map.size);
  };
  for (const k of Object.keys(CJK)) {
    const m = maps[k];
    write(`wordlist-en-${k}.json`, m.en2x);
    // zh -> en: put the reading in front so it can be shown: handled by the reader through wordlist-readings (kept small)
    write(`wordlist-${k}-en.json`, m.x2en);
    write(`wordlist-${k}-vi.json`, m.x2vi);
    write(`wordlist-vi-${k}.json`, m.vi2x);
    write(`readings-${k}.json`, m.read);
  }
})();
