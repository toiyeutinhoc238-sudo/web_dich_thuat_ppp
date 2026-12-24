// D_{R}, T_{c}, x^{T}: how the PDF reader writes a sub- or superscript letter that has no Unicode script form.
// Every place that shows or translates text must treat it as a real script, never as separate letters.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { ROOT, readZip } = require('./helpers.js');
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const { renderRichAcademicText } = await imp('public/js/math-renderer.js');
const { generateAcademicDocx } = await imp('public/js/docx-exporter.js');
const { protectText, restoreText } = await imp('public/js/device-translator.js');

test('screen: script marks become sub and superscripts; ordinary underscores stay', () => {
  const html = renderRichAcademicText('Voltage V_{R} across *D_{T}* gives x^{T} and file_name a_b.');
  assert.match(html, /V<sub>R<\/sub>/);
  assert.match(html, /<em>D<sub>T<\/sub><\/em>/);
  assert.match(html, /x<sup>T<\/sup>/);
  assert.match(html, /file_name a_b\./);
  assert.doesNotMatch(html, /_\{|\^\{/);
});

test('Word export: script marks become real subscript and superscript runs, inside bold and italic too', async () => {
  const out = await generateAcademicDocx({
    title: 'Scripts', sourceLang: 'vi', targetLang: 'en',
    blocks: [{ id: 'p', type: 'paragraph', source: 'x', translated: 'The diffusivity D_{R} and **the tensor M^{T}** are used.' }]
  });
  const bytes = out.bytes || new Uint8Array(await out.blob.arrayBuffer());
  const xml = readZip(bytes).files.get('word/document.xml').toString('utf8');
  const runs = [...xml.matchAll(/<w:r>(?:(?!<\/w:r>)[\s\S])*?<w:vertAlign w:val="(subscript|superscript)"\/>(?:(?!<\/w:r>)[\s\S])*?<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(runs, ['subscript:R', 'superscript:T']);
  assert.doesNotMatch(xml, /_\{|\^\{/);
});

test('LaTeX export: script marks become math, ordinary underscores are escaped', async () => {
  const { exportTranslatedLatex } = await imp('public/js/rosettex-pipeline.js');
  const tex = exportTranslatedLatex({ targetLang: 'en', blocks: [{ id: 'p', type: 'paragraph', source: 'x', translated: 'D_{R} and x^{T} in file_name with $y_1$.' }] });
  assert.ok(tex.includes('D$_{R}$ and x$^{T}$ in file\\_name with $y_1$.'), tex);
});

test('Typst export: script marks become #sub and #super, and do not swallow what follows', async () => {
  const { generateTypstSource } = await imp('public/js/typst-exporter.js');
  const typ = generateTypstSource({ title: 'D_{R} study', targetLang: 'en', blocks: [{ id: 'p', type: 'paragraph', source: 'x', translated: 'D_{R}(t), x^{T} and file_name.' }] });
  assert.ok(typ.includes('D#sub[R];(t), x#super[T]; and file\\_name.'), typ);
  assert.ok(typ.includes('#set document(title: "DR study")'), typ);
});

test('free translators: the mark is held together with its letter', () => {
  const { masked, values } = protectText('Hệ số D_{R} và nhiệt độ T_{c} của mẫu.');
  assert.deepEqual(values, ['D_{R}', 'T_{c}']);
  assert.equal(restoreText(masked, values).text, 'Hệ số D_{R} và nhiệt độ T_{c} của mẫu.');
  assert.deepEqual(protectText('the energy_{x} term').values, ['_{x}'], 'a long word before the mark is still translated');
});
