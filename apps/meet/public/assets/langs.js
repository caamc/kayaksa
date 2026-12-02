// The languages of Meet by Kayak, in one place. The meeting room, the workspace and the server all read
// this list, so the language pickers, the names shown in transcripts and what the server will translate
// can't drift apart. (tests/unit/meet.test.mjs checks every language offered here can be translated.)

/** Every language Meet can name: what Notes.AI may detect in speech, and what people can read in. */
export const LANGUAGES = {
  // English and the languages of India first
  en: "English", hi: "Hindi", bn: "Bengali", mr: "Marathi", te: "Telugu", ta: "Tamil", gu: "Gujarati", ur: "Urdu", kn: "Kannada", ml: "Malayalam",
  pa: "Punjabi", or: "Odia", as: "Assamese", ne: "Nepali", sd: "Sindhi", si: "Sinhala", sa: "Sanskrit",
  // then the rest of the world, A to Z
  af: "Afrikaans", sq: "Albanian", am: "Amharic", ar: "Arabic", hy: "Armenian", ast: "Asturian", az: "Azerbaijani", ba: "Bashkir", eu: "Basque",
  be: "Belarusian", bs: "Bosnian", br: "Breton", bg: "Bulgarian", my: "Burmese", ca: "Catalan", ceb: "Cebuano", zh: "Chinese", hr: "Croatian",
  cs: "Czech", da: "Danish", nl: "Dutch", et: "Estonian", fo: "Faroese", tl: "Filipino", fi: "Finnish", fr: "French", ff: "Fulah", gl: "Galician",
  lg: "Ganda", ka: "Georgian", de: "German", el: "Greek", ht: "Haitian Creole", ha: "Hausa", haw: "Hawaiian", he: "Hebrew", hu: "Hungarian",
  is: "Icelandic", ig: "Igbo", ilo: "Iloko", id: "Indonesian", ga: "Irish", it: "Italian", ja: "Japanese", jv: "Javanese", kk: "Kazakh", km: "Khmer",
  ko: "Korean", lo: "Lao", la: "Latin", lv: "Latvian", ln: "Lingala", lt: "Lithuanian", lb: "Luxembourgish", mk: "Macedonian", mg: "Malagasy",
  ms: "Malay", mt: "Maltese", mi: "Maori", mn: "Mongolian", ns: "Northern Sotho", no: "Norwegian", oc: "Occitan", ps: "Pashto", fa: "Persian",
  pl: "Polish", pt: "Portuguese", ro: "Romanian", ru: "Russian", gd: "Scottish Gaelic", sr: "Serbian", sn: "Shona", sk: "Slovak", sl: "Slovenian",
  so: "Somali", es: "Spanish", su: "Sundanese", sw: "Swahili", ss: "Swati", sv: "Swedish", tg: "Tajik", tt: "Tatar", th: "Thai", bo: "Tibetan",
  tn: "Tswana", tr: "Turkish", tk: "Turkmen", uk: "Ukrainian", uz: "Uzbek", vi: "Vietnamese", cy: "Welsh", fy: "Western Frisian", wo: "Wolof",
  xh: "Xhosa", yi: "Yiddish", yo: "Yoruba", zu: "Zulu",
};

// Named for speech Notes.AI may detect, but not offered as a language to read in: no translation engine
// Kayak runs writes them well enough to put in front of a client.
const DETECT_ONLY = new Set(["sa", "eu", "fo", "haw", "la", "mt", "mi", "sn", "tg", "tt", "bo", "tk"]);

/** Languages a person can choose to read captions, chat and messages in, in menu order. */
export const READ_IN = Object.keys(LANGUAGES).filter((k) => !DETECT_ONLY.has(k));

export const langName = (code) => LANGUAGES[code] || (code ? String(code).toUpperCase() : "");
