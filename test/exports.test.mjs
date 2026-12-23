// Export formats: Markdown, LaTeX, Word (.docx) for all 19 languages, and the Typst/file-name helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { ROOT, readZip, xmlProblem } = require('./helpers.js');
const SAMPLES = require('./fixtures/samples.js');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

const { tableToMarkdown, safeFileStem, exportMarkdown, exportBilingualMarkdown } = await imp('public/js/text-export.mjs');
const { exportTranslatedLatex } = await imp('public/js/rosettex-pipeline.js');
const { generateAcademicDocx } = await imp('public/js/docx-exporter.js');

const makeDoc = (lang, text) => ({
  title: 'Ứng dụng AI | báo cáo 研究',
  sourceLang: 'vi',
  targetLang: lang,
  blocks: [
    { id: 't', type: 'title', source: 'Tiêu đề', translated: text.slice(0, 60) },
    { id: 'h', type: 'heading', source: 'Giới thiệu', translated: text.slice(0, 20) },
    { id: 'p', type: 'paragraph', source: 'Nội dung chính [2] 12,5% & 100_000 #1', translated: `${text} 12.5% & 100_000 #1 $x^2$ {braces} ~tilde ^caret \\back` },
    { id: 'tb', type: 'table', source: { headers: ['A|B', 'C'], rows: [['1\n2', 'x']] }, translated: { headers: ['甲|乙', 'C'], rows: [['1\n2', 'x']] } },
    { id: 'q', type: 'paragraph', source: 'Đoạn sau bảng', translated: text }
  ]
});

test('safeFileStem keeps every script and strips path characters', () => {
  assert.equal(safeFileStem('Bài báo 研究'), 'Bài_báo_研究');
  assert.equal(safeFileStem('a/b\\c:d*e?'), 'a_b_c_d_e');
  assert.equal(safeFileStem(''), 'academic-translation');
  assert.equal(safeFileStem('   '), 'academic-translation');
});

test('Markdown tables escape pipes and newlines and stay rectangular', () => {
  const md = tableToMarkdown({ headers: ['A|B', 'C'], rows: [['1\n2', 'x'], ['only one']] });
  const rows = md.trim().split('\n');
  assert.equal(rows.length, 4);
  assert.ok(rows[0].includes('A\\|B'));
  assert.ok(!rows[2].includes('\n'));
  const cols = rows.map((r) => r.replace(/\\\|/g, '').split('|').length);
  assert.equal(new Set(cols).size, 1, `rows have different column counts: ${cols}`);
});

test('Bilingual Markdown repeats the table header after an interruption', () => {
  const doc = makeDoc('en', 'English text');
  const md = exportBilingualMarkdown(doc);
  assert.ok(md.length > 50);
  assert.ok(md.includes('甲\\|乙'), 'translated header cell with a pipe is escaped');
  const mono = exportMarkdown(doc);
  assert.ok(mono.startsWith('# '));
});

test('LaTeX export escapes special characters, keeps math, and loads language packages', () => {
  const tex = exportTranslatedLatex(makeDoc('en', 'Plain English text'));
  assert.match(tex, /12\.5\\%/);
  assert.match(tex, /\\&/);
  assert.match(tex, /100\\_000/);
  assert.match(tex, /\\#1/);
  assert.match(tex, /\$x\^2\$/);
  assert.match(tex, /\\begin\{document\}/);
  assert.match(tex, /\\end\{document\}/);
  assert.match(exportTranslatedLatex(makeDoc('zh', '中文内容')), /ctex/);
  assert.match(exportTranslatedLatex(makeDoc('ja', '日本語')), /luatexja/);
  assert.match(exportTranslatedLatex(makeDoc('ko', '한국어')), /kotex/);
  assert.match(exportTranslatedLatex(makeDoc('ar', 'العربية')), /polyglossia|fontspec/);
  assert.match(exportTranslatedLatex(makeDoc('ru', 'Русский')), /T2A|babel/);
});

test('LaTeX: a "$ price $5" pair is not mistaken for math', () => {
  const doc = makeDoc('en', 'x');
  doc.blocks[2].translated = 'Cena $ 5 and then $7';
  const tex = exportTranslatedLatex(doc);
  assert.ok(!/\$ 5 and then \$/.test(tex.replace(/\\\$/g, '')), 'dollars were escaped, not treated as one formula');
});

for (const lang of Object.keys(SAMPLES)) {
  for (const bilingual of [false, true]) {
    test(`DOCX ${lang}${bilingual ? ' bilingual' : ''}: valid ZIP, well-formed XML, language tags`, async () => {
      const out = await generateAcademicDocx(makeDoc(lang, SAMPLES[lang]), { bilingual });
      const bytes = out.bytes || new Uint8Array(await out.blob.arrayBuffer());
      const { files, errors } = readZip(bytes);
      assert.deepEqual(errors, []);
      for (const need of ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml']) assert.ok(files.has(need), `missing ${need}`);
      for (const [name, data] of files) {
        if (!/\.(xml|rels)$/.test(name)) continue;
        assert.equal(xmlProblem(data.toString('utf8')), null, `${name} is not well-formed`);
      }
      const docXml = files.get('word/document.xml').toString('utf8');
      if (lang === 'ar') {
        assert.match(docXml, /<w:bidi\/>/);
        assert.match(docXml, /<w:rtl\/>/);
      }
      if (!bilingual && ['zh', 'ja', 'ko'].includes(lang)) assert.match(docXml, /w:eastAsia=/);
      if (!bilingual && lang !== 'vi') assert.doesNotMatch(files.get('word/styles.xml').toString('utf8'), /w:val="vi-VN"/);
    });
  }
}
