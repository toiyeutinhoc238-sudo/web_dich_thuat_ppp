#!/usr/bin/env node
'use strict';
/**
 * Fuller Korean lists from the kaikki.org Korean extract (Wiktionary, CC BY-SA 4.0), merged INTO the existing ko files in public/wordlists.
 *   curl -o ko.jsonl https://kaikki.org/dictionary/Korean/kaikki.org-dictionary-Korean.jsonl
 *   node scripts/build-ko-wordlist.js ko.jsonl public/wordlists
 * Writes wordlist-ko-en, wordlist-en-ko, wordlist-ko-vi (pivot through the English gloss and wordlist-en-vi), wordlist-vi-ko, readings-ko.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const [, , SRC, OUT] = process.argv;
if (!OUT) { console.error('usage: build-ko-wordlist.js ko.jsonl outDir'); process.exit(1); }
const HANGUL = /[\uac00-\ud7af]/;
const jl = (f) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')); } catch { return {}; } };
const koEn = new Map(Object.entries(jl('wordlist-ko-en.json')));
const enKo = new Map(Object.entries(jl('wordlist-en-ko.json')));
const koVi = new Map(Object.entries(jl('wordlist-ko-vi.json')));
const viKo = new Map(Object.entries(jl('wordlist-vi-ko.json')));
const read = new Map(Object.entries(jl('readings-ko.json')));
const enVi = jl('wordlist-en-vi.json');
const add = (m, k, v, max = 5) => { let a = m.get(k); if (!a) m.set(k, (a = [])); if (a.length < max && !a.includes(v)) a.push(v); };
const shortHead = (g) => { const t = g.toLowerCase().replace(/^to /, '').trim(); return /^[a-z][a-z' -]{1,28}$/.test(t) && t.split(' ').length <= 3 ? t : null; };
const clean = (g) => g.replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();

(async () => {
  const rl = readline.createInterface({ input: fs.createReadStream(SRC), crlfDelay: Infinity });
  let n = 0, used = 0;
  for await (const line of rl) {
    n++;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const w = e.word;
    if (!w || !HANGUL.test(w) || e.pos === 'character' || e.pos === 'name' && false) continue;
    const glosses = [];
    for (const s of e.senses || []) {
      if (s.form_of || s.alt_of || (s.tags || []).some((t) => t === 'misspelling' || t === 'obsolete')) continue;
      for (const g of s.glosses || []) {
        const c = clean(g);
        if (c && c.length <= 48 && !/^(alternative|obsolete|misspelling|hanja|romanization)/i.test(c)) glosses.push(c);
      }
      if (glosses.length >= 4) break;
    }
    if (!glosses.length) continue;
    used++;
    for (const g of glosses.slice(0, 3)) add(koEn, w, g, 4);
    const rom = (e.forms || []).find((f) => (f.tags || []).includes('romanization'))?.form
      || (e.forms || []).find((f) => f.roman)?.roman;
    if (rom && !read.has(w)) read.set(w, rom);
    const first = glosses[0];
    for (const g of glosses.slice(0, 2)) {
      const h = shortHead(g);
      if (h) add(enKo, h, rom ? `${w} (${rom})` : w, 5);
    }
    // Vietnamese: through the English head word of the first gloss
    const h = shortHead(first);
    if (h && enVi[h]) for (const v of enVi[h].slice(0, 2)) { add(koVi, w, v, 3); add(viKo, v.toLowerCase(), rom ? `${w} (${rom})` : w, 4); }
  }
  console.log(n, 'lines', used, 'entries');
  const write = (name, map) => {
    const o = {}; for (const [k, v] of map) o[k] = v;
    const s = JSON.stringify(o); fs.writeFileSync(path.join(OUT, name), s);
    console.log(name, map.size, (s.length / 1e6).toFixed(2) + ' MB');
  };
  write('wordlist-ko-en.json', koEn); write('wordlist-en-ko.json', enKo);
  write('wordlist-ko-vi.json', koVi); write('wordlist-vi-ko.json', viKo); write('readings-ko.json', read);
})();
