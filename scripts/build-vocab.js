#!/usr/bin/env node
/**
 * Builds public/js/vocab-data.mjs (domain term glossaries) from the text of the vocabulary PDFs in "từ vựng/".
 *   1) node scripts/extract-vocab-text.js            -> writes data/vocab_text.json (needs puppeteer-core + Chrome, dev only)
 *   2) node scripts/build-vocab.js [data/vocab_text.json]
 * The generated file is NOT meant to be committed unless you own / may redistribute the source lists.
 */
const fs = require('fs');
const path = require('path');

const SRC = process.argv[2] || path.join(__dirname, '..', 'data', 'vocab_text.json');
const OUT = path.join(__dirname, '..', 'public', 'js', 'vocab-data.mjs');

/** file name pattern -> bundle (the app domain ids that should use it) */
const BUNDLES = [
  { re: /200-tu-vung.*ke-toan|50-thuat-ngu.*ke-toan|tu-dien-thuat-ngu-ke-toan|kiem-toan/i, id: 'accounting', label: 'Kế toán — Kiểm toán', domains: ['finance-banking', 'economics', 'business-mgmt'] },
  { re: /bao[-_]hiem/i, id: 'insurance', label: 'Bảo hiểm', domains: ['finance-banking', 'economics'] },
  { re: /quang-cao|marketing/i, id: 'marketing', label: 'Marketing — Quảng cáo', domains: ['business-mgmt', 'media-comm'] },
  { re: /xuất nhập khẩu|xuat-nhap-khau/i, id: 'trade', label: 'Xuất nhập khẩu — Logistics', domains: ['trade-logistics', 'business-mgmt', 'economics'] },
  { re: /bat-dong-san/i, id: 'realestate', label: 'Bất động sản', domains: ['real-estate', 'economics', 'civil-arch'] },
  { re: /Xây dựng|vat-lieu-xay-dung/i, id: 'construction', label: 'Xây dựng — Vật liệu', domains: ['civil-arch', 'engineering'] },
  { re: /y-te-suc-khoe|dieu-duong|dung-cu-y-te/i, id: 'medical', label: 'Y tế — Điều dưỡng', domains: ['biomed', 'nursing-dentistry', 'public-health', 'pharmacy'] },
  { re: /may-mac/i, id: 'garment', label: 'May mặc — Dệt may', domains: ['textile-garment', 'materials-chem-eng'] },
  { re: /du-lich/i, id: 'tourism', label: 'Du lịch', domains: ['tourism-hospitality'] },
  { re: /chu-de-may-tinh/i, id: 'computer', label: 'Máy tính — Internet', domains: ['cs-ai', 'software-eng', 'data-science', 'cybersecurity', 'cv-nlp', 'electrical-eng'] },
  { re: /thuat-toan/i, id: 'math', label: 'Toán học', domains: ['mathematics', 'data-science', 'physics', 'education'] },
  { re: /moi-truong/i, id: 'environment', label: 'Môi trường', domains: ['earth-env', 'forestry', 'public-health'] },
  { re: /luat-phap/i, id: 'law', label: 'Luật pháp', domains: ['law', 'sociology'] },
  { re: /phong-bep/i, id: 'food', label: 'Ẩm thực — Nhà bếp', domains: ['food-science', 'tourism-hospitality'] }
];

const VI_DIAC = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
const POS = /\s*\((?:n|v|adj|adv|prep|conj|pron|det|abbr|n\.|v\.|adj\.|adv\.|noun|verb)\)(?:\s*\((?:n|v|adj|adv)\))*/gi;
const VI_NODIAC_START = new Set(['cho', 'la', 'va', 'cua', 'tren', 'duoi', 'mot', 'nhu', 'tu', 'khong', 'co', 'an', 'in', 'to']);

const cleanEn = (s) => s.replace(POS, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–•·*:;,.]+|[\s\-–•·*:;,]+$/g, '').trim();
const cleanVi = (s) => s.replace(/\s+/g, ' ').replace(/^[\s\-–•·*:;,.]+|[\s\-–•·*:;,]+$/g, '').trim();

/** PDF text with broken letter spacing ("M ắ c n ợ", "R eal", "hoặ c") is dropped instead of guessed */
const BAD_SINGLES = (str, allowEn) => str.split(/\s+/).some((t) => t.length === 1 && /\p{L}/u.test(t) && !(allowEn && /^[aAI]$/.test(t)) && !/^[ôyàơưÔYÀƠƯ]$/u.test(t));
function validPair(en, vi) {
  if (!en || !vi) return false;
  if (/^\(/.test(vi) || (vi.match(/\(/g) || []).length !== (vi.match(/\)/g) || []).length || (en.match(/\(/g) || []).length !== (en.match(/\)/g) || []).length) return false;
  if (BAD_SINGLES(en, true) || BAD_SINGLES(vi, false)) return false;
  if (VI_DIAC.test(en) || (VI_DIAC.test(vi) && /[A-Za-z]{4,}\s*[:;=]/.test(vi))) return false;
  if (/[=:]|\bSTT\b|Nghĩa|Từ [Vv]ựng/.test(vi) || /\.\s+\S/.test(vi.replace(/\.$/, ''))) return false;
  if (/(^|\s)(?:to\s+)?[a-z]+\s+[A-ZÀ-Ỹ]/.test(vi) && !VI_DIAC.test(vi)) return false;
  if (!/^[A-Za-z][A-Za-z0-9 ,()\/'’&.\-]*$/.test(en)) return false;
  if (VI_DIAC.test(en)) return false;
  if (/\d/.test(en)) return false;
  const ew = en.split(/\s+/).length;
  if (ew > 6 || en.length < 2 || en.length > 60) return false;
  if (vi.length > 70 || vi.split(/\s+/).length > 12) return false;
  if (!/[A-Za-zÀ-ỹ]/.test(vi)) return false;
  if (/^[A-Za-z0-9 ,()\/'’&.\-]+$/.test(vi) && vi.toLowerCase() === en.toLowerCase()) return false;
  if (/[:;]/.test(en)) return false;
  return true;
}

function parseLine(raw) {
  // bullets from Symbol/Wingdings arrive as private-use glyphs: drop anything before the first letter/digit
  let line = raw.replace(/\u00a0/g, ' ').replace(/^[^A-Za-zÀ-ỹ0-9]+/, '').replace(/\s+/g, ' ').trim();
  if (!line || line.length < 4) return null;
  // strip leading list markers / numbering (only when letters follow)
  line = line.replace(/^(?:[–\-•·*►]\s*)?(?:\d{1,4}\s*[.)]?\s+(?=[A-Za-z]))?/, '').trim();
  // 1) "English: Tiếng Việt" (or "Tiếng Việt: English")
  const c = line.indexOf(':');
  if (c > 1 && c < 70) {
    let l = cleanEn(line.slice(0, c));
    let r = cleanVi(line.slice(c + 1));
    if (VI_DIAC.test(l) && !VI_DIAC.test(r)) [l, r] = [r, l];
    if (validPair(l, r)) return [l, r];
    return null;
  }
  // 2) "English term (n) Tiếng Việt" / "English term Tiếng Việt": boundary at the first Vietnamese-looking token
  const toks = line.split(' ');
  let b = toks.findIndex((t) => VI_DIAC.test(t));
  if (b <= 0) return null;
  while (b > 1 && VI_NODIAC_START.has(toks[b - 1].toLowerCase())) b--;
  const en = cleanEn(toks.slice(0, b).join(' '));
  const vi = cleanVi(toks.slice(b).join(' '));
  return validPair(en, vi) ? [en, vi] : null;
}

function main() {
  const src = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  const out = {};
  const report = [];
  for (const [file, v] of Object.entries(src)) {
    const bundle = BUNDLES.find((b) => b.re.test(file));
    if (!bundle) { report.push(`SKIP ${file}`); continue; }
    if (v.err || !v.pages) { report.push(`ERR  ${file}`); continue; }
    const text = v.pages.join('\n');
    const dest = (out[bundle.id] ||= { label: bundle.label, domains: bundle.domains, pairs: new Map() });
    let n = 0;
    for (const raw of text.split('\n')) {
      const p = parseLine(raw);
      if (!p) continue;
      const key = p[0].toLowerCase();
      if (!dest.pairs.has(key)) { dest.pairs.set(key, p); n++; }
    }
    report.push(`${String(n).padStart(5)}  ${bundle.id.padEnd(13)} ${file}`);
  }
  const data = {};
  let total = 0;
  for (const [id, d] of Object.entries(out)) {
    data[id] = { label: d.label, domains: d.domains, pairs: [...d.pairs.values()] };
    total += data[id].pairs.length;
  }
  fs.writeFileSync(OUT, `// GENERATED by scripts/build-vocab.js from the "từ vựng" PDFs - do not edit by hand.\nexport default ${JSON.stringify(data)};\n`);
  console.log(report.join('\n'));
  console.log(`\n${total} term pairs in ${Object.keys(data).length} bundles -> ${path.relative(process.cwd(), OUT)}`);
  if (process.env.SAMPLE) for (const [id, d] of Object.entries(data)) console.log(`\n[${id}]`, d.pairs.filter((_, i) => i % Math.max(1, Math.floor(d.pairs.length / 6)) === 0).slice(0, 6).map((p) => p.join(' = ')).join(' | '));
}
main();
