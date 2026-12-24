// The detector that decides which paragraphs are still untranslated: a miss leaves English on the page, a false alarm costs
// a paid request. The browser and server versions must agree on the cases that have gone wrong before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isClientSkippedBlock, isClientBlockUnderTranslated, isAlreadyInTargetLanguage } from '../public/js/untranslated.mjs';

const { isBlockUnderTranslated } = createRequire(import.meta.url)('../lib/translator.js');
const EN_TO_VI = { sourceLang: 'en', targetLang: 'vi' };
const flagged = (source, translated) => {
  const client = isClientBlockUnderTranslated({ type: 'paragraph', source, translated }, EN_TO_VI);
  const server = isBlockUnderTranslated({ type: 'paragraph', source, translated }, translated, EN_TO_VI);
  assert.equal(client, server, `browser and server disagree: ${source.slice(0, 50)}`);
  return client;
};

test('left in English, fully or partly, is reported', () => {
  const s = 'The participants were recruited from three public hospitals between January and March.';
  assert.equal(flagged(s, s), true);
  assert.equal(flagged(
    'We surveyed 200 nurses. The results of the study show that the workload was associated with burnout and poor sleep quality in the sample.',
    'Chúng tôi khảo sát 200 điều dưỡng. The results of the study show that the workload was associated with burnout and poor sleep quality in the sample.'
  ), true);
  assert.equal(flagged(
    'Blended learning improves engagement and satisfaction among undergraduate students significantly.',
    'Học tập kết hợp improves engagement and satisfaction among undergraduate students significantly.'
  ), true);
  assert.equal(flagged('Assessment Of Student Engagement', 'Assessment Of Student Engagement'), true);
  assert.equal(flagged('(In 2019, the government announced a new policy for rural schools.)', '(In 2019, the government announced a new policy for rural schools.)'), true);
});

test('names that stay in English are not reported', () => {
  assert.equal(flagged(
    'that are commonly used in Zambia, i.e., Chemotherapy (Isometamidium chloride and Diminazene aceturate) Cyfluthrin pour-on and Cypermethrin treated targets (Deltamethrin).',
    'thường được sử dụng ở Zambia, tức là Hóa trị liệu (Isometamidium clorua và Diminazene aceturate) Cyfluthrin rót vào và mục tiêu được điều trị bằng Cypermethrin (Deltamethrin).'
  ), false);
  assert.equal(flagged('Gloria M. Mulenga¹,²,³', 'Gloria M. Mulenga¹,²,³'), false);
  assert.equal(flagged('Gloria M. Mulenga;', 'Gloria M. Mulenga;'), false);
});

test('addresses and citation groups are not sent at all', () => {
  for (const source of ['cambridge.org/par', 'doi.org/10.1017/S0031182024001070', '(Simukoko et al., 2011; MFL, 2017; Mulenga et al., 2021).']) {
    assert.equal(isClientSkippedBlock({ type: 'paragraph', source }), true, source);
    assert.equal(flagged(source, source), false, source);
  }
});

test('English lines inside a Vietnamese paper are done, not untranslated', () => {
  const VI_TO_EN = { sourceLang: 'vi', targetLang: 'en' };
  const both = (source, translated) => {
    const client = isClientBlockUnderTranslated({ type: 'paragraph', source, translated }, VI_TO_EN);
    assert.equal(client, isBlockUnderTranslated({ type: 'paragraph', source, translated }, translated, VI_TO_EN), source);
    return client;
  };
  for (const line of ['Science and Technology', 'of Technology', 't t a “Support Vector Machines”']) assert.equal(both(line, line), false, line);
  const sentence = 'Việc phân nhóm các cụm từ tiếng Việt đóng một vai trò hết sức quan trọng.';
  assert.equal(both(sentence, sentence), true);
  // the other direction is unchanged: English left in an English-to-Vietnamese job is still reported
  assert.equal(flagged('Science and Technology', 'Science and Technology'), true);
});

test('a passage already written in English stays as printed when translating into English', () => {
  const VI_TO_EN = { sourceLang: 'vi', targetLang: 'en' };
  const examples = [
    'NP He ] [VP reckons ] [NP the current account deficit ] [VP will narrow ] [PP to ] [NP only # 1.8 billion ] [PP in ] [NP September ] .',
    'This paper presents a method for Vietnamese text chunking with conditional random fields.'
  ];
  for (const s of examples) {
    assert.equal(isAlreadyInTargetLanguage(s, 'en'), true, s);
    assert.equal(isClientSkippedBlock({ type: 'paragraph', source: s }, 'en'), true, s);
    assert.equal(isClientBlockUnderTranslated({ type: 'paragraph', source: s, translated: s }, VI_TO_EN), false, s);
    assert.equal(isBlockUnderTranslated({ type: 'paragraph', source: s }, s, VI_TO_EN), false, s);
    // only into English: the same lines still go to the translator for a Vietnamese target
    assert.equal(isAlreadyInTargetLanguage(s, 'vi'), false, s);
  }
  const toTranslate = [
    'Chúng ta có thể thấy các nhãn cụm từ bao gồm the following items and more.', // Vietnamese with a few English words
    'Die Ergebnisse zeigen, dass in der Studie ein Zusammenhang besteht und was man an ihr ablesen kann.', // German
    'Les résultats sont présentés dans le tableau, on a un lien entre les deux variables.', // French
    'Mô tả một cụm động từ',
    'Verb Phrase and more', // too short to judge: left to the model
    'Как показано в таблице, the results and the data are similar.',
    'Die Ergebnisse werden im Buch The Theory of Games and the Economy ausführlich beschrieben und diskutiert.',
    'Zie ook The History of the Decline and Fall of the Roman Empire voor een uitgebreide bespreking van het onderwerp.'
  ];
  for (const s of toTranslate) assert.equal(isAlreadyInTargetLanguage(s, 'en'), false, s);
  // the server keeps the same rule: an echo of one of these is still reported there as well as in the browser
  const AUTO = { sourceLang: 'auto', targetLang: 'en' };
  for (const s of toTranslate.filter((x) => !/[ăâđêôơư]/i.test(x) && !/\p{Script=Cyrillic}/u.test(x))) {
    assert.equal(isBlockUnderTranslated({ type: 'paragraph', source: s }, s, AUTO), isClientBlockUnderTranslated({ type: 'paragraph', source: s, translated: s }, AUTO), s);
  }
  assert.equal(isBlockUnderTranslated({ type: 'paragraph', source: examples[0] }, examples[0], AUTO), false);
});
