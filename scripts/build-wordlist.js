#!/usr/bin/env node
'use strict';
/**
 * Builds the offline English <-> Vietnamese word lists (public/wordlists/wordlist-en-vi.json, wordlist-vi-en.json) from the
 * kaikki.org extracts of Wiktionary (https://github.com/tatuylonen/wiktextract). Wiktionary text is CC BY-SA 4.0 (see
 * public/wordlists/WORDLIST-LICENSE.txt), so the generated files may be committed with that notice.
 *
 *   curl -s https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl | node scripts/build-wordlist.js en  tmp_en.json
 *   curl -s https://kaikki.org/dictionary/Vietnamese/kaikki.org-dictionary-Vietnamese.jsonl | node scripts/build-wordlist.js vi tmp_vi.json
 *   gzip -dc vi-extract.jsonl.gz | node scripts/build-wordlist.js viwikt tmp_wen_vi.json tmp_wvi_en.json   (kaikki.org/dictionary/downloads/vi/vi-extract.jsonl.gz)
 *   node scripts/build-wordlist.js merge public/wordlists en:tmp_wen_vi.json en:tmp_en.json vi:tmp_wvi_en.json vi:tmp_vi.json
 *
 * en  : English entries -> their Vietnamese translations (translations tables)              => { enWord: [vi, ...] }
 * vi  : Vietnamese entries -> short English glosses                                          => { viWord: [en, ...] }
 * merge: writes wordlist-en-vi.json (translations first, then the inverted Vietnamese glosses) and wordlist-vi-en.json
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const MAX_PER_WORD = 5;

const okEn = (w) => typeof w === 'string' && w.length >= 2 && w.length <= 40 && !/[\d()[\]{}_/\\|<>=]/.test(w) && w.split(' ').length <= 3 && /\p{L}/u.test(w);
const okVi = (w) => typeof w === 'string' && w.length >= 1 && w.length <= 30 && !/[\d()[\]{}_/\\|<>=,;]/.test(w) && w.split(' ').length <= 5 && /\p{L}/u.test(w);
const push = (map, key, val) => {
  let a = map.get(key);
  if (!a) map.set(key, (a = []));
  if (!a.includes(val)) a.push(val);
};

async function streamLines(onLine) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    n++;
    if (n % 500000 === 0) process.stderr.write(`${n} lines\r`);
    onLine(line);
  }
  process.stderr.write(`${n} lines done\n`);
}

async function runEn(out) {
  const map = new Map();
  await streamLines((line) => {
    if (!line.includes('"lang_code": "vi"') || !line.startsWith('{"pos"')) return;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.lang_code !== 'en') return;
    const key = String(e.word || '').trim().toLowerCase();
    if (!okEn(key)) return;
    const lists = [e.translations, ...(e.senses || []).map((s) => s.translations)];
    for (const list of lists) {
      for (const t of list || []) {
        if (t.lang_code !== 'vi') continue;
        const w = String(t.word || '').trim();
        if (okVi(w)) push(map, key, w);
      }
    }
  });
  fs.writeFileSync(out, JSON.stringify(Object.fromEntries([...map].map(([k, v]) => [k, v.slice(0, 8)]))));
  console.error(`en: ${map.size} words with Vietnamese translations`);
}

const SKIP_GLOSS = /^(alternative|obsolete|archaic|dated|eye dialect|nonstandard|misspelling|abbreviation|initialism|acronym|clipping|contraction|form of|plural of|singular of|inflection|romanization|short for|synonym of|used in|a surname|a given name|the \w+ letter|letter)|\b(of|for)\b.*\b(form|spelling)\b|\bsurname\b/i;

async function runVi(out) {
  const map = new Map();
  await streamLines((line) => {
    if (!line.startsWith('{"pos"')) return;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e.lang_code !== 'vi') return;
    const key = String(e.word || '').trim().toLowerCase();
    if (!okVi(key) || /^(character|name|symbol|romanization|prefix|suffix|infix)$/.test(e.pos)) return;
    for (const s of e.senses || []) {
      if (s.tags && s.tags.some((t) => /form-of|alt-of|misspelling|obsolete|archaic/.test(t))) continue;
      for (const g0 of (s.glosses || []).slice(0, 1)) {
        // short, translation-like glosses only: "to eat", "house", "very good"; long definitions are not words
        const g = String(g0).trim().replace(/\.$/, '');
        if (g.length > 40 || SKIP_GLOSS.test(g) || /[():;]/.test(g) || g.split(' ').length > 4) continue;
        const clean = g.replace(/^(a|an|the) /i, '').toLowerCase();
        if (okEn(clean)) push(map, key, clean);
      }
    }
  });
  fs.writeFileSync(out, JSON.stringify(Object.fromEntries([...map].map(([k, v]) => [k, v.slice(0, 8)]))));
  console.error(`vi: ${map.size} Vietnamese words with short English glosses`);
}

/** Vietnamese edition of Wiktionary (kaikki vi-extract): English entries with Vietnamese definitions, Vietnamese entries with English translations. */
async function runViWikt(outEnVi, outViEn) {
  const enVi = new Map();
  const viEn = new Map();
  const TAG = /^\s*(?:\([^)]{1,40}\)\s*)+/;
  await streamLines((line) => {
    if (!line.startsWith('{"word"')) return;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    const key = String(e.word || '').trim().toLowerCase();
    if (e.lang_code === 'en') {
      if (!okEn(key) || /^(name|symbol|character|prefix|suffix|infix)$/.test(e.pos)) return;
      for (const s of e.senses || []) {
        for (const g0 of (s.glosses || []).slice(0, 1)) {
          let g = String(g0).replace(TAG, '').replace(/\.$/, '').trim();
          if (!g || g.length > 40 || /^(từ viết tắt|dạng|như |số nhiều|quá khứ|phân từ|ngôi|so sánh|cách viết)/i.test(g) || /[:;()\[\]]/.test(g)) continue;
          for (const part of g.split(/\s*,\s*/)) {
            const w = part.trim().toLowerCase();
            if (okVi(w) && w.split(' ').length <= 4) push(enVi, key, w);
          }
        }
      }
    } else if (e.lang_code === 'vi') {
      if (!okVi(key)) return;
      for (const t of e.translations || []) {
        if (t.lang_code !== 'en') continue;
        const w = String(t.word || '').trim().toLowerCase();
        if (okEn(w)) push(viEn, key, w);
      }
    }
  });
  fs.writeFileSync(outEnVi, JSON.stringify(Object.fromEntries(enVi)));
  fs.writeFileSync(outViEn, JSON.stringify(Object.fromEntries(viEn)));
  console.error(`viwikt: ${enVi.size} English words with Vietnamese definitions, ${viEn.size} Vietnamese words with English translations`);
}

/** merge <outDir> en:<file> ... vi:<file> ... : "en:" files map English -> Vietnamese, "vi:" files map Vietnamese -> English (earlier files win). */
function runMerge(outDir, sources) {
  const enVi = new Map();
  const viEn = new Map();
  const add = (map, k, v) => push(map, k, v);
  const enSources = [];
  const viSources = [];
  for (const src of sources) {
    const [kind, file] = [src.slice(0, 3), src.slice(3)];
    (kind === 'en:' ? enSources : viSources).push(JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  for (const m of enSources) for (const [w, list] of Object.entries(m)) for (const v of list) add(enVi, w, v);
  for (const m of viSources) for (const [w, list] of Object.entries(m)) for (const v of list) add(viEn, w, v);
  // each direction also learns from the other one (a pair found in one table is a pair in both)
  for (const m of enSources) for (const [w, list] of Object.entries(m)) for (const v of list) add(viEn, v.toLowerCase(), w);
  for (const m of viSources) for (const [w, list] of Object.entries(m)) for (const g of list) add(enVi, g, w);
  const finish = (m) => {
    const o = {};
    for (const k of [...m.keys()].sort()) {
      const vals = m.get(k).filter((v) => !/[,;]/.test(v)).slice(0, MAX_PER_WORD);
      if (vals.length) o[k] = vals;
    }
    return o;
  };
  fs.mkdirSync(outDir, { recursive: true });
  const a = finish(enVi);
  const b = finish(viEn);
  fs.writeFileSync(path.join(outDir, 'wordlist-en-vi.json'), JSON.stringify(a));
  fs.writeFileSync(path.join(outDir, 'wordlist-vi-en.json'), JSON.stringify(b));
  console.error(`wordlist-en-vi: ${Object.keys(a).length} words, wordlist-vi-en: ${Object.keys(b).length} words`);
}

const [, , mode, a1, a2] = process.argv;
if (mode === 'en') runEn(a1);
else if (mode === 'vi') runVi(a1);
else if (mode === 'viwikt') runViWikt(a1, a2);
else if (mode === 'merge') runMerge(a1, process.argv.slice(4));
else {
  console.error('usage: build-wordlist.js en|vi <out.json> | viwikt <en-vi.json> <vi-en.json> | merge <outDir> en:<file> vi:<file> ...');
  process.exit(1);
}
