/**
 * The languages of the platform, in the order the menus list them: by their
 * own name, so that people find theirs whatever language is showing. The key
 * names the translation file (public/i18n/<key>.json) and is what the API
 * stores; `locale` is the standard tag for dates, numbers and the page's lang.
 *
 * Adding one: docs/languages.md.
 */
export const LANGUAGES = {
  cs: { name: 'Čeština', locale: 'cs-CZ' },
  da: { name: 'Dansk', locale: 'da-DK' },
  de: { name: 'Deutsch', locale: 'de-DE' },
  en: { name: 'English (UK)', locale: 'en-GB' },
  en_US: { name: 'English (US)', locale: 'en-US' },
  es: { name: 'Español', locale: 'es-ES' },
  fr: { name: 'Français', locale: 'fr-FR' },
  it: { name: 'Italiano', locale: 'it-IT' },
  hu: { name: 'Magyar', locale: 'hu-HU' },
  nl: { name: 'Nederlands', locale: 'nl-NL' },
  nb: { name: 'Norsk', locale: 'nb-NO' },
  pl: { name: 'Polski', locale: 'pl-PL' },
  pt_BR: { name: 'Português (Brasil)', locale: 'pt-BR' },
  fi: { name: 'Suomi', locale: 'fi-FI' },
  sv: { name: 'Svenska', locale: 'sv-SE' },
  tr: { name: 'Türkçe', locale: 'tr-TR' },
  ru: { name: 'Русский', locale: 'ru-RU' },
  ja: { name: '日本語', locale: 'ja-JP' },
  ko: { name: '한국어', locale: 'ko-KR' },
  zh_Hans: { name: '简体中文', locale: 'zh-Hans-CN' },
  zh_Hant: { name: '繁體中文', locale: 'zh-Hant-TW' },
  // Digits as in codes and versions (US-0012), whatever the country.
  ar: { name: 'العربية', locale: 'ar-u-nu-latn' },
} as const;

export type AppLanguage = keyof typeof LANGUAGES;
/** What an item can be written in or translated into. */
export const LANGUAGE_CODES = Object.keys(LANGUAGES) as AppLanguage[];
/**
 * What the screens, emails and exports can be read in: the languages whose
 * texts are translated, in the order of the menus. A language joins this list
 * with its translation file; the API's translations.spec.ts checks that
 * nothing is missing in it.
 */
export const INTERFACE_LANGUAGES: readonly AppLanguage[] = [
  'cs', 'da', 'de', 'en', 'en_US', 'es', 'fr', 'it', 'hu', 'nl', 'nb',
  'pl', 'pt_BR', 'fi', 'sv', 'tr', 'ru', 'ja', 'ko', 'zh_Hans', 'zh_Hant', 'ar',
];

/** Right-to-left languages turn the whole page around. */
export const directionOf = (language: string): 'ltr' | 'rtl' => (language === 'ar' ? 'rtl' : 'ltr');

/** The standard tag of a language, for Intl and the lang attribute. */
export const localeOf = (language: string): string => LANGUAGES[language as AppLanguage]?.locale ?? LANGUAGES.en.locale;

/**
 * The platform language that fits the browser's best, for a page shown before
 * we know the person. English when none does.
 */
export function browserLanguage(wanted: readonly string[] = navigator.languages ?? [], offered: readonly AppLanguage[] = INTERFACE_LANGUAGES): AppLanguage {
  for (const tag of wanted) {
    const match = platformLanguage(tag);
    if (match && offered.includes(match)) return match;
  }
  return 'en';
}

function platformLanguage(tag: string): AppLanguage | null {
  const [base, ...rest] = tag.toLowerCase().split('-');
  if (base === 'en') return rest.includes('us') ? 'en_US' : 'en';
  if (base === 'zh') return rest.some((r) => ['hant', 'tw', 'hk', 'mo'].includes(r)) && !rest.includes('hans') ? 'zh_Hant' : 'zh_Hans';
  if (base === 'pt') return 'pt_BR';
  if (base === 'no' || base === 'nn') return 'nb';
  return Object.hasOwn(LANGUAGES, base) ? (base as AppLanguage) : null;
}
