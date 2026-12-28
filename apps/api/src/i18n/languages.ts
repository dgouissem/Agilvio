import { z } from 'zod';

/**
 * Every language a person can use the platform in, write items in and export
 * documents in. The key is what the database, the web app's translation
 * files and file names use; `locale` is the standard tag that date and number
 * formats need. `name` tells the AI which language to write in.
 *
 * Adding one: docs/languages.md.
 */
export const LANGUAGES = {
  en: { locale: 'en-GB', name: 'English', keycloak: 'en' },
  en_US: { locale: 'en-US', name: 'American English', keycloak: 'en' },
  zh_Hans: { locale: 'zh-Hans-CN', name: 'Chinese (Simplified)', keycloak: 'zh-Hans' },
  zh_Hant: { locale: 'zh-Hant-TW', name: 'Chinese (Traditional, as written in Taiwan)', keycloak: 'zh-Hant' },
  cs: { locale: 'cs-CZ', name: 'Czech', keycloak: 'cs' },
  da: { locale: 'da-DK', name: 'Danish', keycloak: 'da' },
  nl: { locale: 'nl-NL', name: 'Dutch', keycloak: 'nl' },
  fi: { locale: 'fi-FI', name: 'Finnish', keycloak: 'fi' },
  fr: { locale: 'fr-FR', name: 'French', keycloak: 'fr' },
  de: { locale: 'de-DE', name: 'German', keycloak: 'de' },
  hu: { locale: 'hu-HU', name: 'Hungarian', keycloak: 'hu' },
  it: { locale: 'it-IT', name: 'Italian', keycloak: 'it' },
  ja: { locale: 'ja-JP', name: 'Japanese', keycloak: 'ja' },
  ko: { locale: 'ko-KR', name: 'Korean', keycloak: 'ko' },
  nb: { locale: 'nb-NO', name: 'Norwegian (Bokmål)', keycloak: 'no' },
  pl: { locale: 'pl-PL', name: 'Polish', keycloak: 'pl' },
  pt_BR: { locale: 'pt-BR', name: 'Portuguese (Brazil)', keycloak: 'pt-BR' },
  ru: { locale: 'ru-RU', name: 'Russian', keycloak: 'ru' },
  es: { locale: 'es-ES', name: 'Spanish', keycloak: 'es' },
  sv: { locale: 'sv-SE', name: 'Swedish', keycloak: 'sv' },
  tr: { locale: 'tr-TR', name: 'Turkish', keycloak: 'tr' },
  ar: { locale: 'ar-u-nu-latn', name: 'Arabic (Modern Standard)', keycloak: 'ar' },
} as const;

export type Language = keyof typeof LANGUAGES;
export const LANGUAGE_CODES = Object.keys(LANGUAGES) as [Language, ...Language[]];
export const languageInput = z.enum(LANGUAGE_CODES);

export const isLanguage = (value: string): value is Language => Object.hasOwn(LANGUAGES, value);
/** A stored language; English for one the platform no longer knows. */
export const languageOf = (value: string): Language => (isLanguage(value) ? value : 'en');

/** Texts per language. English is always there, for a language that has none. */
export type ByLanguage<T> = { en: T } & Partial<Record<Language, T>>;
export const inLanguage = <T>(texts: ByLanguage<T>, language: Language): T => texts[language] ?? texts.en;
