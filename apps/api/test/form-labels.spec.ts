/**
 * US-203: every field, column, choice and default list entry of every form
 * has a label in English and French, under the same language-neutral keys.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHOICE_LISTS, DEFAULT_TENANT_LISTS } from '../src/forms/choices.js';
import { allForms } from '../src/forms/registry.js';
import { labelKeys } from '../src/forms/validate.js';

const i18n = join(import.meta.dirname, '..', '..', 'web', 'public', 'i18n');
const languages = ['en', 'fr'].map((lang) => [lang, JSON.parse(readFileSync(join(i18n, `${lang}.json`), 'utf8'))] as const);

function lookup(tree: unknown, path: string[]): unknown {
  return path.reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), tree);
}

const ERROR_CODES = ['UNKNOWN_FIELD', 'WRONG_TYPE', 'TOO_LONG', 'TOO_MANY', 'NOT_A_CHOICE', 'NOT_A_MEMBER', 'NOT_A_DATE', 'OUT_OF_RANGE', 'NOT_A_WHOLE_NUMBER', 'NOT_LINKABLE', 'NOT_A_LINK', 'ROLE_CANNOT_OWN'];

describe.each(languages)('form labels in %s', (_lang, tree) => {
  it.each(allForms().map((f) => [`${f.key} v${f.version}`, f] as const))('%s: every field and column has a label', (_name, form) => {
    const { fields } = labelKeys(form);
    const missing = fields.filter((path) => {
      const parts = path.split('.');
      const node = parts.length === 1 ? ['forms', form.key, 'fields', parts[0], 'label'] : ['forms', form.key, 'fields', parts[0], 'columns', parts[1]];
      return typeof lookup(tree, node) !== 'string';
    });
    expect(missing).toEqual([]);
    expect(typeof lookup(tree, ['forms', form.key, 'title'])).toBe('string');
  });

  it('every platform choice has a label', () => {
    const missing = Object.entries(CHOICE_LISTS).flatMap(([list, keys]) =>
      keys.filter((k) => typeof lookup(tree, ['choices', list, k]) !== 'string').map((k) => `${list}.${k}`),
    );
    expect(missing).toEqual([]);
  });

  it('every default company list entry has a label', () => {
    const missing = Object.entries(DEFAULT_TENANT_LISTS).flatMap(([list, entries]) =>
      entries.filter((e) => typeof lookup(tree, ['lists', list, e.key]) !== 'string').map((e) => `${list}.${e.key}`),
    );
    expect(missing).toEqual([]);
  });

  it('every field error has a message', () => {
    expect(ERROR_CODES.filter((c) => typeof lookup(tree, ['formErrors', c]) !== 'string')).toEqual([]);
  });
});

describe.each(languages)('check messages in %s', (_lang, tree) => {
  it('"required" and every declared check have a message', () => {
    expect(typeof lookup(tree, ['checks', 'required'])).toBe('string');
    const missing = allForms().flatMap((form) =>
      (form.checks ?? []).filter((c) => typeof lookup(tree, ['checks', form.key, c.id]) !== 'string').map((c) => `${form.key}.${c.id}`),
    );
    expect(missing).toEqual([]);
  });
});

/** Field types a person types into, where an example shows what good looks like. */
const TYPED = new Set(['short_text', 'long_text', 'list', 'repeatable', 'number']);

describe.each(languages)('help in %s (US-418)', (_lang, tree) => {
  it.each(allForms().map((f) => [`${f.key} v${f.version}`, f] as const))('%s: every field has help', (_name, form) => {
    const missing = form.fields.filter((f) => !String(lookup(tree, ['forms', form.key, 'fields', f.key, 'help']) ?? '').trim());
    expect(missing.map((f) => f.key)).toEqual([]);
  });

  it.each(allForms().map((f) => [`${f.key} v${f.version}`, f] as const))('%s: every typed field has an example', (_name, form) => {
    const needs = form.fields.filter((f) => TYPED.has(f.type) || (f.type === 'derived_choice' && f.allowOther));
    const missing = needs.filter((f) => !String(lookup(tree, ['forms', form.key, 'fields', f.key, 'example']) ?? '').trim());
    expect(missing.map((f) => f.key)).toEqual([]);
  });

  it.each(allForms().map((f) => [f.key, f] as const))('%s has a stage guide', (_name, form) => {
    const parts = ['purpose', 'writer', 'approver', 'tips', 'next'];
    expect(parts.filter((p) => typeof lookup(tree, ['forms', form.key, 'guide', p]) !== 'string')).toEqual([]);
  });
});
