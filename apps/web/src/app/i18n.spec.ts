import en from '../../public/i18n/en.json';
import fr from '../../public/i18n/fr.json';

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>((acc, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? { ...acc, [path]: value } : { ...acc, ...flatten(value, path) };
  }, {});
}

const languages: Record<string, Record<string, string>> = { en: flatten(en), fr: flatten(fr) };

describe('translations (US-113)', () => {
  it('English and French have exactly the same keys', () => {
    expect(Object.keys(languages['fr']).sort()).toEqual(Object.keys(languages['en']).sort());
  });

  it('has no empty text', () => {
    for (const [lang, entries] of Object.entries(languages)) {
      for (const [key, text] of Object.entries(entries)) {
        expect(text.trim(), `${lang}: ${key}`).not.toBe('');
      }
    }
  });

  it('keeps the same placeholders in both languages', () => {
    const placeholders = (text: string) => (text.match(/{{\s*\w+\s*}}/g) ?? []).sort();
    for (const key of Object.keys(languages['en'])) {
      expect(placeholders(languages['fr'][key]), key).toEqual(placeholders(languages['en'][key]));
    }
  });

  it('never shows the AGILIVIO brand in the pilot (US-114)', () => {
    for (const entries of Object.values(languages)) {
      for (const text of Object.values(entries)) expect(text).not.toMatch(/agilivio/i);
    }
  });
});

describe('role names', () => {
  it('every project role has a name and a help text in both languages', async () => {
    const { PROJECT_ROLES } = await import('./core/api.models');
    for (const entries of Object.values(languages)) {
      for (const role of PROJECT_ROLES) {
        expect(entries[`roles.${role}.name`], role).toBeTruthy();
        expect(entries[`roles.${role}.help`], role).toBeTruthy();
      }
    }
  });
});
