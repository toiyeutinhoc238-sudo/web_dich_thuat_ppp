// Legacy Vietnamese font repair must fire on TCVN3/VNI text and NEVER on ordinary Unicode Vietnamese (regression: "Nghiên" -> "Nghiờn").
import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ROOT } = require('./helpers.js');
const { detectLegacyFontEncoding, tcvn3ToUnicode, vniToUnicode, repairLegacyPdfItems, repairControlSpaces, repairMathsGlyphs } = await import(pathToFileURL(path.join(ROOT, 'public/js/pdf-hard-shield.js')).href);

const SENTENCES = [
  'Nghiên cứu về ngôn ngữ lập trình Python và các ứng dụng của trí tuệ nhân tạo hỗ trợ việc học tập.',
  'Phương pháp phân tích và tổng hợp lý thuyết: Chúng tôi đã nghiên cứu và đánh giá hiệu quả của AI.',
  'Giao diện người dùng chính, xử lý hình ảnh, video, nhận diện khuôn mặt và theo dõi đặc điểm.',
  'Cấu tạo chung của hệ thống gồm các thành phần: quản lý pomodoro, hỏi đáp, quản lý ngày tháng.',
  'toán học hoà hợp huê dòng qua suốt thuở góp ý đã ôn úa ưa ông được nói hỏi quê',
  'Thời gian phản ứng trung bình của phần mềm trong môi trường kiểm soát khá tốt, độ chính xác cao.'
];

test('ordinary Unicode Vietnamese is never treated as a legacy encoding', () => {
  for (const s of SENTENCES) {
    assert.equal(detectLegacyFontEncoding('ABCDEF+TimesNewRoman', s), null, s);
    // also the Latin-1-only subset of a sentence (no ă đ ơ ư or tone-marked letters beyond U+00FF)
    const latin1Only = s.replace(/[^\u0000-\u00ff]/g, 'a');
    assert.equal(detectLegacyFontEncoding('F1', latin1Only), null, latin1Only);
  }
});

test('repairLegacyPdfItems leaves clean text untouched', () => {
  const items = SENTENCES.map((str) => ({ str, fontName: 'g_d0_f1' }));
  const { repairedCount } = repairLegacyPdfItems(items, { g_d0_f1: { fontFamily: 'Times New Roman' } });
  assert.equal(repairedCount, 0);
  assert.deepEqual(items.map((i) => i.str), SENTENCES);
});

test('TCVN3 text with an obfuscated font name is still detected and decoded', () => {
  // build the encoder by inverting the decoder over the Latin-1 range
  const enc = new Map();
  for (let c = 0xa1; c <= 0xff; c++) {
    const u = tcvn3ToUnicode(String.fromCharCode(c));
    if (u !== String.fromCharCode(c) && !enc.has(u)) enc.set(u, String.fromCharCode(c));
  }
  const encode = (s) => [...s.normalize('NFC')].map((ch) => enc.get(ch) ?? ch).join('');
  const sample = SENTENCES.slice(0, 4).map(encode).join(' ');
  const det = detectLegacyFontEncoding('ABCDEF+F1', sample);
  assert.equal(det?.encoding, 'tcvn3');
  assert.equal(tcvn3ToUnicode(encode(SENTENCES[0])).normalize('NFC'), SENTENCES[0].normalize('NFC'));
});

test('legacy font names are recognised without looking at the text', () => {
  assert.equal(detectLegacyFontEncoding('.VnTime', '')?.encoding, 'tcvn3');
  assert.equal(detectLegacyFontEncoding('VNI-Times', '')?.encoding, 'vni');
  assert.equal(detectLegacyFontEncoding('Times New Roman', ''), null);
  assert.equal(typeof vniToUnicode('Vieät Nam'), 'string');
});

test('U+0003 space glyphs: plain spaces in Unicode fonts, ASCII-29 decode in shifted fonts', () => {
  const items = [];
  for (let i = 0; i < 8; i++) items.push({ str: 'Sức', fontName: 'f4' }, { str: '\u0003', fontName: 'f4' });
  for (let i = 0; i < 8; i++) items.push({ str: '7\u0011\u0003', fontName: 'f1' }, { str: 'KLHQ', fontName: 'f1' }, { str: '\u0014\u0015', fontName: 'f1' });
  const r = repairControlSpaces(items);
  assert.equal(r.shiftedFonts, 1);
  assert.equal(items[1].str, ' ');
  assert.equal(items[16].str, 'T. ');
  assert.equal(items[17].str, 'hien');
});

test('maths symbols without a Unicode map are read from their glyph names, blank slots stay blanks', () => {
  const items = [{ str: 'v ∈ ', fontName: 'text' }, { str: '\u0003', fontName: 'mt' }, { str: 'n', fontName: 'text' }, { str: '\u0004', fontName: 'sy' }];
  const names = { mt: { 3: 'Gamma1' }, sy: { 4: 'wreathproduct' } };
  assert.equal(repairMathsGlyphs(items, (font, slot) => names[font]?.[slot] || null), 2);
  assert.deepEqual(items.map((i) => i.str), ['v ∈ ', 'Γ', 'n', '≀']);
  repairControlSpaces(items);
  assert.equal(items[1].str, 'Γ', 'the symbol must not be taken for a blank');
  // slot 3 of a text font is a blank glyph: it is left to the space repair
  const blanks = [{ str: 'Sức', fontName: 'f' }, { str: '\u0003', fontName: 'f' }];
  assert.equal(repairMathsGlyphs(blanks, () => 'G3'), 0);
  repairControlSpaces(blanks);
  assert.equal(blanks[1].str, ' ');
});

test('looksShiftGarbled flags shifted-font text but not clean prose, acronyms or all-caps titles', async () => {
  const { looksShiftGarbled } = await import(pathToFileURL(path.join(ROOT, 'public/js/pdf-hard-shield.js')).href);
  assert.equal(looksShiftGarbled('Objective: 7R GHVFULEH WKH VWUHVV DQ[LHW\\ DQG GHSUHVVLRQ VLWXDWLRQ DPRQJ VWXGHQWV RI University'), true);
  assert.equal(looksShiftGarbled('Tran Van Thien Ngu\\HQ Thi 0\\ /LQK Ngu\\HQ Thi'), true);
  assert.equal(looksShiftGarbled('The DASS-21 scale and WHO guidance were used in the cross-sectional study of 422 students.'), false);
  assert.equal(looksShiftGarbled('THE STATUS OF STRESS, ANXIETY AND DEPRESSION AMONG MEDICAL STUDENTS'), false);
  assert.equal(looksShiftGarbled('Sức khỏe là một trạng thái hoàn toàn thoải mái về tâm thần'), false);
});

// Regression found by auditing open-access papers of 39 languages: Turkish / Finnish / Swedish / German text (ü ö ä ç ß ...) was taken for
// TCVN3 and its letters were rewritten as Vietnamese ones ("Üniversitesi" -> "ĩniversitesi", "içecek" -> "iỗecek").
const OTHER_LANGUAGES = {
  tr: 'Restoran atmosferi müşteri memnuniyeti ile hedonik iyi oluş üzerinde güçlü etkiler yaratır. Çalışmada nicel araştırma yöntemi uygulanmış olup veri toplama aracı olarak anket kullanılmıştır. Kapadokya bölgesindeki restoranlar yerli turistlerin görüşleri doğrultusunda incelenmiştir. Üniversite öğrencilerinin içecek tercihleri ölçülmüştür.',
  fi: 'Tutkimuksessa selvitettiin, miten työntekijöiden hyvinvointi on yhteydessä työpaikan ilmapiiriin. Vastaajat työskentelivät päiväkodeissa ja kouluissa. Tulokset osoittavat, että päätöksenteon läpinäkyvyys lisää työtyytyväisyyttä. Äänestysaktiivisuus säilyi myös viime vuosina.',
  de: 'Über die Wirkung der Maßnahmen können wir noch keine abschließende Aussage treffen. Die Prüfung der Daten für die Jahre müssen wir auf später verschieben. Größere Städte führten häufiger Schulungen für Mitarbeiter durch, während kleinere Gemeinden öfter öffentliche Förderung beantragten.',
  sv: 'Studien undersöker hur lärare upplever sin arbetsmiljö under året. Många ansåg att tiden för planering var otillräcklig, särskilt när eleverna behövde extra stöd. Resultaten är värdefulla för skolledare som vill förbättra förhållandena på arbetsplatsen.',
  fr: 'Le français est une langue où les élèves rencontrent des difficultés de compréhension à l’école primaire. Nous avons présenté la méthode ça et là, mais l’évaluation reste incomplète. Où trouver les données ? Ça dépend de l’échantillon.'
};
test('ordinary text of other Latin-1 languages is never rewritten as TCVN3 / VNI Vietnamese', () => {
  for (const [lang, s] of Object.entries(OTHER_LANGUAGES)) {
    assert.equal(detectLegacyFontEncoding('ABCDEF+TimesNewRoman', s), null, lang);
    const items = [{ str: s, fontName: 'f1' }];
    repairLegacyPdfItems(items, {}, null);
    assert.equal(items[0].str, s, lang + ' text was altered');
  }
});

test('real TCVN3 text is still recognised and repaired', () => {
  // build TCVN3 bytes from Unicode Vietnamese with the inverse of the converter's own table
  const inverse = new Map();
  for (let c = 0x80; c <= 0xff; c++) { const ch = String.fromCharCode(c); const u = tcvn3ToUnicode(ch); if (u !== ch) inverse.set(u, ch); }
  const vi = 'Nghiên cứu về ngôn ngữ lập trình Python và các ứng dụng của trí tuệ nhân tạo hỗ trợ việc học tập của sinh viên đại học.';
  const tcvn = [...vi.normalize('NFC')].map((c) => inverse.get(c) || c).join('');
  assert.notEqual(tcvn, vi);
  assert.deepEqual(detectLegacyFontEncoding('ABCDEF+F1', tcvn), { encoding: 'tcvn3', isAllCaps: false });
  assert.equal(tcvn3ToUnicode(tcvn), vi);
});
