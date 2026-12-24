/**
 * Checks saved form data against its definition (US-202). This is the type
 * check that runs on every save: right shape, allowed choice, real project
 * member, existing item. Whether required fields are filled is checked only
 * on Submit (F2.3), so a draft can be saved half-empty (US-207).
 */
import { CHOICE_LISTS } from './choices.js';
import type { ChoiceSource, ColumnField, FieldDefinition, FormDefinition, TenantListKey } from './types.js';

export interface ValidationContext {
  /** User IDs of the project's members. */
  members: ReadonlySet<string>;
  /** Entry keys of the company lists in force for this version. */
  tenantLists: Record<TenantListKey, readonly string[]>;
  /** IDs of the files uploaded to this item (US-208). */
  files: ReadonlySet<string>;
  /** IDs of the items of each stage in the project that may be linked. */
  linkable: Record<string, ReadonlySet<string>>;
}

export type FieldErrorCode =
  | 'UNKNOWN_FIELD'
  | 'WRONG_TYPE'
  | 'TOO_LONG'
  | 'TOO_MANY'
  | 'NOT_A_CHOICE'
  | 'NOT_A_MEMBER'
  | 'NOT_A_DATE'
  | 'OUT_OF_RANGE'
  | 'NOT_A_WHOLE_NUMBER'
  | 'NOT_LINKABLE'
  | 'NOT_A_LINK';

export interface FieldError {
  /** Path to the value, such as success_measures.0.target. */
  field: string;
  code: FieldErrorCode;
}

export interface ValidationResult {
  /** The data as stored: strings trimmed, empty values and empty rows left out. */
  data: Record<string, unknown>;
  errors: FieldError[];
}

const DEFAULT_SHORT = 120;
const DEFAULT_LONG = 20_000;
const DEFAULT_LIST_ITEM = 300;
const DEFAULT_MAX_ROWS = 100;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Returned for a value that is left out of the stored data. */
const EMPTY = Symbol('empty');
type Out = unknown | typeof EMPTY;

export function validateFormData(form: FormDefinition, raw: unknown, ctx: ValidationContext): ValidationResult {
  const errors: FieldError[] = [];
  const data: Record<string, unknown> = {};
  if (!isPlainObject(raw)) return { data, errors: [{ field: '', code: 'WRONG_TYPE' }] };

  const known = new Map(form.fields.map((f) => [f.key, f]));
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) errors.push({ field: key, code: 'UNKNOWN_FIELD' });
  }
  for (const field of form.fields) {
    const value = checkField(field, raw[field.key], field.key, ctx, errors);
    if (value !== EMPTY) data[field.key] = value;
  }
  return { data, errors };
}

function checkField(field: FieldDefinition, value: unknown, path: string, ctx: ValidationContext, errors: FieldError[]): Out {
  if (value === undefined || value === null) return EMPTY;
  const fail = (code: FieldErrorCode, at = path): Out => {
    errors.push({ field: at, code });
    return EMPTY;
  };

  switch (field.type) {
    case 'multi_choice': {
      if (!isStringArray(value)) return fail('WRONG_TYPE');
      const unique = [...new Set(value.map((v) => v.trim()).filter(Boolean))];
      if ('options' in field.choices || 'derived' in field.choices) {
        // Offered by linked items, which change: checked on Submit, like derived_choice.
        if (unique.length > DEFAULT_MAX_ROWS) return fail('TOO_MANY');
        if (unique.some((v) => v.length > DEFAULT_LIST_ITEM)) return fail('TOO_LONG');
        return unique.length ? unique : EMPTY;
      }
      const allowed = choicesOf(field.choices, ctx);
      if (unique.some((v) => !allowed.includes(v))) return fail('NOT_A_CHOICE');
      return unique.length ? unique : EMPTY;
    }
    case 'tags': {
      if (!isStringArray(value)) return fail('WRONG_TYPE');
      const tags = [...new Set(value.map((t) => t.trim()).filter(Boolean))];
      if (tags.length > MAX_TAGS) return fail('TOO_MANY');
      if (tags.some((t) => t.length > MAX_TAG_LENGTH)) return fail('TOO_LONG');
      return tags.length ? tags : EMPTY;
    }
    case 'people': {
      if (!isStringArray(value)) return fail('WRONG_TYPE');
      const ids = [...new Set(value)];
      if (ids.some((id) => !ctx.members.has(id))) return fail('NOT_A_MEMBER');
      return ids.length ? ids : EMPTY;
    }
    case 'link': {
      const ids = field.many ? value : [value];
      if (!isStringArray(ids)) return fail('WRONG_TYPE');
      const linkable = ctx.linkable[field.target] ?? new Set<string>();
      const unique = [...new Set(ids)];
      if (unique.some((id) => !UUID.test(id) || !linkable.has(id))) return fail('NOT_LINKABLE');
      if (!unique.length) return EMPTY;
      return field.many ? unique : unique[0];
    }
    case 'list': {
      if (!isStringArray(value)) return fail('WRONG_TYPE');
      const entries = value.map((v) => v.trim()).filter(Boolean);
      if (entries.length > (field.maxItems ?? DEFAULT_MAX_ROWS)) return fail('TOO_MANY');
      const max = field.maxLength ?? DEFAULT_LIST_ITEM;
      entries.forEach((e, i) => e.length > max && errors.push({ field: `${path}.${i}`, code: 'TOO_LONG' }));
      return entries.length ? entries : EMPTY;
    }
    case 'repeatable': {
      if (!Array.isArray(value)) return fail('WRONG_TYPE');
      if (value.length > (field.maxRows ?? DEFAULT_MAX_ROWS)) return fail('TOO_MANY');
      const columns = new Map(field.columns.map((c) => [c.key, c]));
      const rows: Record<string, unknown>[] = [];
      value.forEach((row, i) => {
        if (!isPlainObject(row)) {
          errors.push({ field: `${path}.${i}`, code: 'WRONG_TYPE' });
          return;
        }
        for (const key of Object.keys(row)) {
          if (!columns.has(key)) errors.push({ field: `${path}.${i}.${key}`, code: 'UNKNOWN_FIELD' });
        }
        const out: Record<string, unknown> = {};
        for (const column of field.columns) {
          const cell = checkField(column, row[column.key], `${path}.${i}.${column.key}`, ctx, errors);
          if (cell !== EMPTY) out[column.key] = cell;
        }
        // A row left completely empty is dropped. Paths of later rows still
        // point at what the person sent.
        // A row with nothing but its platform number is empty too.
        if (Object.keys(out).some((k) => columns.get(k)?.type !== 'auto_id')) rows.push(out);
      });
      for (const column of field.columns) if (column.type === 'auto_id') numberRows(rows, column.key, column.prefix);
      return rows.length ? rows : EMPTY;
    }
    case 'attachments': {
      // Each entry is an uploaded file of this item or a link to an outside document.
      if (!Array.isArray(value)) return fail('WRONG_TYPE');
      if (value.length > DEFAULT_MAX_ROWS) return fail('TOO_MANY');
      const out: ({ label?: string; url: string } | { label?: string; fileId: string })[] = [];
      value.forEach((entry, i) => {
        const at = `${path}.${i}`;
        if (!isPlainObject(entry)) return void errors.push({ field: at, code: 'WRONG_TYPE' });
        const label = typeof entry['label'] === 'string' ? entry['label'].trim() : '';
        if (label.length > DEFAULT_SHORT) return void errors.push({ field: `${at}.label`, code: 'TOO_LONG' });
        if (typeof entry['fileId'] === 'string') {
          if (!ctx.files.has(entry['fileId'])) return void errors.push({ field: `${at}.fileId`, code: 'NOT_LINKABLE' });
          out.push(label ? { label, fileId: entry['fileId'] } : { fileId: entry['fileId'] });
          return;
        }
        if (typeof entry['url'] !== 'string') return void errors.push({ field: at, code: 'WRONG_TYPE' });
        const url = entry['url'].trim();
        if (!url && !label) return;
        if (!isWebLink(url)) return void errors.push({ field: `${at}.url`, code: 'NOT_A_LINK' });
        out.push(label ? { label, url } : { url });
      });
      return out.length ? out : EMPTY;
    }
    case 'derived_choice': {
      const values = field.many ? value : [value];
      if (!isStringArray(values)) return fail('WRONG_TYPE');
      const entries = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
      if (entries.length > DEFAULT_MAX_ROWS) return fail('TOO_MANY');
      if (entries.some((e) => e.length > DEFAULT_LIST_ITEM)) return fail('TOO_LONG');
      if (!entries.length) return EMPTY;
      return field.many ? entries : entries[0];
    }
    case 'statement':
      // Built from other fields when shown; never stored.
      return EMPTY;
    case 'checklist': {
      if (!isStringArray(value)) return fail('WRONG_TYPE');
      const allowed = ctx.tenantLists[field.items.tenantList] ?? [];
      const ticked = [...new Set(value)];
      if (ticked.some((k) => !allowed.includes(k))) return fail('NOT_A_CHOICE');
      return ticked.length ? ticked : EMPTY;
    }
    default:
      return checkSimple(field, value, path, ctx, errors);
  }
}

function checkSimple(field: ColumnField, value: unknown, path: string, ctx: ValidationContext, errors: FieldError[]): Out {
  const fail = (code: FieldErrorCode): Out => {
    errors.push({ field: path, code });
    return EMPTY;
  };
  switch (field.type) {
    case 'short_text':
    case 'long_text': {
      if (typeof value !== 'string') return fail('WRONG_TYPE');
      const text = field.type === 'short_text' ? value.trim() : value.replace(/\s+$/, '');
      const max = field.maxLength ?? (field.type === 'short_text' ? DEFAULT_SHORT : DEFAULT_LONG);
      if (text.length > max) return fail('TOO_LONG');
      return text.trim() ? text : EMPTY;
    }
    case 'choice': {
      if (value === '') return EMPTY;
      if (typeof value !== 'string') return fail('WRONG_TYPE');
      if ('options' in field.choices || 'derived' in field.choices) return value.length > DEFAULT_LIST_ITEM ? fail('TOO_LONG') : value;
      return choicesOf(field.choices, ctx).includes(value) ? value : fail('NOT_A_CHOICE');
    }
    case 'multi_choice':
      // Handled by checkField, which every cell goes through.
      return EMPTY;
    case 'number': {
      if (value === '') return EMPTY;
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('WRONG_TYPE');
      if (field.integer && !Number.isInteger(value)) return fail('NOT_A_WHOLE_NUMBER');
      if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
        return fail('OUT_OF_RANGE');
      }
      return value;
    }
    case 'date': {
      if (value === '') return EMPTY;
      if (typeof value !== 'string' || !isIsoDate(value)) return fail('NOT_A_DATE');
      return value;
    }
    case 'person': {
      if (value === '') return EMPTY;
      if (typeof value !== 'string') return fail('WRONG_TYPE');
      return ctx.members.has(value) ? value : fail('NOT_A_MEMBER');
    }
    case 'boolean':
      return typeof value === 'boolean' ? value : fail('WRONG_TYPE');
    case 'auto_id': {
      // Numbers are given by numberRows; a value that isn't one is replaced.
      if (typeof value !== 'string') return EMPTY;
      return new RegExp(`^${field.prefix}-\\d{2,3}$`).test(value) ? value : EMPTY;
    }
  }
}

/**
 * Gives each row without a number the next one (FR-01, FR-02...). Numbers
 * already given never change, so stories and tests can point to them; a
 * duplicate gets a new number.
 */
export function numberRows(rows: Record<string, unknown>[], column: string, prefix: string) {
  const numberOf = (v: unknown) => (typeof v === 'string' ? Number(v.slice(prefix.length + 1)) : NaN);
  let last = Math.max(0, ...rows.map((r) => numberOf(r[column])).filter(Number.isFinite));
  const seen = new Set<string>();
  for (const row of rows) {
    const current = row[column];
    if (typeof current === 'string' && !seen.has(current)) {
      seen.add(current);
      continue;
    }
    last += 1;
    row[column] = `${prefix}-${String(last).padStart(2, '0')}`;
    seen.add(row[column] as string);
  }
}

function choicesOf(source: ChoiceSource, ctx: ValidationContext): readonly string[] {
  if ('options' in source || 'derived' in source) return [];
  return 'list' in source ? CHOICE_LISTS[source.list] : (ctx.tenantLists[source.tenantList] ?? []);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return date.getUTCFullYear() === +m[1] && date.getUTCMonth() === +m[2] - 1 && date.getUTCDate() === +m[3];
}

function isWebLink(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Every field and column key with the choice lists it uses, for label tests. */
export function labelKeys(form: FormDefinition) {
  const fields: string[] = [];
  const lists = new Set<string>();
  const visit = (f: FieldDefinition, prefix: string) => {
    fields.push(prefix + f.key);
    if ('choices' in f && 'list' in f.choices) lists.add(f.choices.list);
    if (f.type === 'repeatable') f.columns.forEach((c) => visit(c, `${prefix}${f.key}.`));
  };
  form.fields.forEach((f) => visit(f, ''));
  return { fields, lists: [...lists] };
}
