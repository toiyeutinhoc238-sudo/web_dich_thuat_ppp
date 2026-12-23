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

// Found with 280 real papers from 86 countries: a language the app does not offer must come back "unknown", never as a look-alike it does offer.
const OTHER = {
  cs: 'Výsledky výzkumu ukazují, že studenti vysokých škol zažívají během zkouškového období vysokou úroveň stresu a že podpora rodiny hraje důležitou roli v jejich pohodě, která je podle autorů nezbytná pro úspěšné studium.',
  sk: 'Výsledky výskumu ukazujú, že študenti vysokých škôl zažívajú počas skúškového obdobia vysokú úroveň stresu a že podpora rodiny zohráva dôležitú úlohu v ich pohode, ktorá je podľa autorov nevyhnutná pre úspešné štúdium.',
  hu: 'A kutatás eredményei azt mutatják, hogy az egyetemi hallgatók a vizsgaidőszak alatt magas szintű stresszt élnek meg, és hogy a család támogatása fontos szerepet játszik a jóllétükben, ami szerint a szerzők nélkülözhetetlen a sikeres tanuláshoz.',
  hr: 'Rezultati istraživanja pokazuju da studenti tijekom ispitnog roka doživljavaju visoku razinu stresa te da potpora obitelji ima važnu ulogu u njihovoj dobrobiti, što je prema autorima nužno za uspješno studiranje i da su rezultati također potvrđeni.',
  ro: 'Rezultatele cercetării arată că studenții universității trăiesc un nivel ridicat de stres în timpul sesiunii de examene și că sprijinul familiei joacă un rol important în bunăstarea lor, ceea ce este, potrivit autorilor, necesar pentru o învățare de succes.',
  sv: 'Resultaten av studien visar att universitetsstudenter upplever en hög nivå av stress under tentamensperioden och att stöd från familjen spelar en viktig roll för deras välbefinnande, vilket enligt författarna är nödvändigt för ett framgångsrikt lärande.',
  da: 'Resultaterne af undersøgelsen viser, at universitetsstuderende oplever et højt niveau af stress i eksamensperioden, og at støtte fra familien spiller en vigtig rolle for deres trivsel, hvilket ifølge forfatterne er nødvendigt for en vellykket læring.',
  fi: 'Tutkimuksen tulokset osoittavat, että yliopisto-opiskelijat kokevat tenttiaikana korkean stressitason ja että perheen tuki on tärkeässä roolissa heidän hyvinvoinnissaan, mikä on kirjoittajien mukaan välttämätöntä onnistuneelle oppimiselle.',
  sw: 'Matokeo ya utafiti huu yanaonyesha kuwa wanafunzi wa vyuo vikuu hupata kiwango cha juu cha msongo wa mawazo wakati wa mitihani na kuwa msaada wa familia una nafasi muhimu katika ustawi wao, jambo ambalo ni muhimu kwa kujifunza kwa mafanikio na pia kwa maisha.',
  bg: 'Резултатите от изследването показват, че студентите изпитват високо ниво на стрес по време на изпитната сесия и че подкрепата на семейството играе важна роля в тяхното благосъстояние, което според авторите е необходимо за успешното обучение.',
  sr: 'Резултати истраживања показују да студенти током испитног рока доживљавају висок ниво стреса и да подршка породице има важну улогу у њиховој добробити, што је према ауторима неопходно за успешно студирање.',
  el: 'Τα αποτελέσματα της έρευνας δείχνουν ότι οι φοιτητές του πανεπιστημίου βιώνουν υψηλό επίπεδο άγχους κατά την εξεταστική περίοδο και ότι η στήριξη της οικογένειας παίζει σημαντικό ρόλο στην ευημερία τους.',
  he: 'תוצאות המחקר מראות כי סטודנטים באוניברסיטה חווים רמה גבוהה של לחץ בתקופת הבחינות וכי תמיכת המשפחה ממלאת תפקיד חשוב ברווחתם ובהצלחתם בלימודים.',
  ta: 'ஆய்வின் முடிவுகள் பல்கலைக்கழக மாணவர்கள் தேர்வு காலத்தில் அதிக மன அழுத்தத்தை அனுபவிப்பதாகவும் குடும்ப ஆதரவு அவர்களின் நலனில் முக்கிய பங்கு வகிப்பதாகவும் காட்டுகின்றன.',
  bn: 'গবেষণার ফলাফল দেখায় যে বিশ্ববিদ্যালয়ের শিক্ষার্থীরা পরীক্ষার সময় উচ্চ মাত্রার মানসিক চাপ অনুভব করে এবং পরিবারের সহায়তা তাদের সুস্থতায় গুরুত্বপূর্ণ ভূমিকা পালন করে।'
};

test('Czech, Slovak, Hungarian, Croatian, Romanian, Nordic, Finnish, Swahili, Bulgarian, Serbian, Greek, Hebrew, Tamil, Bengali are "unknown" - not a look-alike', () => {
  for (const [lang, sample] of Object.entries(OTHER)) {
    assert.equal(detectLanguage(sample), null, lang);
    assert.equal(detectLanguage((sample + ' ').repeat(4), null), null, lang + ' x4');
  }
});

test('Romanian has ă â î but no tone marks: it is never "Vietnamese" (it used to be)', () => {
  assert.notEqual(detectLanguage(OTHER.ro), 'vi');
  // real Vietnamese still is, also when the PDF stores the tone marks as separate combining characters
  assert.equal(detectLanguage(SAMPLES.vi), 'vi');
  assert.equal(detectLanguage(SAMPLES.vi.normalize('NFD')), 'vi');
});

test('an author list, garbage from a broken font, or Greek maths letters do not decide the language', () => {
  const authors = Array.from({ length: 60 }, (_, i) => `${String.fromCharCode(65 + (i % 26))}. Surname${i}${(i % 9) + 1}`).join(', ');
  assert.equal(detectLanguage(authors), null);
  assert.equal(detectLanguage('Z q p z g ] 7 o a e i w y é ñ ô è è è è è è è è è è è è è è è è è è è è è è è è è è è è è è è'), null);
  assert.equal(detectLanguage(SAMPLES.en + ' \u03b1 \u03b2 \u03b3 \u03b4 \u03b5 \u03b6 \u03b7 \u03b8 ' + SAMPLES.en), 'en');
});
