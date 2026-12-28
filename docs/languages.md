# Languages

The platform knows 22 languages: English (UK), English (US), Arabic, Chinese
(Simplified), Chinese (Traditional), Czech, Danish, Dutch, Finnish, French,
German, Hungarian, Italian, Japanese, Korean, Norwegian, Polish, Portuguese
(Brazil), Russian, Spanish, Swedish and Turkish.

There are two levels:

1. **Known**: an item can be written in the language, and the AI can translate
   an item into it. All 22 are known.
2. **Offered**: the screens, emails, exports and hand-off packages can be read
   in it. A language is offered once its translation file is complete:
   `INTERFACE_LANGUAGES` in `apps/web/src/app/core/languages.ts`. All 22 are
   offered.

What people type is never translated by itself. It stays in the language they
wrote it in, and only the AI translation (a suggestion a person accepts)
makes another version.

## Where things are

| What | Where |
| --- | --- |
| List of languages, API | `apps/api/src/i18n/languages.ts` and the `Language` enum in `schema.prisma` |
| List of languages, web | `apps/web/src/app/core/languages.ts` (own names, formats) |
| Screen texts | `apps/web/public/i18n/<language>.json`; `en.json` is the reference |
| Emails, exports, tickets, hand-off packages | `apps/api/src/i18n/documents/<language>.ts`; English and French are next to the code that writes them |
| Form words in exports | `apps/api/src/exports/templates/labels-v*.ts`, copied by `npm run export:template -w apps/api` |
| Sign-in page | Keycloak's own translations, `supportedLocales` in the realm |

A text missing in a language falls back to English.

## Formats

Dates, times, numbers and amounts are written by the browser and Node for the
language's standard tag (`locale` in both lists), so there are no format files
to keep. Native date fields follow the language of the browser, not the one
chosen here.

Arabic is read from right to left: `directionOf()` turns the page around. Styles
therefore say `margin-inline-start` and `text-align: start`, never left or right.

## Changing a text

Change `en.json` and every other file in `public/i18n` in the same pull
request. `apps/api/test/translations.spec.ts` fails when a file misses a text,
has one too many, or loses a placeholder such as `{{name}}`. When a form word
changes, run `npm run export:template -w apps/api` too.

## Adding a language

1. Add it to both lists, to the `Language` enum with a migration
   (`ALTER TYPE "Language" ADD VALUE`), and to `supportedLocales` in the realm.
2. Add its name under `languages` in every file of `public/i18n`.
3. To offer it: add `public/i18n/<language>.json` and
   `src/i18n/documents/<language>.ts`, name the second in `documents/index.ts`,
   and add the language to `INTERFACE_LANGUAGES`.
4. Run `npm run export:template -w apps/api` and the tests.

The translations other than English and French were written by AI. Have a
native speaker read a language before customers rely on it.
