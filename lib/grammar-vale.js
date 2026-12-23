'use strict';
/**
 * Step 3 Academic Grammar & Prose Normalizer:
 *   - LanguageTool REST API (free public https://api.languagetool.org/v2/check or self-hosted LANGUAGETOOL_URL)
 *   - Built-in Vale-inspired Academic Prose Linter (zero external binary, supports BOTH English & Vietnamese)
 *
 * Returns actionable issues + safe 1-click auto-fixed text per block while strictly preserving
 * LaTeX math ($...$), citations ([1]), and inline Markdown typography (**bold**, *italic*).
 */

const DEFAULT_LT_URL = 'https://api.languagetool.org/v2/check';

const LT_LANG_MAP = {
  en: 'en-US',
  fr: 'fr',
  de: 'de-DE',
  es: 'es',
  it: 'it',
  pt: 'pt-PT',
  nl: 'nl',
  pl: 'pl-PL',
  ru: 'ru-RU',
  zh: 'zh-CN',
  ja: 'ja-JP'
};

// Vale-inspired Academic Prose Rules (English)
const VALE_EN_RULES = [
  { id: 'Vale.Academic.Contraction', re: /\bdon't\b/gi, rep: 'do not', msg: 'Tránh từ viết tắt phi học thuật ("don\'t" → "do not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bdoesn't\b/gi, rep: 'does not', msg: 'Tránh từ viết tắt phi học thuật ("doesn\'t" → "does not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bdidn't\b/gi, rep: 'did not', msg: 'Tránh từ viết tắt phi học thuật ("didn\'t" → "did not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bcan't\b/gi, rep: 'cannot', msg: 'Tránh từ viết tắt phi học thuật ("can\'t" → "cannot")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bwon't\b/gi, rep: 'will not', msg: 'Tránh từ viết tắt phi học thuật ("won\'t" → "will not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bisn't\b/gi, rep: 'is not', msg: 'Tránh từ viết tắt phi học thuật ("isn\'t" → "is not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\baren't\b/gi, rep: 'are not', msg: 'Tránh từ viết tắt phi học thuật ("aren\'t" → "are not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bwasn't\b/gi, rep: 'was not', msg: 'Tránh từ viết tắt phi học thuật ("wasn\'t" → "was not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bweren't\b/gi, rep: 'were not', msg: 'Tránh từ viết tắt phi học thuật ("weren\'t" → "were not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bhaven't\b/gi, rep: 'have not', msg: 'Tránh từ viết tắt phi học thuật ("haven\'t" → "have not")', auto: true },
  { id: 'Vale.Academic.Contraction', re: /\bhasn't\b/gi, rep: 'has not', msg: 'Tránh từ viết tắt phi học thuật ("hasn\'t" → "has not")', auto: true },
  { id: 'Vale.Academic.Informal', re: /\ba lot of\b/gi, rep: 'numerous', msg: 'Cụm từ chưa trang trọng ("a lot of" → "numerous" / "considerable")', auto: true },
  { id: 'Vale.Academic.Informal', re: /\bin order to\b/gi, rep: 'to', msg: 'Rút gọn cụm từ thừa ("in order to" → "to")', auto: true },
  { id: 'Vale.Academic.Wordiness', re: /\butilize\b/gi, rep: 'use', msg: 'Ưu tiên động từ súc tích chuẩn học thuật ("utilize" → "use")', auto: true },
  { id: 'Vale.Academic.DuplicateWord', re: /\b([A-Za-z]{2,})\s+\1\b/gi, rep: '$1', msg: 'Lặp từ liên tiếp', auto: true }
];

// Vale-inspired Academic Prose Rules (Vietnamese — uses Unicode-safe boundaries instead of ASCII \b!)
const VI_END = '(?=$|[\\s.,;:!?)\\]}"\'’”])';
const VALE_VI_RULES = [
  { id: 'Vale.VN.FigMistranslation', re: /Quả sung\.?\s*(\d+)/gi, rep: 'Hình $1', msg: 'Sửa lỗi dịch nhầm "Fig." thành "Quả sung." → "Hình"', auto: true },
  { id: 'Vale.VN.Translationese', re: new RegExp(`được thực hiện bởi việc${VI_END}`, 'gi'), rep: 'được thực hiện bằng cách', msg: 'Cụm dịch thô ("được thực hiện bởi việc" → "được thực hiện bằng cách")', auto: true },
  { id: 'Vale.VN.Translationese', re: /một cách rất\s+/gi, rep: 'rất ', msg: 'Cụm dịch thô ("một cách rất" → "rất")', auto: true },
  { id: 'Vale.VN.Informal', re: new RegExp(`rất là${VI_END}`, 'gi'), rep: 'rất', msg: 'Văn nói phi học thuật ("rất là" → "rất")', auto: true },
  { id: 'Vale.VN.Informal', re: new RegExp(`khá là${VI_END}`, 'gi'), rep: 'tương đối', msg: 'Văn nói phi học thuật ("khá là" → "tương đối")', auto: true },
  { id: 'Vale.VN.DuplicateWord', re: new RegExp(`(của|và|các|trong|được|với|cho|là|những|tại|theo|này|đó|khi|nên|mà|đã|sẽ|đang|không)\\s+\\1${VI_END}`, 'gi'), rep: '$1', msg: 'Lặp từ tiếng Việt liên tiếp', auto: true },
  { id: 'Vale.VN.Spacing', re: /\s+([,.;:?!])/g, rep: '$1', msg: 'Khoảng trắng thừa trước dấu câu', auto: true }
];

function matchCase(orig, rep) {
  if (!orig || !rep) return rep;
  if (orig[0] === orig[0].toUpperCase() && orig[0] !== orig[0].toLowerCase()) {
    return rep[0].toUpperCase() + rep.slice(1);
  }
  return rep;
}

/**
 * Mask protected tokens ($...$, [1], URLs) before grammar checking so formulas & citations are never touched.
 */
function maskProtected(text) {
  const tokens = [];
  const masked = String(text || '').replace(
    /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\[\d+(?:[\s,–-]+\d+)*\]|https?:\/\/\S+)/g,
    (m) => {
      const key = `PPPTOK${tokens.length}X`;
      tokens.push({ key, val: m });
      return key;
    }
  );
  return { masked, tokens };
}

function unmaskProtected(text, tokens) {
  let out = String(text || '');
  for (let i = tokens.length - 1; i >= 0; i--) {
    out = out.split(tokens[i].key).join(tokens[i].val);
  }
  return out;
}

/**
 * Run built-in Vale-style academic prose linter on a single text string.
 */
function runValeAcademicRules(text, lang = 'vi') {
  const baseLang = String(lang || 'vi').toLowerCase().split('-')[0];
  const rules = baseLang === 'en' ? VALE_EN_RULES : baseLang === 'vi' ? VALE_VI_RULES : [];
  if (!rules.length) return { issues: [], fixed: text };

  const { masked, tokens } = maskProtected(text);
  let working = masked;
  const issues = [];

  for (const rule of rules) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(working)) !== null) {
      const original = m[0];
      const suggestion = original.replace(new RegExp(rule.re.source, rule.re.flags.replace('g', '')), (...args) => {
        if (typeof rule.rep === 'string' && rule.rep.includes('$1')) {
          return rule.rep.replace('$1', args[1] || '');
        }
        return matchCase(original, rule.rep);
      });
      if (suggestion !== original) {
        issues.push({
          source: 'vale',
          rule: rule.id,
          message: rule.msg,
          original,
          suggestion,
          autoFixable: Boolean(rule.auto)
        });
      }
      if (issues.length >= 20) break;
    }
    if (rule.auto) {
      working = working.replace(rule.re, (...args) => {
        const orig = args[0];
        if (typeof rule.rep === 'string' && rule.rep.includes('$1')) {
          return rule.rep.replace('$1', args[1] || '');
        }
        return matchCase(orig, rule.rep);
      });
    }
  }

  return { issues, fixed: unmaskProtected(working, tokens) };
}

/**
 * Call LanguageTool REST API (self-hosted LANGUAGETOOL_URL or free public api.languagetool.org/v2/check).
 */
async function callLanguageTool(text, lang = 'en') {
  const baseLang = String(lang || 'en').toLowerCase().split('-')[0];
  const ltLang = LT_LANG_MAP[baseLang];
  if (!ltLang) return null; // LanguageTool does not support Vietnamese natively; Vale handles VI

  const url = (process.env.LANGUAGETOOL_URL || DEFAULT_LT_URL).trim();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 9000);
  try {
    const body = new URLSearchParams({
      text: String(text || '').slice(0, 6000),
      language: ltLang,
      disabledRules: 'WHITESPACE_RULE,UPPERCASE_SENTENCE_START'
    });
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'PPP-Translate/1.0'
      },
      body: body.toString(),
      signal: ctl.signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.matches) ? data.matches : [];
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Check a list of document blocks with Vale-style rules + LanguageTool API.
 * Returns { engine, issues: [...], fixes: [{ id, fixed }] }.
 */
async function checkAcademicGrammar(blocks = [], targetLang = 'vi') {
  const proseBlocks = (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && !['figure', 'math', 'table', 'masthead', 'authors', 'pagenote', 'reference'].includes(b.type))
    .filter((b) => typeof (b.translated || b.source) === 'string' && String(b.translated || b.source).trim().length >= 12)
    .slice(0, 45);

  const issues = [];
  const fixes = [];
  let ltUsed = false;

  for (const b of proseBlocks) {
    const raw = String(b.translated || b.source);
    const vale = runValeAcademicRules(raw, targetLang);
    let bestFixed = vale.fixed;
    for (const iss of vale.issues) {
      issues.push({ blockId: b.id, ...iss });
    }

    // Run LanguageTool on top blocks when target language is supported (en/fr/de/es/zh/ja/etc.)
    if (LT_LANG_MAP[String(targetLang || '').toLowerCase().split('-')[0]] && fixes.length < 18) {
      const { masked, tokens } = maskProtected(bestFixed);
      const matches = await callLanguageTool(masked, targetLang);
      if (Array.isArray(matches)) {
        ltUsed = true;
        // Apply non-overlapping safe replacements from right to left
        const safeMatches = matches
          .filter((m) => m && m.length > 0 && Array.isArray(m.replacements) && m.replacements.length > 0)
          .filter((m) => !masked.slice(m.offset, m.offset + m.length).includes('PPPTOK'))
          .slice(0, 6);

        let patched = masked;
        for (const m of [...safeMatches].sort((a, b2) => b2.offset - a.offset)) {
          const orig = masked.slice(m.offset, m.offset + m.length);
          const rep = m.replacements[0].value;
          if (!rep || rep === orig) continue;
          issues.push({
            blockId: b.id,
            source: 'languagetool',
            rule: m.rule?.id || 'LT',
            message: m.shortMessage || m.message || 'Lỗi ngữ pháp / chính tả',
            original: orig,
            suggestion: rep,
            autoFixable: true
          });
          patched = patched.slice(0, m.offset) + rep + patched.slice(m.offset + m.length);
        }
        bestFixed = unmaskProtected(patched, tokens);
      }
    }

    if (bestFixed !== raw) {
      fixes.push({ id: b.id, fixed: bestFixed });
    }
  }

  return {
    engine: ltUsed ? 'languagetool+vale' : 'vale-academic',
    checkedBlocks: proseBlocks.length,
    issues: issues.slice(0, 60),
    fixes
  };
}

module.exports = {
  runValeAcademicRules,
  checkAcademicGrammar
};
