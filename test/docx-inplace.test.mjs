// In-place .docx translation: styles, tables, links, text boxes and headers survive; language / RTL tags are written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { ROOT, xmlProblem } = require('./helpers.js');
globalThis.window = { JSZip };
globalThis.DOMParser = DOMParser;
globalThis.XMLSerializer = XMLSerializer;
const { parseDocxForTranslation, buildTranslatedDocx } = await import(pathToFileURL(path.join(ROOT, 'public/js/docx-inplace.js')).href);

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const DOC = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Machine learning for crops</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">This is </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:t xml:space="preserve"> and </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r><w:r><w:t xml:space="preserve"> text.</w:t></w:r></w:p>
<w:p><w:r><w:t>Name</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>Value</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell one</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:hyperlink r:id="rId9"><w:r><w:t>See website</w:t></w:r></w:hyperlink></w:p>
<w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><w:txbxContent><w:p><w:r><w:t>Box text here</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>Box text here</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
</w:body></w:document>`;
const HDR = `<?xml version="1.0"?><w:hdr ${NS}><w:p><w:r><w:t>Page header</w:t></w:r></w:p></w:hdr>`;

async function sample() {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types/>');
  z.file('word/document.xml', DOC);
  z.file('word/header1.xml', HDR);
  z.file('word/media/a.png', 'PNGDATA');
  return z.generateAsync({ type: 'nodebuffer' });
}
const fake = (blocks, tag) => blocks.map((b) => ({ id: b.id, translated: `${tag}:` + b.source.replace(/⟦F\d+⟧/g, (m) => m) }));

test('parse finds paragraphs of body, table, link, text box and header; marks formatted runs', async () => {
  const p = await parseDocxForTranslation(await sample(), 'x.docx');
  assert.equal(p.title, 'Machine learning for crops');
  const src = p.blocks.map((b) => b.source);
  assert.ok(src.includes('⟦F1⟧This is ⟦F2⟧bold⟦F3⟧ and ⟦F4⟧italic⟦F5⟧ text.'));
  for (const t of ['Cell one', 'See website', 'Box text here', 'Page header']) assert.ok(src.includes(t), `missing: ${t}`);
  assert.equal(p.blocks[0].type, 'title');
});

test('build keeps formatting, tables, media and writes the translation back', async () => {
  const buf = await sample();
  const p = await parseDocxForTranslation(buf, 'x.docx');
  const tr = p.blocks.map((b) => ({ id: b.id, translated: b.source.replace('This is', 'Đây là').replace(' text.', ' văn bản.') }));
  const out = await buildTranslatedDocx(buf, tr);
  assert.equal(out.replaced, out.total);
  const z = await JSZip.loadAsync(Buffer.from(await out.blob.arrayBuffer()));
  assert.equal(await z.file('word/media/a.png').async('string'), 'PNGDATA');
  const xml = await z.file('word/document.xml').async('string');
  assert.equal(xmlProblem(xml), null);
  assert.match(xml, /<w:rPr><w:b\/><\/w:rPr><w:t>bold<\/w:t>/, 'bold run kept');
  assert.match(xml, /<w:rPr><w:i\/><\/w:rPr><w:t>italic<\/w:t>/, 'italic run kept');
  assert.match(xml, /Đây là/);
  assert.match(xml, /<w:tab\/>/);
  assert.match(xml, /<w:hyperlink r:id="rId9">/);
  assert.match(await z.file('word/header1.xml').async('string'), /Page header/);
});

test('target language writes lang tags, East Asian / complex-script fonts and RTL in schema order', async () => {
  const buf = await sample();
  const p = await parseDocxForTranslation(buf, 'x.docx');
  const tr = p.blocks.map((b) => ({ id: b.id, translated: b.source }));
  const get = async (lang) => (await JSZip.loadAsync(Buffer.from(await (await buildTranslatedDocx(buf, tr, { targetLang: lang })).blob.arrayBuffer()))).file('word/document.xml').async('string');
  const ar = await get('ar');
  assert.match(ar, /<w:bidi\/>/);
  assert.match(ar, /<w:rtl\/><w:lang w:bidi="ar-SA"\/>/, 'rtl must come right before lang');
  assert.match(ar, /<w:rFonts w:cs="Arial"\/>/);
  const tw = await get('zh-TW');
  assert.match(tw, /w:eastAsia="PMingLiU"/);
  assert.match(tw, /<w:lang w:eastAsia="zh-TW"\/>/);
  assert.match(await get('ja'), /Yu Gothic/);
  assert.match(await get('ko'), /Malgun Gothic/);
  assert.match(await get('th'), /w:bidi="th-TH"/);
  assert.doesNotMatch(await get('en'), /w:rtl|w:bidi/);
  assert.equal(xmlProblem(ar), null);
});

test('bidi goes into pPr before spacing/jc when they exist', async () => {
  const z = new JSZip();
  z.file('word/document.xml', `<?xml version="1.0"?><w:document ${NS}><w:body><w:p><w:pPr><w:pStyle w:val="A"/><w:spacing w:after="0"/><w:jc w:val="left"/></w:pPr><w:r><w:t>Hello world</w:t></w:r></w:p></w:body></w:document>`);
  const buf = await z.generateAsync({ type: 'nodebuffer' });
  const p = await parseDocxForTranslation(buf, 'y.docx');
  const out = await buildTranslatedDocx(buf, [{ id: p.blocks[0].id, translated: 'مرحبا بالعالم' }], { targetLang: 'ar' });
  const xml = await (await JSZip.loadAsync(Buffer.from(await out.blob.arrayBuffer()))).file('word/document.xml').async('string');
  assert.match(xml, /<w:pStyle w:val="A"\/><w:bidi\/><w:spacing/);
});

test('non-DOCX input is rejected', async () => {
  const z = new JSZip();
  z.file('hello.txt', 'x');
  const bad = await z.generateAsync({ type: "nodebuffer" });
  await assert.rejects(() => parseDocxForTranslation(bad, "x.docx"), /DOCX/);
});
