// Authors set side by side under the title ("name over institution" in two or more columns) come out of the PDF text layer
// row by row, so the columns interleave and every line ends up on its own. These helpers find that grid on an article's first
// page, so the layout engine can read it column by column and join each wrapped institution name.

// unmistakable institution words: a line carrying one is never a person's name ("Khoa" and "Trường" alone are also given names)
const ORGANISATION_RE = /universi|uniwersyt|univerz|üniversite|egyetem|institu|istitut|instytut|politech|politecn|polytech|facult|faculd|fakult|facolt|wydział|depart|départ|dipartimento|school|college|laborat|academ|akadem|hospital|klinik|szpital|cent(?:re|er|ro)\b|zentrum|hochschule|katedra|škola|szkoł|escuela|escola|école|đại\s*học|cao\s*đẳng|học\s*viện|viện\s|trung\s*tâm|大学|学院|研究|医院|대학|университет|институт|факультет|кафедр|академ|جامعة|كلية|معهد|विश्वविद्यालय|มหาวิทยาลัย/i;
// a grid is only taken for an author block when something in it looks like an institution or an e-mail address
const INSTITUTION_RE = new RegExp(`${ORGANISATION_RE.source}|trường|viện|khoa\\b|연구소|@`, 'i');
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// section labels and article-history lines: the author block ends before them
const STOP_RE = /^\W{0,3}(?:abstract|summary|tóm\s*tắt|keywords?\b|key\s*words|từ\s*khóa|article\s*(?:info|history)|a\s*r\s*t\s*i\s*c\s*l\s*e|highlights|introduction|giới\s*thiệu|đặt\s*vấn\s*đề|resumen|resumo|résumé|zusammenfassung|streszczenie|słowa\s*kluczowe|wprowadzenie|abstrak|kata\s*kunci|özet|sommario|riassunto|palavras|palabras|аннотация|摘\s*要|关\s*键\s*词|received|accepted|published|revised|available\s+online|doi\b|issn\b|vol(?:ume\b|\.)|ngày\s+nhận)/i;
// lower case only: a capitalised "Le", "La" or "Do" at the end of a line is a name
const RUNS_ON_END_RE = /(?:(?:^|\s)(?:of|and|for|the|in|at|on|de|del|des|du|la|le|di|da|do|der|für|und|et|y|và|về|của)|&|-|,)\s*$/;
const PARTICLE_RE = /^(?:and|và|van|von|de|da|der|den|bin|binti|al)$/;
const HONORIFIC_RE = /^(?:prof|dr|hab|inż|mgr|doc|ing|dipl|assoc|asst|pgs|gs|ts|ths|ncs|mr|mrs|ms|md|phd|msc|bsc)$/i;
// names in scripts without capitals (Chinese, Korean, Thai, Arabic ...) are short
const UNCASED_NAME_RE = /^\p{Lo}[\p{Lo}\p{M}]{0,7}$/u;
// affiliation marks around a name: digits, stars, daggers, superscript letters
const MARKS_RE = /[^\p{L}\p{M}]+|[ʰ-ʸᵃ-ᵪⁱⁿ]+/gu;
const MAX_ROWS = 8; // a name, a few affiliation lines, an e-mail: anything longer is running text

const middle = (l) => (l.x + l.right) / 2;
const SMALL_WORD_RE = /^(?:of|and|the|for|in|at|on|de|del|des|du|la|le|di|da|do|der|für|und|et|y|và)$/i;

/** An institution line written as a proper name ("Ho Chi Minh City University"), not a sentence that mentions one. */
function isOrganisationLine(text) {
  const t = String(text).trim();
  if (!ORGANISATION_RE.test(t)) return false;
  // running Chinese / Japanese / Korean text mentions universities too: an institution line is short and has no clause punctuation
  if (CJK_RE.test(t)) return !/[，、；。．]/.test(t) && t.replace(/\s+/g, '').length <= 30;
  const words = t.split(/[\s,;&()]+/).filter((w) => w && !SMALL_WORD_RE.test(w));
  return words.length <= 12 && words.filter((w) => /^[\p{Lu}\p{Lo}\d]/u.test(w)).length >= words.length * 0.5;
}

/** Running text set in columns is justified: two wide lines, or any three lines, of one column share both edges. */
function isJustified(members, pageW) {
  return members.some(({ line, col }) => {
    const twins = members.filter((o) => o.col === col && Math.abs(o.line.x - line.x) <= 2 && Math.abs(o.line.right - line.right) <= 2).length;
    return twins >= 3 || (twins === 2 && line.width >= pageW * 0.3);
  });
}

/**
 * @param {{x:number,right:number,width:number,y:number,bottom:number,fontSize:number,text:string}[]} lines
 *        text lines of the article's first page (y grows downwards)
 * @returns {{colCount:number, centred:boolean, members:{line:object,col:number}[]}|null}
 */
export function findAuthorGrid(lines, pageW, pageH) {
  // lines the column detection already put in columns count too: it needs four lines a column, and splits neither names nor institutions
  const zone = lines
    .filter((l) => l.y > pageH * 0.08 && l.y < pageH * 0.5 && String(l.text || '').trim())
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const line of zone) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(line.y - row[0].y) <= Math.max(3, line.fontSize * 0.6)) row.push(line);
    else rows.push([line]);
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);

  const usable = (l) => l.width < pageW * 0.44 && !STOP_RE.test(l.text.trim()) && !/[。．]/.test(l.text);
  for (let start = 0; start < rows.length; start++) {
    const heads = rows[start];
    // the grid opens with two to four short lines side by side, well apart from one another
    if (heads.length < 2 || heads.length > 4) continue;
    if (!heads.every((l, i) => usable(l) && (i === 0 || (l.x - heads[i - 1].right >= Math.max(12, l.fontSize) && middle(l) - middle(heads[i - 1]) >= pageW * 0.2)))) continue;
    // every column opens with a person or an institution (never with a line of running text)
    if (!heads.every((l) => isOrganisationLine(l.text) || gridBlockType(l.text, true) === 'authors')) continue;
    // a line belongs to the column it is centred under, or flush left with
    const columnOf = (l) => {
      const hits = [];
      heads.forEach((h, i) => { if (Math.abs(middle(l) - middle(h)) <= pageW * 0.07 || Math.abs(l.x - h.x) <= 6) hits.push(i); });
      return hits.length === 1 ? hits[0] : -1;
    };
    const members = [];
    let sideBySide = 0;
    let count = 0;
    let bottom = -Infinity;
    for (let r = start; r < rows.length; r++) {
      const row = rows[r];
      if (r > start && row[0].y - bottom > Math.max(...row.map((l) => l.fontSize)) * 1.3) break;
      const cols = row.map(columnOf);
      // a line that spans the columns (a shared institution, the abstract) closes the grid
      if (cols.includes(-1) || new Set(cols).size !== cols.length || !row.every(usable)) break;
      row.forEach((line, i) => members.push({ line, col: cols[i] }));
      count++;
      if (row.length >= 2) sideBySide++;
      bottom = Math.max(bottom, ...row.map((l) => l.bottom));
    }
    if (sideBySide >= 2 && count <= MAX_ROWS && !isJustified(members, pageW) && members.some((m) => INSTITUTION_RE.test(m.line.text))) {
      const centred = members.every((m) => Math.abs(middle(m.line) - middle(heads[m.col])) <= 6);
      return { colCount: heads.length, centred, members };
    }
  }
  return null;
}

/** Inside one column of the grid: is `next` the rest of the line `prev` (a wrapped institution name)? */
export function runsOnInGrid(prev, next) {
  const a = String(prev || '').trim();
  const b = String(next || '').trim();
  if (!a || !b || /@|https?:|www\./i.test(`${a} ${b}`)) return false;
  // "a Faculty of ..." is a marked affiliation of its own, not the end of the line above
  if (/^[a-z]\s*(?=\p{Lu})/u.test(b)) return false;
  return RUNS_ON_END_RE.test(a) || /^(?:\p{Ll}|&)/u.test(b);
}

/** Block type of one piece of the grid: a person's name (never translated) heads its column, the rest is affiliation. */
export function gridBlockType(text, isColumnHead) {
  const t = String(text || '').replace(/\*+/g, '').trim();
  if (!isColumnHead || t.length > 200 || /@|\d{4,}/.test(t) || ORGANISATION_RE.test(t)) return 'affiliation';
  const words = t.split(/[\s,;&.]+/).map((w) => w.replace(MARKS_RE, '')).filter(Boolean);
  const isName = words.length >= 1 && words.length <= 30 && words.every((w) => /^\p{Lu}/u.test(w) || PARTICLE_RE.test(w) || HONORIFIC_RE.test(w) || UNCASED_NAME_RE.test(w));
  return isName ? 'authors' : 'affiliation';
}
