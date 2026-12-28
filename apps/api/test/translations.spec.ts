/**
 * Every language the platform offers is complete (docs/languages.md): the
 * screens, and the words of emails, exports, tickets and hand-off packages.
 * The English file is the reference; other tests check that it has every
 * text the screens and forms need.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DOCUMENT_WORDS } from '../src/i18n/documents/index.js';
import { LANGUAGE_CODES, LANGUAGES } from '../src/i18n/languages.js';

const web = join(import.meta.dirname, '../../web');
const i18n = join(web, 'public/i18n');
const source = readFileSync(join(web, 'src/app/core/languages.ts'), 'utf8');
const offered = [.../INTERFACE_LANGUAGES[^=]*= \[([^\]]*)\]/.exec(source)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!);
const files = readdirSync(i18n).map((f) => f.replace('.json', ''));

type Tree = { [key: string]: string | Tree };
function flatten(tree: object, prefix = ''): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) => (typeof value === 'object' ? flatten(value, `${prefix}${key}.`) : [[`${prefix}${key}`, String(value)] as [string, string]]));
}
const read = (lang: string) => new Map(flatten(JSON.parse(readFileSync(join(i18n, `${lang}.json`), 'utf8')) as Tree));
const placeholders = (text: string) => (text.match(/{{\s*\w+\s*}}|{code}/g) ?? []).sort();
const en = read('en');

describe('the languages of the platform', () => {
  it('are the same in the API and the web app, with the same formats', () => {
    const inWeb = [...source.matchAll(/^ {2}(\w+): { name: '[^']+', locale: '([^']+)' }/gm)].map((m) => [m[1], m[2]]);
    expect(inWeb.sort()).toEqual(LANGUAGE_CODES.map((l) => [l, LANGUAGES[l].locale]).sort());
  });

  it('are offered exactly when they are translated', () => {
    expect([...offered].sort()).toEqual([...files].sort());
    // English and French keep their document words next to the code.
    expect(Object.keys(DOCUMENT_WORDS).sort()).toEqual(offered.filter((l) => !['en', 'en_US', 'fr'].includes(l)).sort());
  });

  it('all have a sign-in page in the local realm', () => {
    const realm = JSON.parse(readFileSync(join(web, '../../infra/keycloak/realm-delivery-platform.json'), 'utf8')) as { supportedLocales: string[] };
    for (const l of LANGUAGE_CODES) expect(realm.supportedLocales, l).toContain(LANGUAGES[l].keycloak);
  });

  it('are explained in the guide', () => {
    expect(existsSync(join(web, '../../docs/languages.md'))).toBe(true);
  });
});

describe.each(files.filter((l) => l !== 'en'))('screens in %s', (lang) => {
  const texts = read(lang);

  it('have every text, and none too many', () => {
    expect([...texts.keys()].sort()).toEqual([...en.keys()].sort());
  });

  it('have no empty text, the same placeholders and no brand', () => {
    const wrong = [...texts].filter(([key, text]) => !text.trim() || /agilivio/i.test(text) || String(placeholders(text)) !== String(placeholders(en.get(key) ?? '')));
    expect(wrong).toEqual([]);
  });
});

describe.each(Object.entries(DOCUMENT_WORDS))('documents in %s', (_lang, words) => {
  it('have no empty text and keep the placeholders', () => {
    const texts = new Map(flatten(words));
    expect([...texts].filter(([, text]) => !text.trim())).toEqual([]);
    for (const [kind, { subject, body }] of Object.entries(words.email.kinds)) {
      const [inSubject, inBody] = kind === 'tool_approval_needed' ? ['{{tool}}', '{{tool}}'] : ['{{code}}', '{{title}}'];
      expect(placeholders(subject), kind).toContain(inSubject);
      expect(placeholders(body), kind).toContain(inBody);
    }
    expect(placeholders(words.ticket.moreRows)).toEqual(['{{count}}']);
  });
});
