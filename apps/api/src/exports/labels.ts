import type { ByLanguage } from '../i18n/languages.js';

/**
 * The words an export template prints for forms, choices and statuses
 * (US-417). They come from the web app's translation files, but a template
 * keeps its own copy: a later wording change in the app must not change an
 * export made with an older template. scripts/export-template.ts copies the
 * current words into a new template version when they differ.
 */
export interface FormLabels {
  title: string;
  fields: Record<string, { label: string; columns?: Record<string, string> }>;
}

export interface Labels {
  forms: Record<string, FormLabels>;
  choices: Record<string, Record<string, string>>;
  /** Default entries of the company lists (strategic goals, Definition of Ready). */
  lists: Record<string, Record<string, string>>;
  statuses: Record<string, string>;
  languages: Record<string, string>;
  /** "As a {{persona}}, I want {{need}} so that {{benefit}}." */
  statement: string;
}

/** Templates 1 to 10 have English and French only. */
export type LabelSet = ByLanguage<Labels> & { fr: Labels };

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** List words that are screen text, not entries. */
const LIST_SCREEN_WORDS = new Set(['name', 'help', 'empty']);

/** Picks the export words out of one translation file of the web app. */
export function extractLabels(i18n: Json): Labels {
  const forms: Record<string, FormLabels> = {};
  for (const [stage, raw] of Object.entries(obj(i18n.forms))) {
    const fields: FormLabels['fields'] = {};
    for (const [key, f] of Object.entries(obj(obj(raw).fields))) {
      const columns = obj(obj(f).columns);
      fields[key] = Object.keys(columns).length
        ? { label: str(obj(f).label), columns: Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, str(v)])) }
        : { label: str(obj(f).label) };
    }
    forms[stage] = { title: str(obj(raw).title), fields };
  }
  const strings = (v: unknown) =>
    Object.fromEntries(Object.entries(obj(v)).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
  const choices = Object.fromEntries(Object.entries(obj(i18n.choices)).map(([k, v]) => [k, strings(v)]));
  const lists: Labels['lists'] = {};
  for (const key of ['strategic_goals', 'definition_of_ready', 'definition_of_done', 'environments', 'go_live_checklist']) {
    lists[key] = Object.fromEntries(Object.entries(strings(obj(i18n.lists)[key])).filter(([k]) => !LIST_SCREEN_WORDS.has(k)));
  }
  const items = obj(i18n.items);
  return {
    forms,
    choices,
    lists,
    statuses: strings(items.statuses),
    languages: strings(i18n.languages),
    statement: str(items.statement),
  };
}
