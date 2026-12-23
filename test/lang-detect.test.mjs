// Language detection of an uploaded document: right for the 18 languages the app offers, and "unknown" (not a wrong guess) for look-alike scripts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { ROOT } = require('./helpers.js');
const SAMPLES = require('./fixtures/samples.js');
const { detectLanguage } = await import(pathToFileURL(path.join(ROOT, 'public/js/lang-detect.js')).href);

test('a sentence of each supported language is recognised (Turkish used to be missed)', () => {
  for (const lang of ['vi', 'en', 'zh', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'pt', 'ru', 'ar', 'hi', 'th', 'id', 'pl', 'nl', 'tr']) {
    assert.equal(detectLanguage(SAMPLES[lang]), lang, lang);
    assert.equal(detectLanguage((SAMPLES[lang] + ' ').repeat(3)), lang, lang + ' x3');
  }
});

test('Ukrainian, Persian and Urdu are not reported as Russian / Arabic', () => {
  const uk = 'Дослідження показало, що студенти університету відчувають значний рівень стресу під час екзаменаційної сесії, а також що підтримка родини відіграє важливу роль у їхньому добробуті та навчанні.';
  const fa = 'این پژوهش نشان می‌دهد که دانشجویان دانشگاه در دوره امتحانات سطح بالایی از استرس را تجربه می‌کنند و حمایت خانواده نقش مهمی در سلامت آنها دارد. چگونه می‌توانیم گزارش را بهتر کنیم؟';
  const ur = 'اس تحقیق سے معلوم ہوتا ہے کہ یونیورسٹی کے طلبہ امتحانات کے دوران شدید دباؤ محسوس کرتے ہیں اور خاندان کی مدد ان کی صحت کے لیے اہم کردار ادا کرتی ہے۔ ٹھیک ہے، ہم جاری رکھتے ہیں۔';
  assert.equal(detectLanguage(uk), null);
  assert.equal(detectLanguage(fa), null);
  assert.equal(detectLanguage(ur), null);
  assert.equal(detectLanguage('Исследование показало, что студенты университета испытывают значительный уровень стресса во время экзаменационной сессии, а поддержка семьи играет важную роль в их благополучии.'), 'ru');
});

test('too little text is "unknown", never a guess', () => {
  assert.equal(detectLanguage(''), null);
  assert.equal(detectLanguage('Hello world'), null);
  assert.equal(detectLanguage(null), null);
});
