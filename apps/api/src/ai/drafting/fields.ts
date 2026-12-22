/**
 * Which fields the AI may draft (US-506) and how its answer becomes field
 * values. Only text goes through the AI: people, links, choices, dates and
 * numbers stay the person's to fill in, so the AI never picks an approver,
 * a parent or a priority.
 */
import type { ColumnField, FieldDefinition, FormDefinition } from '../../forms/types.js';
import type { FieldKnowledge } from '../knowledge.js';

export type DraftableField =
  | Extract<FieldDefinition, { type: 'short_text' | 'long_text' | 'list' }>
  | (Extract<FieldDefinition, { type: 'repeatable' }> & { textColumns: ColumnField[] });

const TEXT = new Set(['short_text', 'long_text']);
const DEFAULT_MAX: Record<string, number> = { short_text: 120, long_text: 20_000, list: 300 };
const MAX_ENTRIES = 30;

export function draftableFields(form: FormDefinition): DraftableField[] {
  return form.fields.flatMap((f): DraftableField[] => {
    if (f.noAiDraft) return [];
    if (f.type === 'short_text' || f.type === 'long_text' || f.type === 'list') return [f];
    if (f.type === 'repeatable') {
      const textColumns = f.columns.filter((c) => TEXT.has(c.type) && !c.noAiDraft);
      return textColumns.length ? [{ ...f, textColumns }] : [];
    }
    return [];
  });
}

/**
 * Fields whose text is translated (US-515): every text, list and text column,
 * planning values included (they are content in the item's language too).
 */
export function translatableFields(form: FormDefinition): DraftableField[] {
  return form.fields.flatMap((f): DraftableField[] => {
    if (f.type === 'short_text' || f.type === 'long_text' || f.type === 'list') return [f];
    if (f.type === 'repeatable') {
      const textColumns = f.columns.filter((c) => TEXT.has(c.type));
      return textColumns.length ? [{ ...f, textColumns }] : [];
    }
    return [];
  });
}

/**
 * A translated table keeps its other columns (row numbers, dates, choices)
 * from the original, row by row. Null when the rows don't line up.
 */
export function mergeRows(original: unknown, translated: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(original) || !Array.isArray(translated) || original.length !== translated.length) return null;
  return original.map((row, i) => ({ ...(row as Record<string, unknown>), ...(translated[i] as Record<string, unknown>) }));
}

/** Text fields that can be improved (US-507). */
export function improvableField(form: FormDefinition, key: string) {
  const f = form.fields.find((x) => x.key === key);
  return f && !f.noAiDraft && (f.type === 'short_text' || f.type === 'long_text') ? f : undefined;
}

/** The JSON shape the AI answers in, with one placeholder per field. */
export function shapeFor(fields: DraftableField[]): string {
  const example = Object.fromEntries(
    fields.map((f) => {
      if (f.type === 'list') return [f.key, ['…', '…']];
      if (f.type === 'repeatable') return [f.key, [Object.fromEntries(f.textColumns.map((c) => [c.key, '…']))]];
      return [f.key, '…'];
    }),
  );
  return JSON.stringify({ fields: example, openQuestions: ['…'], sources: ['…'] }, null, 2);
}

/** Field help for the prompt, in the item's language. */
export function fieldsText(fields: DraftableField[], knowledge: Record<string, FieldKnowledge>): string {
  return fields
    .map((f) => {
      const k = knowledge[f.key];
      const kind = f.type === 'list' ? 'list' : f.type === 'repeatable' ? 'table' : 'text';
      const lines = [`- ${f.key} (${kind}): ${k?.label ?? f.key}. ${k?.help ?? ''}`.trim()];
      if (f.type === 'repeatable') {
        lines.push(`  Columns: ${f.textColumns.map((c) => `${c.key} (${k?.columns?.[c.key] ?? c.key})`).join(', ')}`);
      }
      if (k?.example) lines.push(`  Example: ${k.example}`);
      return lines.join('\n');
    })
    .join('\n');
}

export interface DraftAnswer {
  values: Record<string, unknown>;
  openQuestions: string[];
  sources: string[];
}

const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Reads the AI's JSON answer. Keeps only the fields asked for, in their
 * form's shape; anything else is dropped. Returns null when there is no
 * JSON object to read.
 */
export function readDraftAnswer(text: string, fields: DraftableField[]): DraftAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const answer = raw as Record<string, unknown>;
  const given = (answer.fields && typeof answer.fields === 'object' ? answer.fields : {}) as Record<string, unknown>;
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    const v = given[f.key];
    if (f.type === 'short_text' || f.type === 'long_text') {
      const s = clip(v, f.maxLength ?? DEFAULT_MAX[f.type]);
      if (s) values[f.key] = s;
    } else if (f.type === 'list') {
      const entries = (Array.isArray(v) ? v : []).map((e) => clip(e, f.maxLength ?? DEFAULT_MAX.list)).filter(Boolean);
      if (entries.length) values[f.key] = entries.slice(0, f.maxItems ?? MAX_ENTRIES);
    } else {
      const rows = (Array.isArray(v) ? v : []).flatMap((row) => {
        if (!row || typeof row !== 'object') return [];
        const r = row as Record<string, unknown>;
        const out = Object.fromEntries(
          f.textColumns.flatMap((c) => {
            const s = clip(r[c.key], ('maxLength' in c && c.maxLength) || DEFAULT_MAX[c.type]);
            return s ? [[c.key, s]] : [];
          }),
        );
        return Object.keys(out).length ? [out] : [];
      });
      if (rows.length) values[f.key] = rows.slice(0, f.maxRows ?? MAX_ENTRIES);
    }
  }
  const strings = (v: unknown, max: number) =>
    (Array.isArray(v) ? v : []).map((e) => clip(e, max)).filter(Boolean).slice(0, MAX_ENTRIES);
  return { values, openQuestions: strings(answer.openQuestions, 300), sources: strings(answer.sources, 40) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A saved value as plain text for a prompt; ids of people and items are left out. */
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return UUID.test(value) ? '' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map((v) => {
        if (v && typeof v === 'object') {
          const cells = Object.entries(v as Record<string, unknown>)
            .map(([k, x]) => [k, valueText(x)])
            .filter(([, x]) => x);
          return cells.length ? `- ${cells.map(([k, x]) => `${k}: ${x}`).join('; ')}` : '';
        }
        const s = valueText(v);
        return s ? `- ${s}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

/** An item's filled fields as labelled text, for the material of a prompt. */
export function itemText(data: Record<string, unknown>, form: FormDefinition, knowledge: Record<string, FieldKnowledge>): string {
  return form.fields
    .flatMap((f) => {
      const text = valueText(data[f.key]);
      if (!text) return [];
      const label = knowledge[f.key]?.label ?? f.key;
      return [text.includes('\n') ? `${label}:\n${text}` : `${label}: ${text}`];
    })
    .join('\n');
}
