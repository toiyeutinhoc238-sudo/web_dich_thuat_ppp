#!/usr/bin/env node
'use strict';
/**
 * Inflected form -> base form table from a kaikki.org extract (Wiktionary, CC BY-SA 4.0): "went" -> "go", "running" -> "run", "가는" -> "가다".
 * Only forms the word list does not already know are kept, and only for base forms the word list does know.
 *   node scripts/build-lemmas.js <kaikki.jsonl> <lang_code: en|ko> <wordlist.json> <out.json>
 *   e.g. node scripts/build-lemmas.js kaikki-en.jsonl en public/wordlists/wordlist-en-vi.json public/wordlists/lemmas-en.json
 */
const fs = require('fs');
const readline = require('readline');
const [, , SRC, LANG, LIST, OUT] = process.argv;
if (!OUT) { console.error('usage: build-lemmas.js kaikki.jsonl lang wordlist.json out.json'); process.exit(1); }
const known = JSON.parse(fs.readFileSync(LIST, 'utf8'));
const lc = LANG === 'en';
const norm = (w) => (lc ? String(w).toLowerCase() : String(w)).trim();
const okForm = (w) => w && w.length >= 2 && w.length <= 30 && !/[\d()[\]{}_/\\|<>=,;:!?]/.test(w) && !w.includes(' ') && !/^[-~]|[-~]$/.test(w);
const SKIP_TAGS = new Set(['table-tags', 'inflection-template', 'class', 'romanization', 'archaic', 'obsolete', 'dialectal', 'rare', 'nonstandard', 'misspelling']);
const cand = new Map(); // form -> Map(lemma -> count)
const vote = (form, lemma) => {
  form = norm(form); lemma = norm(lemma);
  if (form === lemma || !okForm(form) || !okForm(lemma)) return;
  let m = cand.get(form);
  if (!m) cand.set(form, (m = new Map()));
  m.set(lemma, (m.get(lemma) || 0) + 1);
};
(async () => {
  const rl = readline.createInterface({ input: fs.createReadStream(SRC), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    n++;
    if (n % 200000 === 0) process.stderr.write(`${n} lines\r`);
    if (!line.includes('"lang_code": "' + LANG + '"') && !line.includes('"lang_code":"' + LANG + '"')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.lang_code !== LANG || !e.word) continue;
    // 1. the entry of an inflected form says which word it is a form of
    for (const s of e.senses || []) for (const f of s.form_of || []) if (f.word) vote(e.word, f.word);
    // 2. the entry of a base word lists its own forms
    for (const f of e.forms || []) {
      if (!f.form || (f.tags || []).some((t) => SKIP_TAGS.has(t))) continue;
      vote(f.form, e.word);
    }
  }
  const out = {};
  for (const [form, m] of cand) {
    if (Object.prototype.hasOwnProperty.call(known, form)) continue; // the list already answers it directly
    const best = [...m.entries()].filter(([l]) => Object.prototype.hasOwnProperty.call(known, l)).sort((a, b) => b[1] - a[1])[0];
    if (best) out[form] = best[0];
  }
  const s = JSON.stringify(out);
  fs.writeFileSync(OUT, s);
  console.error(`\n${n} lines, ${Object.keys(out).length} forms, ${(s.length / 1e6).toFixed(2)} MB`);
})();
