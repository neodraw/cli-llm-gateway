// Internationalization dictionary barrel for CLI Gateway Dashboard (10 languages).

import en from "./i18n/en.mjs";
import ru from "./i18n/ru.mjs";
import zh from "./i18n/zh.mjs";
import ja from "./i18n/ja.mjs";
import ko from "./i18n/ko.mjs";
import es from "./i18n/es.mjs";
import de from "./i18n/de.mjs";
import fr from "./i18n/fr.mjs";
import pt from "./i18n/pt.mjs";
import uk from "./i18n/uk.mjs";

export const LANG_OPTIONS = Object.freeze([
  { code: "en", label: "EN" },
  { code: "ru", label: "RU" },
  { code: "zh", label: "ZH" },
  { code: "ja", label: "JA" },
  { code: "ko", label: "KO" },
  { code: "es", label: "ES" },
  { code: "de", label: "DE" },
  { code: "fr", label: "FR" },
  { code: "pt", label: "PT" },
  { code: "uk", label: "UK" },
]);

export const DICT = Object.freeze({
  en,
  ru,
  zh,
  ja,
  ko,
  es,
  de,
  fr,
  pt,
  uk,
});

export function detectBrowserLang() {
  const nav = (typeof navigator !== "undefined" ? navigator.language : "en") || "en";
  const short = nav.slice(0, 2).toLowerCase();
  return LANG_OPTIONS.some((o) => o.code === short) ? short : "en";
}

export function t(lang, key) {
  const d = DICT[lang] || DICT.en;
  return d[key] !== undefined ? d[key] : DICT.en[key] ?? key;
}
