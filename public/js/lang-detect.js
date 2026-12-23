/**
 * Lightweight, offline language detection for uploaded documents.
 * Returns one of the app's language codes (vi, en, zh, ja, ko, fr, de, es, it, pt, ru, ar, hi, th, id, pl, nl, tr) or null.
 *
 * "null" means "not sure / not a language the app offers", and the toolbar then stays on "auto". A confident WRONG answer is worse than
 * null: it used to turn Czech into Portuguese, Croatian into Polish, Romanian into Vietnamese and Bulgarian into Russian.
 * Checked on 280 real papers from 86 countries (see scripts/build-world-corpus.js).
 */
const STOP = {
  en: 'the of and to in is that for with as are was this by on be from or an which it not have has were their can also these we our'.split(' '),
  fr: 'le la les des du de un une et est que qui dans pour pas sur au aux avec ce cette sont par plus nous vous ont être'.split(' '),
  de: 'der die das und ist nicht ein eine mit von zu den dem für auf auch sich werden wird wie bei oder sind nach über'.split(' '),
  es: 'el la los las de que en un una es se por con para su al lo como más pero sus le ha este esta son entre'.split(' '),
  it: 'il lo la gli le di che un una per con non si da sono come più ma dei del della nel alla anche'.split(' '),
  pt: 'os as de que um uma para com não se por mais como mas dos das do da em no na ao também são'.split(' '),
  id: 'yang dan di ke dari ini itu untuk dengan pada adalah dalam tidak akan juga oleh atau sebagai karena dapat'.split(' '),
  nl: 'de het een en van in is dat op te voor met zijn niet aan er maar om ook als bij door naar'.split(' '),
  pl: 'nie na do to się jest że jak ale po co tak za od przez dla oraz lub który'.split(' '),
  tr: 've bir bu için ile de da çok daha olarak olan gibi ancak en ne kadar veya her ise'.split(' ')
};

// Latin-script languages the app does NOT offer. They are only listed so that their text is not taken for a look-alike
// (Czech for Portuguese, Croatian/Swahili for Polish, Hungarian for Portuguese, Romanian for French ...): a win here means "unknown".
// Words that are also very common in the offered languages (de, a, is, be, an ...) are left out on purpose.
const OTHER_STOP = {
  cs: 'se na je že pro jako byl byla bylo které který která jsou nebo ale při také tak ve ke má podle může jeho její být jsme'.split(' '),
  sk: 'sa na je že pre ako bol bola bolo ktoré ktorý ktorá sú alebo ale pri tiež tak vo ku má podľa môže jeho jej byť'.split(' '),
  hu: 'az és hogy nem egy meg van volt már csak vagy ez azt ami mint kell lehet még között által alapján szerint'.split(' '),
  hr: 'je se da su koji koja koje što kao ili ali nije bi iz pri kroz te će ovaj ova ovo također sa od na za do bio bila bilo biti samo jer može već nego ako kada gdje'.split(' '),
  sl: 'in je da se ki so kot pa tudi bi ali pri ter lahko ni bo'.split(' '),
  ro: 'și şi în la cu pe care este sunt nu din pentru că mai sau fost dar prin între au cel această acest'.split(' '),
  sv: 'och att det är som på för av med till den har inte om ett men var jag så också från kan eller vid'.split(' '),
  da: 'og at det er til på af med den har ikke om et men var jeg så også fra kan eller ved som'.split(' '),
  fi: 'ja on ei että oli se hän mutta kun tai myös sekä joka jotka tämä ovat olla ole niin kuin jos vain'.split(' '),
  sw: 'na ya wa kwa ni za katika la kuwa cha hii huo kama pia hiyo yake wake vya ili'.split(' '),
  lt: 'ir yra kad su iš kaip tai bet buvo ne ar tik jų jo jos apie per'.split(' '),
  lv: 'un ir ka par no uz ar kā tas bet vai kas kuri tiek lai arī'.split(' '),
  et: 'ja on et ei see kui oli ka või aga mis oma nii kuid selle'.split(' ')
};

// Letters only Vietnamese has: tone marks stacked on a vowel (ạ ế ộ ...) and ơ ư. NOT ă â ê ô đ: Romanian, Portuguese, French and
// Croatian use those too, and counting them is what turned Romanian into "Vietnamese".
const VI_TONE = /[ơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi;
// Scripts of languages the app does not offer (Greek, Armenian, Hebrew, Georgian, Bengali ... Sinhala, Lao, Tibetan, Myanmar, Ethiopic, Khmer, Mongolian)
const OTHER_SCRIPTS = /[\u0370-\u03ff\u1f00-\u1fff\u0530-\u058f\u0590-\u05ff\u10a0-\u10ff\u0980-\u0dff\u0e80-\u0fff\u1000-\u109f\u1200-\u137f\u1780-\u18af]/g;

export function detectLanguage(text) {
  const t = String(text || '').slice(0, 12000).normalize('NFC');
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters < 40) return null;
  const count = (re) => (t.match(re) || []).length;

  const kana = count(/[\u3040-\u30ff]/g);
  const han = count(/[\u4e00-\u9fff]/g);
  const hangul = count(/[\uac00-\ud7af]/g);
  const cyr = count(/[\u0400-\u04ff]/g);
  const arab = count(/[\u0600-\u06ff]/g);
  const deva = count(/[\u0900-\u097f]/g);
  const thai = count(/[\u0e00-\u0e7f]/g);
  const share = (n) => n / letters;
  if (share(kana) > 0.08) return 'ja';
  if (share(hangul) > 0.2) return 'ko';
  if (share(han) > 0.2) return 'zh';
  // Cyrillic script is shared with languages the app does not offer as a source: say "unknown" rather than guess Russian
  if (share(cyr) > 0.3) {
    if (count(/[\u0456\u0457\u0454\u0491\u045e]/gi) / cyr > 0.01) return null; // Ukrainian, Belarusian: і ї є ґ ў
    if (count(/[\u0452\u045b\u0459\u045a\u045f\u0453\u045c\u0458\u0455]/gi) / cyr > 0.005) return null; // Serbian, Macedonian: ђ ћ љ њ џ ѓ ќ ј ѕ
    // Bulgarian: "ъ" is a common vowel there, while ы э ё do not exist; in Russian it is the other way round
    if (count(/\u044a/gi) / cyr > 0.003 && count(/[\u044b\u044d\u0451]/gi) / cyr < 0.002) return null;
    return 'ru';
  }
  // Arabic script is shared with Persian and Urdu
  if (share(arab) > 0.3) return count(/[\u067e\u0686\u0698\u06af\u06a9\u06cc\u0679\u0688\u0691\u06ba\u06d2\u06be]/g) > count(/[\u0643\u064a]/g) ? null : 'ar';
  if (share(deva) > 0.3) return 'hi';
  if (share(thai) > 0.3) return 'th';
  // Greek, Hebrew, Bengali, Tamil ... : not offered. Without this, the English abstract of a Greek thesis made it "English".
  if (share(count(OTHER_SCRIPTS)) > 0.25) return null;

  // Latin script: Vietnamese has many letters no other Latin language uses
  if (share(count(VI_TONE)) > 0.02) return 'vi';
  // Turkish has few stand-alone function words (it glues them on), but ı and ğ are almost only Turkish
  if (count(/[\u0131\u011f\u0130\u011e]/g) / letters > 0.01) return 'tr';

  // one-letter tokens (initials in an author list, "a" / "i" / "o" of half the Latin languages, garbage from a broken font) prove nothing
  const words = (t.toLowerCase().match(/\p{L}+/gu) || []).filter((w) => w.length > 1);
  if (words.length < 8) return null;
  const scores = {};
  for (const [lang, list] of [...Object.entries(STOP), ...Object.entries(OTHER_STOP)]) {
    const set = new Set(list);
    let c = 0;
    for (const w of words) if (set.has(w)) c++;
    scores[lang] = c / words.length;
  }
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0.06 && STOP[best[0]] ? best[0] : null;
}

export function detectLanguageFromBlocks(blocks) {
  let text = '';
  for (const b of blocks || []) {
    if (typeof b?.source === 'string' && b.type !== 'reference') {
      text += b.source + '\n';
      if (text.length > 12000) break;
    }
  }
  return detectLanguage(text);
}
