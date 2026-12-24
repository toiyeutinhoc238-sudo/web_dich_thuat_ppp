// Checks on the offered languages: script and character mistakes seen in real translations must be caught, correct text
// must pass (each false alarm costs a request), and every language has writing rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTranslation, getLangStyleRules, pickRepairs, repairRank } from '../public/js/translation-checks.mjs';
import { LANGUAGES_19 } from '../public/js/rosettex-pipeline.js';

const kinds = (source, translated, lang, type = 'paragraph') => checkTranslation({ source, translated, type }, lang).filter((i) => i.level === 'error').map((i) => i.kind);
const EN = 'Data were analysed using logistic regression, adjusting for age and sex (p = 0.42).';

test('every offered language has writing rules', () => {
  for (const { code } of LANGUAGES_19) assert.ok(getLangStyleRules(code).length > 300, `${code}: no rules`);
  assert.match(getLangStyleRules('zh-TW'), /Traditional characters only/);
  assert.match(getLangStyleRules('zh'), /Simplified characters only/);
  assert.match(getLangStyleRules('ko'), /수면의 질/);
});

test('Chinese characters of the other writing form are reported', () => {
  assert.ok(kinds(EN, '数据采用多变量邏輯斯諦迴歸进行分析，并对年龄和性别进行了调整（p = 0.42）。', 'zh').includes('hanform'));
  assert.ok(kinds(EN, '資料採用邏輯斯迴歸分析，調整了年齡與性別的时间（p = 0.42）。', 'zh-TW').includes('hanform'));
  assert.deepEqual(kinds(EN, '数据采用逻辑回归进行分析，并对年龄和性别进行了调整（p = 0.42）。', 'zh'), []);
  // 群, 峰, 秘 and 台 are written this way in Taiwan too
  assert.deepEqual(kinds(EN, '資料採用邏輯斯迴歸分析，調整了年齡與性別，台灣群體的高峰與秘書（p = 0.42）。', 'zh-TW'), []);
  // a character the source holds itself (a name, a quoted title) is left alone
  assert.deepEqual(kinds('The author 張偉 reported this in 2020.', '作者張偉于2020年报告了这一点。', 'zh'), []);
});

test('characters dropped into a word are reported', () => {
  assert.ok(kinds(EN, 'ข้อมูลวิเคราะห์ด้วยการถดถอยโลจิสติกส์พหuตัวแปร (p = 0.42)', 'th').includes('garbled'));
  assert.ok(kinds(EN, 'आयु और लिंग के लिए डेटा का विश्लेषण किया गया (p = 0.42)।् ', 'hi').includes('garbled'));
  assert.ok(kinds(EN, 'आयु और लिंग के लिए ऑड N अनुपात का विश्लेषण किया गया (p = 0.42)।', 'hi').includes('garbled'));
  assert.ok(kinds(EN, 'حُُللت البيانات باستخدام الانحدار اللوجستي مع ضبط العمر والجنس (p = 0.42).', 'ar').includes('garbled'));
  assert.ok(kinds(EN, 'आयु और लिंग के लिए डेटा का विश्लेषण किया गया (p = 0.42)।ब्', 'hi').includes('garbled'));
  assert.ok(kinds(EN, 'Данные анализировали с помощью логистическoй регрессии по возрасту и полу (p = 0,42).', 'ru').includes('garbled'));
});

test('correct text in those scripts raises nothing', () => {
  assert.deepEqual(kinds(EN, 'ข้อมูลวิเคราะห์ด้วยการถดถอยโลจิสติก โดยปรับอายุและเพศ ค่าpของความแตกต่างเท่ากับ 0.42', 'th'), []);
  assert.deepEqual(kinds('A t-test was run in SPSS and AMOS (p = 0.42).', 'أُجري اختبار t باستخدام SPSS وAMOS (p = 0.42).', 'ar'), []);
  // a source cut in mid-sentence by a page break may well end in a short word
  assert.deepEqual(kinds('The difference was small. In', 'अंतर छोटा था। में', 'hi'), []);
  assert.deepEqual(kinds('X-ray images of 20 IT specialists were read.', 'Были изучены рентгенограммы 20 IT-специалистов.', 'ru'), []);
  assert.deepEqual(kinds(EN, 'आँकड़ों का विश्लेषण लॉजिस्टिक रिग्रेशन से किया गया, जिसमें आयु और लिंग के लिए समायोजन किया गया (p = 0.42)।', 'hi'), []);
});

test('an English lead-in left as it was is reported, except where the language spells it the same way', () => {
  const src = 'Limitations: the data were self-reported.';
  assert.ok(kinds(src, 'Limitations: dữ liệu do người tham gia tự báo cáo.', 'vi', 'bullet').includes('leadin'));
  assert.ok(kinds(src, 'Limitations: данные были получены путем самоотчета.', 'ru', 'bullet').includes('leadin'));
  assert.ok(kinds(src, '**Limitations:** dane pochodziły z samoopisu.', 'pl', 'bullet').includes('leadin'));
  assert.deepEqual(kinds(src, 'Hạn chế: dữ liệu do người tham gia tự báo cáo.', 'vi', 'bullet'), []);
  assert.deepEqual(kinds(src, 'Limitations : les données étaient autodéclarées.', 'fr', 'bullet'), []);
  assert.equal(kinds(src, 'Limitations: dữ liệu.', 'vi', 'reference').includes('leadin'), false);
});

test('month numbers written as month names are not lost numbers', () => {
  const vi = 'Nghiên cứu tiến hành từ tháng 3 đến tháng 6 năm 2022 trên 412 sinh viên, công bố ngày 12/5/2023.';
  const en = 'The study ran from March to June 2022 with 412 students and was published on 12 May 2023.';
  assert.equal(kinds(vi, en, 'en').includes('numbers'), false);
  assert.ok(kinds(vi, 'The study ran from March to June 2022 with 41 students, published on 12 May 2023.', 'en').includes('numbers'));
  // where months are written by number, the number must stay
  assert.ok(kinds('调查于2022年3月进行。', '調査は2022年に行われた。', 'ja').includes('numbers'));
});

test('when too many blocks fail, the serious ones are asked for again first', () => {
  const of = (kind, n) => Array.from({ length: n }, () => ({ kind, ...repairRank([{ kind }]) }));
  const picked = pickRepairs([...of('leftover', 50), ...of('hanform', 40), ...of('numbers', 30)]);
  assert.equal(picked.length, 60);
  assert.equal(picked.filter((x) => x.kind === 'numbers').length, 30);
  assert.equal(picked.filter((x) => x.kind === 'hanform').length, 30);
  assert.equal(pickRepairs(of('leftover', 5)).length, 5);
});

test('"not all" turned into "none" is reported, a correct wording is not', () => {
  const src = 'Not all participants completed the follow-up.';
  const wrong = { ko: '모든 참가자가 추적 조사를 완료하지 않았다.', hi: 'सभी प्रतिभागियों ने फॉलो-अप पूरा नहीं किया।', tr: 'Katılımcıların tamamı takibi tamamlamamıştır.', fr: "Tous les participants n'ont pas terminé le suivi.", ja: 'すべての参加者が追跡調査を完了しなかった。', zh: '所有参与者均未完成随访。' };
  const right = { ko: '모든 참가자가 추적 조사를 완료한 것은 아니다.', hi: 'कुछ प्रतिभागियों ने फॉलो-अप पूरा नहीं किया।', tr: 'Bazı katılımcılar takibi tamamlamamıştır.', fr: "Les participants n'ont pas tous terminé le suivi.", ja: 'すべての参加者が追跡調査を完了したわけではない。', zh: '并非所有参与者都完成了随访。' };
  for (const [lang, text] of Object.entries(wrong)) assert.ok(kinds(src, text, lang).includes('scope'), `${lang}: ${text}`);
  for (const [lang, text] of Object.entries(right)) assert.ok(!kinds(src, text, lang).includes('scope'), `${lang}: ${text}`);
  // French in the present tense; a relative clause after "tous" is not this mistake
  assert.ok(kinds('Not all exposed children develop symptoms.', 'Tous les enfants exposés à un air pollué ne développent pas de symptômes.', 'fr').includes('scope'));
  assert.ok(!kinds('Not all exposed children develop symptoms.', 'Les enfants exposés ne développent pas tous des symptômes.', 'fr').includes('scope'));
  assert.ok(!kinds('Not all centres agreed. All patients who did not reply were excluded.', "Certains centres ont refusé. Tous les patients qui n'ont pas répondu ont été exclus.", 'fr').includes('scope'));
  // a second sentence saying "some did not" does not repair the first one
  assert.ok(kinds(src, 'सभी प्रतिभागियों ने फॉलो-अप पूरा नहीं किया। कुछ प्रतिभागियों ने प्रक्रिया पूरी नहीं की।', 'hi').includes('scope'));
  assert.ok(!kinds('All participants did not smoke.', '모든 참가자는 흡연하지 않았다.', 'ko').includes('scope'));
});

test('everyday words a model uses for academic ones are reported', () => {
  assert.ok(kinds('Sleep quality was measured.', '잠의 질을 측정하였다.', 'ko').includes('term'));
  assert.ok(kinds('Screen time and sleep: a study', '스크린 타임과 잠: 연구', 'ko', 'title').includes('term'));
  assert.ok(!kinds('Latent effects of sleep were measured.', '수면의 잠재적 영향을 측정하였다.', 'ko').includes('term'));
  assert.ok(kinds('A total of 20 students took part.', 'Участие приняли 20 учеников.', 'ru').includes('term'));
  assert.ok(!kinds('Students of three secondary schools took part.', 'Участие приняли ученики трех школ.', 'ru').includes('term'));
});

test('a caption label left in English is reported', () => {
  const src = 'Figure 2. Distribution of scores.';
  assert.ok(kinds(src, 'Figure 2. 学年別のスコアの分布。', 'ja', 'caption').includes('leadin'));
  assert.ok(kinds('Table 1. Characteristics', 'Table 1. Đặc điểm', 'vi', 'caption').includes('leadin'));
  assert.ok(!kinds(src, 'Figure 2. Répartition des scores.', 'fr', 'caption').includes('leadin'));
  assert.ok(!kinds(src, 'Hình 2. Phân bố điểm.', 'vi', 'caption').includes('leadin'));
});
