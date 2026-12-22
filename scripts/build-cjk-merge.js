#!/usr/bin/env node
'use strict';
/**
 * Merges the Wiktionary-derived CJK lists (build-cjk-wordlist.js) with CC-CEDICT (zh) and JMdict (ja) into public/wordlists.
 *   node scripts/build-cjk-merge.js <wiktDir> <cedict_ts.u8> <jmdict-eng.json> <outDir>
 * CC-CEDICT: CC BY-SA 4.0 (https://cc-cedict.org). JMdict: (c) EDRDG, CC BY-SA 4.0 (https://www.edrdg.org/edrdg/licence.html).
 */
const fs = require('fs');
const path = require('path');
const [, , WIKT, CEDICT, JMDICT, OUT] = process.argv;
if (!OUT) {
  console.error('usage: build-cjk-merge.js wiktDir cedict_ts.u8 jmdict-eng.json outDir');
  process.exit(1);
}
const MAX = 5;
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(WIKT, f), 'utf8'));
const load = (f) => new Map(Object.entries(readJson(f)));
const add = (map, key, val, max = MAX) => {
  let a = map.get(key);
  if (!a) map.set(key, (a = []));
  if (a.length < max && !a.includes(val)) a.push(val);
};
const shortHead = (g) => {
  const t = g.toLowerCase().replace(/^to /, '').trim();
  return /^[a-z][a-z' -]{1,28}$/.test(t) && t.split(' ').length <= 3 ? t : null;
};

// ---- Chinese: CC-CEDICT -------------------------------------------------------------------------------------------------------------
const NUM = '\u2460\u2461\u2462';
const pinyin = (p) =>
  p
    .split(' ')
    .map((s) => {
      const m = /^([A-Za-züÜ:]+?)([1-5])$/.exec(s);
      if (!m) return s;
      let base = m[1].replace(/u:/g, 'ü');
      const tone = Number(m[2]);
      if (tone === 5) return base;
      const marks = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', ü: 'ǖǘǚǜ' };
      const lower = base.toLowerCase();
      let idx = lower.indexOf('a');
      if (idx < 0) idx = lower.indexOf('e');
      if (idx < 0 && lower.includes('ou')) idx = lower.indexOf('o');
      if (idx < 0) for (let i = lower.length - 1; i >= 0; i--) if ('iouü'.includes(lower[i])) { idx = i; break; }
      if (idx < 0) return base;
      const ch = lower[idx];
      return base.slice(0, idx) + marks[ch][tone - 1] + base.slice(idx + 1);
    })
    .join(' ');

const zhEn = new Map();
const enZh = load('wordlist-en-zh.json');
const readZh = load('readings-zh.json');
const zhVi = load('wordlist-zh-vi.json');
const viZh = load('wordlist-vi-zh.json');
{
  const bad = /^(CL:|variant of|old variant|erhua variant|see |used in |Taiwan pr\.|also pr\.)/i;
  for (const line of fs.readFileSync(CEDICT, 'utf8').split('\n')) {
    if (!line || line[0] === '#') continue;
    const m = /^(\S+) (\S+) \[([^\]]+)\] \/(.+)\/\s*$/.exec(line);
    if (!m) continue;
    const [, trad, simp, py, defs] = m;
    const list = defs.split('/').map((d) => d.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim()).filter((d) => d && d.length <= 48 && !bad.test(d) && !/^surname /i.test(d));
    if (!list.length) continue;
    const pin = pinyin(py);
    for (const key of new Set([simp, trad])) {
      for (const d of list.slice(0, 3)) add(zhEn, key, d, 4);
      if (!readZh.has(key)) readZh.set(key, pin);
    }
    for (const d of list) {
      const h = shortHead(d);
      if (h) add(enZh, h, `${simp} (${pin})`, MAX);
    }
  }
}
// ---- Japanese: JMdict ----------------------------------------------------------------------------------------------------------------
const jaEn = new Map();
const enJa = load('wordlist-en-ja.json');
const readJa = load('readings-ja.json');
const jaVi = load('wordlist-ja-vi.json');
const viJa = load('wordlist-vi-ja.json');
{
  const j = JSON.parse(fs.readFileSync(JMDICT, 'utf8'));
  for (const w of j.words) {
    const kana = (w.kana || []).map((k) => k.text);
    const kanji = (w.kanji || []).map((k) => k.text);
    const glosses = [];
    for (const s of (w.sense || []).slice(0, 3)) {
      const g = (s.gloss || []).map((x) => x.text).filter((t) => t && t.length <= 48 && !/^\(/.test(t));
      if (g.length) glosses.push(g.slice(0, 2).join(', '));
    }
    if (!glosses.length || !kana.length) continue;
    const common = (w.kanji || []).some((k) => k.common) || (w.kana || []).some((k) => k.common);
    const head = kanji[0] || kana[0];
    // size: common words get every spelling; rare ones only their main kanji form and one gloss
    const keys = common ? new Set([...kanji.slice(0, 3), ...kana.slice(0, 2)]) : new Set(kanji.slice(0, 1));
    for (const key of keys) {
      if (!key) continue;
      for (const g of glosses.slice(0, common ? 3 : 1)) add(jaEn, key, g, 4);
      if (!readJa.has(key) && kanji.includes(key)) readJa.set(key, kana[0]);
    }
    if (common) {
      for (const s of (w.sense || []).slice(0, 2)) {
        for (const g of (s.gloss || []).slice(0, 3)) {
          const h = shortHead(g.text || '');
          if (h) add(enJa, h, kanji[0] ? `${kanji[0]} (${kana[0]})` : kana[0], MAX);
        }
      }
    }
  }
}
// ---- Korean: Wiktionary only ---------------------------------------------------------------------------------------------------------
const koEn = load('wordlist-ko-en.json');
const enKo = load('wordlist-en-ko.json');
const koVi = load('wordlist-ko-vi.json');
const viKo = load('wordlist-vi-ko.json');
const readKo = load('readings-ko.json');
// Wiktionary data fills what the dictionaries lack (never replaces it)
const fill = (dst, src) => {
  for (const [k, v] of src) if (!dst.has(k)) dst.set(k, v);
};
fill(zhEn, load('wordlist-zh-en.json'));
fill(jaEn, load('wordlist-ja-en.json'));

fs.mkdirSync(OUT, { recursive: true });
const write = (name, map) => {
  const obj = {};
  // Wiktionary translation tables also list Cyrillic/Latin transliterations: keep only entries in the right script
  const script = { zh: /[\u3400-\u9fff]/, ja: /[\u3040-\u30ff\u3400-\u9fff]/, ko: /[\uac00-\ud7af\u1100-\u11ff]/ };
  const m = /^(?:wordlist-)?(\w+)-(\w+)\.json$/.exec(name);
  const toRe = m && script[m[2]];
  const fromRe = m && script[m[1]];
  for (const [k, v] of map) {
    if (fromRe && !fromRe.test(k)) continue;
    obj[k] = toRe && Array.isArray(v) ? v.filter((x) => toRe.test(x)) : v;
    if (Array.isArray(obj[k]) && !obj[k].length) delete obj[k];
  }
  const s = JSON.stringify(obj);
  fs.writeFileSync(path.join(OUT, name), s);
  console.log(name, Object.keys(obj).length, (s.length / 1e6).toFixed(2) + ' MB');
};
write('wordlist-zh-en.json', zhEn);
write('wordlist-en-zh.json', enZh);
write('wordlist-zh-vi.json', zhVi);
write('wordlist-vi-zh.json', viZh);
write('wordlist-ja-en.json', jaEn);
write('wordlist-en-ja.json', enJa);
write('wordlist-ja-vi.json', jaVi);
write('wordlist-vi-ja.json', viJa);
write('wordlist-ko-en.json', koEn);
write('wordlist-en-ko.json', enKo);
write('wordlist-ko-vi.json', koVi);
write('wordlist-vi-ko.json', viKo);
write('readings-zh.json', readZh);
write('readings-ja.json', readJa);
write('readings-ko.json', readKo);
