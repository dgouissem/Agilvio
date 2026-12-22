import type { FieldDefinition } from '../../core/items.models';

/**
 * Which fields AI help offers on the item page. The API decides the same way
 * (apps/api/src/ai/drafting/fields.ts): only text; people, links, choices,
 * dates and numbers stay the person's to fill in.
 */
export function draftableKeys(fields: readonly FieldDefinition[]): string[] {
  return fields
    .filter(
      (f) =>
        !f.noAiDraft &&
        (f.type === 'short_text' ||
        f.type === 'long_text' ||
        f.type === 'list' ||
        (f.type === 'repeatable' && f.columns.some((c) => !c.noAiDraft && (c.type === 'short_text' || c.type === 'long_text')))),
    )
    .map((f) => f.key);
}

/** Fields "Improve" works on: one text. */
export function improvableKeys(fields: readonly FieldDefinition[]): string[] {
  return fields.filter((f) => !f.noAiDraft && (f.type === 'short_text' || f.type === 'long_text')).map((f) => f.key);
}

/** How a suggested value can be edited before accepting it. */
export type EditKind = 'text' | 'lines' | 'none';

/** Where a translation (US-515) carries the item's title among the fields. */
export const TITLE_KEY = '@title';

export function editKind(field: FieldDefinition | undefined): EditKind {
  if (!field) return 'none';
  if (field.type === 'short_text' || field.type === 'long_text') return 'text';
  if (field.type === 'list') return 'lines';
  return 'none';
}

/** A value as text to edit: a list is one entry per line. */
export function toEditText(value: unknown, kind: EditKind): string {
  if (kind === 'lines') return Array.isArray(value) ? value.filter((v) => typeof v === 'string').join('\n') : '';
  return typeof value === 'string' ? value : '';
}

/** The edited text back as a value. */
export function fromEditText(text: string, kind: EditKind): unknown {
  if (kind === 'lines') return text.split('\n').map((l) => l.trim()).filter(Boolean);
  return text.trim();
}

/** Rows of a table value, for showing: [[column, value], ...] per row, in the form's column order. */
export function tableRows(value: unknown, field?: FieldDefinition): [string, string][][] {
  if (!Array.isArray(value)) return [];
  const order = field?.type === 'repeatable' ? field.columns.map((c) => c.key) : [];
  const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
  return value
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) =>
      Object.entries(r)
        .flatMap(([k, v]) => (typeof v === 'string' && v ? [[k, v] as [string, string]] : []))
        .sort((a, b) => rank(a[0]) - rank(b[0])),
    );
}

export function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return !value.trim();
  if (Array.isArray(value)) return value.length === 0;
  return false;
}
