/**
 * Lightweight, offline language detection for uploaded documents.
 * Returns one of the app's language codes (vi, en, zh, ja, ko, fr, de, es, it, pt, ru, ar, hi, th, id, pl, nl, tr) or null.
 */
const STOP = {
  en: 'the of and to in is that for with as are was this by on be from or an which it not have has were their can also these we our'.split(' '),
  fr: 'le la les des du de un une et est que qui dans pour pas sur au aux avec ce cette sont par plus nous vous ont être'.split(' '),
  de: 'der die das und ist nicht ein eine mit von zu den dem für auf auch sich werden wird wie bei oder sind nach über'.split(' '),
  es: 'el la los las de que y en un una es se por con para su al lo como más pero sus le ha este esta son entre'.split(' '),
  it: 'il lo la i gli le di che e un una è per con non si da sono come più ma dei del della nel alla anche'.split(' '),
  pt: 'o a os as de que e um uma é para com não se por mais como mas dos das do da em no na ao também são'.split(' '),
  id: 'yang dan di ke dari ini itu untuk dengan pada adalah dalam tidak akan juga oleh atau sebagai karena dapat'.split(' '),
  nl: 'de het een en van in is dat op te voor met zijn niet aan er maar om ook als bij door naar'.split(' '),
  pl: 'i w nie na z do to się jest że o jak ale po co tak za od przez dla oraz lub który'.split(' '),
  tr: 've bir bu için ile de da çok daha olarak olan gibi ancak en ne kadar veya her ise'.split(' ')
};

const VI_UNIQUE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi;

export function detectLanguage(text) {
  const t = String(text || '').slice(0, 12000);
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
  // Cyrillic / Arabic script shared with languages the app does not offer as a source: say "unknown" rather than guess Russian / Arabic
  if (share(cyr) > 0.3) return count(/[\u0456\u0457\u0454\u0491\u045e\u0452\u045b\u0459\u045a\u045f\u0453\u045c]/gi) / cyr > 0.01 ? null : 'ru';
  if (share(arab) > 0.3) return count(/[\u067e\u0686\u0698\u06af\u06a9\u06cc\u0679\u0688\u0691\u06ba\u06d2\u06be]/g) > count(/[\u0643\u064a]/g) ? null : 'ar';
  if (share(deva) > 0.3) return 'hi';
  if (share(thai) > 0.3) return 'th';

  // Latin script: Vietnamese has many letters no other Latin language uses
  const viUnique = count(VI_UNIQUE);
  if (viUnique / letters > 0.02) return 'vi';
  // Turkish has few stand-alone function words (it glues them on), but ı and ğ are almost only Turkish
  if (count(/[\u0131\u011f\u0130\u011e]/g) / letters > 0.01) return 'tr';

  const words = t.toLowerCase().match(/\p{L}+/gu) || [];
  const scores = {};
  for (const [lang, list] of Object.entries(STOP)) {
    const set = new Set(list);
    let c = 0;
    for (const w of words) if (set.has(w)) c++;
    scores[lang] = c / words.length;
  }
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0.06 ? best[0] : null;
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
