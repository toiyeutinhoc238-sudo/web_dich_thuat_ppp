// Academic writing rules for the offered languages the RosetTeX data (lang-style-data.mjs) does not cover. Same shape:
// short rules for grammar, the decimal and percent conventions of the language, research terms and false friends.

/** Added to a language's rules, whichever file they come from: mistakes of words and script seen in real translations. */
export const LANG_NOTES = {
  vi: '"informed consent" → "đồng thuận tham gia nghiên cứu" (not "đồng thuận có cung cấp thông tin"); "sleep quality" → "chất lượng giấc ngủ".',
  zh: 'Write Simplified characters only, with mainland terms (逻辑回归, 身体质量指数, 置信区间, 比值比, 屏幕); never mix in Traditional characters or Taiwan terms.',
  'zh-TW': 'Write Traditional characters only, with Taiwan terms (邏輯斯迴歸, 身體質量指數, 信賴區間, 勝算比, 螢幕); never mix in Simplified characters or mainland words such as 屏幕.',
  ko: 'Use the Sino-Korean words of academic journals: 수면 and 수면의 질 (never the everyday word 잠), 대학생 / 의대생.',
  ru: 'University students are «студенты»; «ученики» means school pupils and is wrong for them.',
  ar: 'Keep every "and" of the source as «و» between the coordinated items, in titles too.',
  hi: 'Use the established terms: logistic regression → लॉजिस्टिक रिग्रेशन, odds ratio → ऑड्स अनुपात.',
  tr: 'Write the odds ratio as "odds oranı", never "göreceli olasılık".'
};

export default {
  de: {
    style: [
      'Write formal academic German (Wissenschaftsdeutsch) in impersonal or passive constructions; use "wir" only where the source says "we"; no colloquialisms.',
      'Capitalise every noun and write compounds as one word or hyphenated ("Schlafqualität", "Body-Mass-Index", "95%-Konfidenzintervall"), never as separate words.',
      'Put the finite verb second in main clauses and last in subordinate clauses; split very long nested sentences.',
      'Use the decimal comma and a point for thousands ("33,6 %", "1.250", "p < 0,001"), with a space before "%" and units.',
      'Use the established terms: cross-sectional study → Querschnittsstudie, odds ratio → Odds Ratio, confidence interval → Konfidenzintervall (KI), informed consent → informierte Einwilligung, statistically significant → statistisch signifikant.',
      'Keep claim strength: "suggests" → "deutet darauf hin" / "legt nahe" (never "beweist"); "may be associated with" → "könnte mit … assoziiert sein".',
      'Avoid false friends: "actual" → "tatsächlich" (not "aktuell"), "eventually" → "schließlich" (not "eventuell"), "billion" → "Milliarde".'
    ]
  },
  es: {
    style: [
      'Write formal academic Spanish using the "se" passive or impersonal forms; use the first person plural only where the source says "we".',
      'Do not use a gerund for a consequence or a later action ("…, causando…"); write a relative or coordinated clause. Avoid "en base a" and the filler "a nivel de".',
      'Use one decimal mark throughout (the point of the source is accepted) and a space before "%" ("33,6 %" or "33.6 %").',
      'Use the established terms: cross-sectional study → estudio transversal, odds ratio → odds ratio (OR), confidence interval → intervalo de confianza (IC 95 %), informed consent → consentimiento informado, statistically significant → estadísticamente significativo.',
      'Keep claim strength: "suggests" → "sugiere" (never "demuestra"); "may be associated with" → "podría estar asociado con".',
      'Avoid false friends: "actually" → "en realidad" (not "actualmente"), "eventually" → "finalmente" (not "eventualmente"), "assume" → "suponer".',
      'Open questions and exclamations with "¿" and "¡"; keep agreement of gender and number across long noun phrases.'
    ]
  },
  it: {
    style: [
      'Write formal academic Italian with impersonal "si" or passive forms; use "noi" only where the source says "we".',
      'Keep agreement of gender and number (also past participles) and choose articles by the first sound of the following word, including English terms.',
      'Use the decimal comma and a point or space for thousands ("33,6%", "1.250", "p < 0,001"), with no space before "%".',
      'Use the established terms: cross-sectional study → studio trasversale, odds ratio → odds ratio (OR), confidence interval → intervallo di confidenza (IC 95%), informed consent → consenso informato, statistically significant → statisticamente significativo.',
      'Keep claim strength: "suggests" → "suggerisce" (never "dimostra"); "may be associated with" → "potrebbe essere associato a".',
      'Avoid false friends: "actually" → "in realtà" (not "attualmente"), "eventually" → "alla fine" (not "eventualmente"), "consistent" → "coerente".'
    ]
  },
  pt: {
    style: [
      'Write formal academic Portuguese (Brazilian norms unless the text shows European usage), with impersonal "-se" or passive forms; first person plural only where the source says "we".',
      'Get agreement with "se" right ("analisaram-se os dados") and use the crase ("à", "às") only where the preposition meets the article.',
      'Use the decimal comma and a point for thousands ("33,6%", "1.250", "p < 0,001"), with no space before "%".',
      'Use the established terms: cross-sectional study → estudo transversal, odds ratio → razão de chances (OR), confidence interval → intervalo de confiança (IC 95%), informed consent → consentimento livre e esclarecido (or consentimento informado), statistically significant → estatisticamente significativo.',
      'Keep claim strength: "suggests" → "sugere" (never "comprova"); "may be associated with" → "pode estar associado a".',
      'Avoid false friends: "actually" → "na verdade" (not "atualmente"), "eventually" → "por fim" (not "eventualmente"), "assume" → "supor".'
    ]
  },
  id: {
    style: [
      'Write formal Indonesian (bahasa baku, KBBI and EYD): no colloquial words ("nggak", "banget", "kayak"); use "tidak", "sangat", "seperti".',
      'Use natural "di-" passives for methods ("data dianalisis menggunakan …") and do not calque relative clauses with "di mana"; use "yang", "dengan" or a new sentence.',
      'Use standard spellings: analisis, risiko, metode, praktik, kuesioner, persentase.',
      'Do not reduplicate a noun already made plural by a number or "para"/"semua" ("1.250 mahasiswa", not "mahasiswa-mahasiswa").',
      'Use the decimal comma and a point for thousands ("33,6%", "1.250", "p < 0,001").',
      'Use the established terms: cross-sectional study → studi potong lintang, odds ratio → rasio odds (OR), confidence interval → interval kepercayaan (IK 95%), informed consent → persetujuan setelah penjelasan, statistically significant → signifikan secara statistik.',
      'Keep claim strength: "suggests" → "mengisyaratkan" / "mengindikasikan" (never "membuktikan"); "may be associated with" → "mungkin berhubungan dengan".'
    ]
  },
  pl: {
    style: [
      'Write formal academic Polish with impersonal "-no/-to" forms or passive for methods ("przeanalizowano", "wykazano"); use "my" forms only where the source says "we".',
      'Get case government and agreement right, especially after numerals ("2 grupy", "5 grup", "1250 studentów").',
      'Use the decimal comma, a space for thousands and no space before "%" ("33,6%", "p < 0,001"); quotation marks are „…”.',
      'Use the established terms: cross-sectional study → badanie przekrojowe, odds ratio → iloraz szans (OR), confidence interval → przedział ufności (95% CI), informed consent → świadoma zgoda, statistically significant → istotny statystycznie.',
      'Keep claim strength: "suggests" → "sugeruje" (never "dowodzi"); "may be associated with" → "może być związane z".',
      'Avoid false friends: "actually" → "w rzeczywistości" (not "aktualnie"), "eventually" → "ostatecznie" (not "ewentualnie"), "data" → "dane" (not "data").'
    ]
  },
  nl: {
    style: [
      'Write formal academic Dutch with passive or impersonal forms; use "wij" only where the source says "we".',
      'Write compounds as one word ("slaapkwaliteit", "betrouwbaarheidsinterval"), never split.',
      'Put the finite verb second in main clauses and the verbs at the end of subordinate clauses.',
      'Use the decimal comma and a point for thousands ("33,6%", "1.250", "p < 0,001"), with no space before "%".',
      'Use the established terms: cross-sectional study → cross-sectioneel onderzoek, odds ratio → oddsratio (OR), confidence interval → betrouwbaarheidsinterval (95%-BI), informed consent → geïnformeerde toestemming, statistically significant → statistisch significant.',
      'Keep claim strength: "suggests" → "suggereert" / "wijst erop" (never "bewijst"); "may be associated with" → "mogelijk samenhangt met".',
      'Avoid false friends: "actual" → "werkelijk" (not "actueel"), "eventually" → "uiteindelijk" (not "eventueel").'
    ]
  },
  tr: {
    style: [
      'Write formal academic Turkish with the verb at the end; use passive forms for methods ("veriler analiz edilmiştir") and keep one tense and mood style in each section.',
      'Attach suffixes with correct vowel harmony, after an apostrophe on numbers and abbreviations ("2022\'de", "DASS-21\'in").',
      'No plural suffix after a number ("1.250 öğrenci", not "öğrenciler").',
      'Put the percent sign before the number ("%33,6"), use the decimal comma and a point for thousands ("1.250", "p < 0,001").',
      'Use the established terms: cross-sectional study → kesitsel çalışma, odds ratio → odds oranı (OR), confidence interval → güven aralığı (%95 GA), informed consent → bilgilendirilmiş onam, statistically significant → istatistiksel olarak anlamlı.',
      'Keep claim strength: "suggests" → "düşündürmektedir" / "işaret etmektedir" (never "kanıtlamaktadır"); "may be associated with" → "ile ilişkili olabilir".'
    ]
  }
};
