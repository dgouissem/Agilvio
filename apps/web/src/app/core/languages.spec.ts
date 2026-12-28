import { browserLanguage, LANGUAGE_CODES, localeOf } from './languages';

describe('languages', () => {
  it('has the 21 languages, each with a locale the browser knows', () => {
    expect(LANGUAGE_CODES).toHaveLength(21);
    for (const code of LANGUAGE_CODES) expect(Intl.DateTimeFormat.supportedLocalesOf(localeOf(code)), code).toHaveLength(1);
  });

  it.each([
    [['en-US', 'en'], 'en_US'],
    [['en-AU'], 'en'],
    [['zh-TW'], 'zh_Hant'],
    [['zh-Hant-HK'], 'zh_Hant'],
    [['zh-CN'], 'zh_Hans'],
    [['zh'], 'zh_Hans'],
    [['pt-PT'], 'pt_BR'],
    [['no'], 'nb'],
    [['de-AT'], 'de'],
    [['ar', 'fr-CA'], 'fr'],
    [['ar'], 'en'],
    [[], 'en'],
  ])('picks a language for a browser that asks for %s', (wanted, expected) => {
    expect(browserLanguage(wanted, LANGUAGE_CODES)).toBe(expected);
  });

  it('skips a language whose texts are not translated yet', () => {
    expect(browserLanguage(['ko', 'fr'], ['en', 'fr'])).toBe('fr');
  });
});
