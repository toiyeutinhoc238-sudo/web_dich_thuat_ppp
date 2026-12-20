// Post-translation checks, ported in spirit from RosetTeX checks.py (MIT).
// Shared by the browser (gemini-client.js) and the Node server (lib/translator.js).
import LANG_STYLE from './lang-style-data.mjs';

export function getLangStyleRules(lang) {
  const d = LANG_STYLE[lang] || LANG_STYLE[String(lang || '').split('-')[0]];
  if (!d || !d.style.length) return '';
  const terms = d.terms.length
    ? ` Preferred terminology when the term appears: ${d.terms.map((t) => `${t[0]} → ${t[1]}`).join('; ')}.`
    : '';
  return d.style.map((s, i) => `(${i + 1}) ${s}`).join(' ') + terms;
}

const PLACEHOLDER = /⟦[^⟧]*⟧/g;
const NON_ASCII_DIGITS = /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\u09E6-\u09EF\uFF10-\uFF19]/;

function numberTokens(text) {
  const t = String(text || '').replace(PLACEHOLDER, ' ').replace(/\[[\d,\s–-]+\]/g, ' ');
  return (t.match(/\d+(?:[.,]\d{1,3}|\s\d{3}(?!\d))*(?:[.,]\d+)?/g) || []).map((n) => n.replace(/[.,\s]/g, ''));
}

/** Returns [{kind, level:'error'|'warning', msg}] */
export function checkTranslation({ source, translated, type }, targetLang) {
  const issues = [];
  const src = String(source || '');
  const dst = String(translated || '');
  if (!src.trim() || !dst.trim()) return issues;

  // 1. Numbers present in the source must survive (extras are fine: "December" -> "tháng 12").
  const have = new Map();
  for (const n of numberTokens(dst)) have.set(n, (have.get(n) || 0) + 1);
  const lost = [];
  for (const n of numberTokens(src)) {
    const c = have.get(n) || 0;
    if (c > 0) have.set(n, c - 1);
    else lost.push(n);
  }
  if (lost.length) issues.push({ kind: 'numbers', level: 'error', msg: `these numbers from the source are missing or altered: ${[...new Set(lost)].slice(0, 6).join(', ')}` });

  // 2. Non-ASCII digits when the source only uses ASCII digits.
  if (NON_ASCII_DIGITS.test(dst) && !NON_ASCII_DIGITS.test(src) && !/^(ar|fa|ur|ps|sd|ckb|ug|hi|mr|ne|bn|as|mai)/.test(targetLang)) {
    issues.push({ kind: 'digits', level: 'error', msg: 'use ASCII digits 0-9 as in the source' });
  }

  // 2b. Unicode math letters (𝑁 𝑝 𝑡 𝑑 …) must not be flattened into plain Latin letters.
  const MATH_ALNUM = /[\u{1D400}-\u{1D7FF}]/gu;
  const mathSrc = (src.match(MATH_ALNUM) || []).length;
  if (mathSrc > 0 && (dst.match(MATH_ALNUM) || []).length < mathSrc) {
    issues.push({ kind: 'mathletters', level: 'error', msg: 'keep the Unicode mathematical letters (such as 𝑁, 𝑝, 𝑡, 𝑑, 𝑇) exactly as in the source; do not replace them with plain letters' });
  }

  // 3. Placeholders (when the text still contains them).
  const ps = (src.match(PLACEHOLDER) || []).sort().join('|');
  const pd = (dst.match(PLACEHOLDER) || []).sort().join('|');
  if (ps && ps !== pd) issues.push({ kind: 'placeholders', level: 'error', msg: 'every ⟦...⟧ placeholder must be kept exactly once' });

  // 4. Length ratio (prose only, warning).
  const d = LANG_STYLE[targetLang] || LANG_STYLE[String(targetLang || '').split('-')[0]];
  const cleanSrc = src.replace(PLACEHOLDER, ' ').trim();
  const cleanDst = dst.replace(PLACEHOLDER, ' ').trim();
  if (d?.ratio && cleanSrc.length >= 60 && (!type || /paragraph|bullet|abstract/i.test(type))) {
    const r = cleanDst.length / cleanSrc.length;
    if (r < d.ratio[0] * 0.6) issues.push({ kind: 'length', level: 'error', msg: `translation is far too short (ratio ${r.toFixed(2)}); do not omit any sentence` });
    else if (r > d.ratio[1] * 1.8) issues.push({ kind: 'length', level: 'error', msg: `translation is far too long (ratio ${r.toFixed(2)}); do not add commentary` });
    else if (r < d.ratio[0] || r > d.ratio[1]) issues.push({ kind: 'length', level: 'warning', msg: `length ratio ${r.toFixed(2)} outside [${d.ratio[0]}, ${d.ratio[1]}]` });
  }
  return issues;
}

export const blockingIssues = (issues) => issues.filter((i) => i.level === 'error');
export const issueNote = (issues) => blockingIssues(issues).map((i) => i.msg).join('; ');
