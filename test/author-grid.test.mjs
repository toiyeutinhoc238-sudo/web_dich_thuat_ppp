// Author blocks set side by side under the title (public/js/author-grid.mjs): found, read column by column, institution names
// joined; anything that is not an author block is left alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findAuthorGrid, runsOnInGrid, gridBlockType } from '../public/js/author-grid.mjs';

const W = 595;
const H = 842;
const line = (text, x, y, width, fontSize = 10.7) => ({ text, x, right: x + width, width, y, bottom: y + fontSize, fontSize, colIndex: -1 });
const columns = (grid) => {
  const out = Array.from({ length: grid.colCount }, () => []);
  for (const m of [...grid.members].sort((a, b) => a.line.y - b.line.y)) out[m.col].push(m.line.text);
  return out;
};

// the geometry of a real Vietnamese paper: two centred author columns, then "Tóm tắt" and the abstract
const PAPER = [
  line('Phân cụm từ Tiếng Việt bằng phương pháp học máy cấu trúc', 119, 121, 356, 13.6),
  line('Nguyễn Lê Minh', 176, 152, 77),
  line('Cao Hoàng Trụ', 328, 152, 72),
  line('Japan Advanced Institute of', 155, 164, 120),
  line('Ho Chi Minh City University', 296, 164, 137, 11.7),
  line('Science and Technology', 162, 177, 105),
  line('of Technology', 331, 178, 68, 11.7),
  line('Tóm tắt', 87, 214, 40, 11.7),
  line('Việc phân nhóm các cụm từ tiếng Việt đóng một vai trò hết sức quan trọng trong các ứng', 87, 239, 420, 11.7)
];

test('two author columns are found and read column by column', () => {
  const grid = findAuthorGrid(PAPER, W, H);
  assert.ok(grid);
  assert.equal(grid.colCount, 2);
  assert.equal(grid.centred, true);
  assert.deepEqual(columns(grid), [
    ['Nguyễn Lê Minh', 'Japan Advanced Institute of', 'Science and Technology'],
    ['Cao Hoàng Trụ', 'Ho Chi Minh City University', 'of Technology']
  ]);
});

test('wrapped institution names are joined, separate levels and e-mails are not', () => {
  assert.equal(runsOnInGrid('Japan Advanced Institute of', 'Science and Technology'), true);
  assert.equal(runsOnInGrid('Ho Chi Minh City University', 'of Technology'), true);
  assert.equal(runsOnInGrid('Department of Physics,', 'Faculty of Science'), true);
  assert.equal(runsOnInGrid('Trường Đại học Công nghệ và', 'Đại học Quốc gia Hà Nội'), true);
  assert.equal(runsOnInGrid('Faculty of Information Technology', 'University of Science'), false);
  assert.equal(runsOnInGrid('Nguyen Van Le', 'University of Science'), false); // "Le" is a name, not the French article
  assert.equal(runsOnInGrid('University of Science', 'minh@example.edu'), false);
  assert.equal(runsOnInGrid('John Smith', 'a Faculty of Science'), false);
});

test('a name heads its column, everything else is affiliation', () => {
  for (const name of ['Nguyễn Lê Minh', 'Cao Hoàng Trụ', 'Jan van der Berg', 'Maria Rossi¹,*', 'Nguyễn Văn Khoa', '王小明']) assert.equal(gridBlockType(name, true), 'authors', name);
  for (const other of ['Japan Advanced Institute of Science and Technology', 'Trường Đại học Bách khoa', '清华大学', 'minh@example.edu', 'the method of this paper']) assert.equal(gridBlockType(other, true), 'affiliation', other);
  assert.equal(gridBlockType('Hanoi', false), 'affiliation');
});

test('pages without a side-by-side author block are left alone', () => {
  // names side by side over one shared institution
  assert.equal(findAuthorGrid([line('Alice Example', 150, 150, 80), line('Bob Sample', 370, 150, 70), line('University of Examples', 230, 163, 135)], W, H), null);
  // article history in two columns
  assert.equal(findAuthorGrid([
    line('Received: 1 May 2024', 90, 150, 110), line('Accepted: 2 June 2024', 380, 150, 115),
    line('Revised: 3 May 2024', 90, 163, 108), line('Published: 4 July 2024', 380, 163, 118)
  ], W, H), null);
  // two columns of running text that the column detection missed: no column opens with a name or an institution
  const body = [];
  for (let i = 0; i < 6; i++) {
    body.push(line('the university library keeps the records of every sample', 60, 150 + i * 12, 232, 10));
    body.push(line('which the institute then compares with the earlier results', 310, 150 + i * 12, 232, 10));
  }
  assert.equal(findAuthorGrid(body, W, H), null);
  // a signature block of a cover page: no institution anywhere in it
  assert.equal(findAuthorGrid([line('Alice Example', 90, 150, 80), line('Bob Sample', 380, 150, 70), line('Carol Test', 90, 163, 60), line('Dan Trial', 380, 163, 55)], W, H), null);
});

// found by comparing old and new extraction on 291 papers
test('justified text in two columns is never taken for an author block, however much it talks about universities', () => {
  const japanese = [];
  for (let i = 0; i < 6; i++) {
    japanese.push(line('の留学生教育が大きな問題となっている大学で', 45, 260 + i * 16, 227, 10));
    japanese.push(line('を各大学は大学院在籍学生へ開放する予定である', 310, 260 + i * 16, 227, 10));
  }
  assert.equal(findAuthorGrid(japanese, W, H), null);
  const english = [];
  for (let i = 0; i < 4; i++) {
    english.push(line('University Of Examples Research Report Of', 60, 160 + i * 12, 232, 10));
    english.push(line('Institute Of Applied Studies Annual Review', 310, 160 + i * 12, 232, 10));
  }
  assert.equal(findAuthorGrid(english, W, H), null);
});

test('a column of names beside a column of affiliations, and titles before names', () => {
  // names with affiliation marks stay names (they are never translated)
  assert.equal(gridBlockType('Huỳnh Hoàng Tuấn, Huỳnh Nguyễn Ngọc Hân, Thái Thị Ngọc Thuý ⁺', true), 'authors');
  assert.equal(gridBlockType('prof. dr hab. inż. Dorota Brzezińska', true), 'authors');
  assert.equal(gridBlockType('Anna Rossiᵃ,ᵇ*', true), 'authors');
  // institutions in other languages are not names
  for (const org of ['Politechnika Łódzka, Wydział Mechaniczny', 'Uniwersytet Warszawski', 'Universidad de Sevilla', 'Universität Wien', 'Istanbul Üniversitesi']) assert.equal(gridBlockType(org, true), 'affiliation', org);
  const grid = findAuthorGrid([
    line('Huỳnh Hoàng Tuấn,', 76, 188, 87), line('Đại học Cần Thơ', 218, 194, 68),
    line('Huỳnh Nguyễn Ngọc Hân,', 76, 200, 112), line('Tác giả liên hệ, Email: ttnthuy@ctu.edu.vn', 218, 206, 180),
    line('Thái Thị Ngọc Thuý ⁺', 76, 212, 96)
  ], W, H);
  assert.ok(grid);
  assert.deepEqual(columns(grid)[0], ['Huỳnh Hoàng Tuấn,', 'Huỳnh Nguyễn Ngọc Hân,', 'Thái Thị Ngọc Thuý ⁺']);
});
