/**
 * Checks on Submit (US-209, US-210). Each form declares its checks as data:
 * a check fires when all its conditions hold, and points to one field.
 * Errors block the submit; warnings are shown and let the person carry on.
 * "Required" checks come from the fields themselves (required, minItems,
 * requiredWhen), so they are never declared twice.
 */
import type { FieldDefinition, FormDefinition } from './types.js';

export type Severity = 'error' | 'warning';

/** A condition on one row of a repeatable table. */
export type RowCondition =
  | { empty: string }
  | { equals: string; value: unknown }
  | { in: string; values: unknown[] }
  /** Some of these columns are filled and some are not (Given/When/Then). */
  | { partly: string[] }
  /** Filled, and not an https:// address. */
  | { notHttps: string }
  /** Empty, or a number above this (a task estimate over 40 hours). */
  | { emptyOrAbove: string; max: number }
  /** At least one of these columns is empty (a test case without steps or expected result). */
  | { anyEmpty: string[] }
  /** Both filled, and the first does not start with the second and "/" (a criterion of another story). */
  | { notUnder: [string, string] }
  /** Filled, and not one of the values of a derived source (a defect whose Bug is not closed on the board). */
  | { notInSource: string; source: string };

/**
 * Field references are form field keys; `$owner` is the item's owner.
 * A table column is referenced with its table: `{ field, column }` forms.
 */
export type Condition =
  | { empty: string }
  /** Has a value or entries (a source naming chosen Features with an open defect, US-1604). */
  | { notEmpty: string }
  | { shorterThan: string; min: number }
  /** Filled, with fewer words than this. */
  | { fewerWords: string; min: number }
  /** Free text without any digit, for "measurable outcome" warnings. */
  | { noNumber: string }
  /** A date set, and less than this many days from today. */
  | { dateWithinDays: string; days: number }
  /** A person who is no longer an active member of the project. */
  | { notActiveMember: string }
  /** A link to an item that is not Approved. */
  | { linkedNotApproved: string }
  | { sameValue: [string, string] }
  /** More entries or rows than this. */
  | { moreThan: string; max: number }
  | { valueIn: string; values: string[] }
  /** At least one row of the table meets every row condition. */
  | { anyRow: string; where: RowCondition[] }
  /**
   * A value in one table column that is missing from another table's column;
   * with where, only rows meeting every row condition count (a failed case with no defect, US-1504).
   */
  | { columnNotIn: { field: string; column: string }; source: { field: string; column: string }; where?: RowCondition[] }
  /** More than this share of the table's rows meet every row condition (over 10% of cases not run). */
  | { rowShareAbove: string; where: RowCondition[]; share: number }
  /** Not every entry of the checklist's company list is ticked. */
  | { checklistIncomplete: string }
  /**
   * An entry of the checklist's company list neither ticked nor explained by
   * a row of the table naming it with a reason (Definition of Done, US-1104).
   */
  | { checklistUnexplained: string; reasons: { field: string; column: string; reason: string } }
  /** Filled, and not matching the company's pattern for this field (branch names, US-1104). */
  | { breaksPattern: string }
  /**
   * Of the values a source holds (the Feature's stories), the share that has
   * a row of the table naming it in a column and meeting every row condition
   * is below this (negative cases for fewer than half the stories, US-1203).
   */
  | { shareBelow: number; source: string; table: { field: string; column: string }; where: RowCondition[] }
  /** No row of the table meets every row condition. */
  | { noRow: string; where: RowCondition[] }
  /** A chosen value is not among the choices its linked items offer now. */
  | { notInOptions: string }
  /** A value chosen in this field that no row of the table picks in its column (a story on no screen). */
  | { choicesNotInColumn: string; table: { field: string; column: string } }
  /** A value picked in a table column that this field does not hold (a screen's story not covered). */
  | { columnChoicesNotIn: { field: string; column: string }; source: string }
  /** No row of the table picks, in its column, any value the source holds (no merged pull request, US-1404). */
  | { noColumnChoiceIn: { field: string; column: string }; source: string }
  /** A row of the table picks, in its column, a value the source holds (a merged pull request whose CI did not pass, US-1405). */
  | { columnChoiceIn: { field: string; column: string }; source: string }
  /** A link of this table column that did not answer when last checked (US-903). */
  | { linkUnreachable: { field: string; column: string } };

export interface CheckDefinition {
  /** Message key: checks.<form>.<id>. */
  id: string;
  severity: Severity;
  /** The field the message points to. */
  field: string;
  when: Condition[];
}

export interface CheckContext {
  data: Record<string, unknown>;
  ownerId: string;
  /** Active members of the project. */
  activeMembers: ReadonlySet<string>;
  /** Status of every item a link field points to. */
  linkedStatus: ReadonlyMap<string, string>;
  /** Entry keys of the company lists in force. */
  tenantLists: Record<string, readonly string[]>;
  /** Choices offered by linked items, per derived_choice field. */
  options?: Record<string, readonly string[]>;
  /** Addresses that did not answer when last checked (US-903). */
  unreachable?: ReadonlySet<string>;
  /** Company patterns per field, such as the branch name pattern (US-1103). */
  patterns?: Record<string, RegExp>;
  today: Date;
}

export interface CheckFinding {
  severity: Severity;
  /** 'required', or the id of a declared check. */
  check: string;
  field: string;
}

export function runChecks(form: FormDefinition, ctx: CheckContext): CheckFinding[] {
  const findings: CheckFinding[] = [];
  for (const field of form.fields) {
    if (isRequiredNow(field, ctx) && !hasEnough(field, ctx.data[field.key])) {
      findings.push({ severity: 'error', check: 'required', field: field.key });
    }
  }
  for (const check of form.checks ?? []) {
    if (check.when.every((c) => holds(c, form, ctx))) findings.push({ severity: check.severity, check: check.id, field: check.field });
  }
  // Errors first, then in form order.
  const order = new Map(form.fields.map((f, i) => [f.key, i]));
  return findings.sort(
    (a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) || (order.get(a.field) ?? -1) - (order.get(b.field) ?? -1),
  );
}

/**
 * Required fields still empty: "filled in" on the navigator (US-409), kept
 * apart from approval, as an item can be complete but not yet approved.
 */
export function missingRequired(form: FormDefinition, data: Record<string, unknown>): string[] {
  const ctx = { data } as CheckContext;
  return form.fields.filter((f) => isRequiredNow(f, ctx) && !hasEnough(f, data[f.key])).map((f) => f.key);
}

function isRequiredNow(field: FieldDefinition, ctx: CheckContext) {
  if (field.required || field.minItems) return true;
  if (field.requiredWhen) return field.requiredWhen.in.includes(String(ctx.data[field.requiredWhen.field] ?? ''));
  return false;
}

function hasEnough(field: FieldDefinition, value: unknown) {
  if (Array.isArray(value)) return value.length >= (field.minItems ?? 1);
  return !isEmpty(value);
}

function value(ref: string, ctx: CheckContext): unknown {
  // "@<source>": every choice other items offer (all requirements of the specification).
  if (ref.startsWith('@')) return ctx.options?.[ref] ?? [];
  return ref === '$owner' ? ctx.ownerId : ctx.data[ref];
}

function isEmpty(v: unknown) {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

function rows(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null) : [];
}

function holds(c: Condition, form: FormDefinition, ctx: CheckContext): boolean {
  if ('empty' in c) return isEmpty(value(c.empty, ctx));
  if ('shorterThan' in c) {
    const v = value(c.shorterThan, ctx);
    return typeof v === 'string' && v.trim().length > 0 && v.trim().length < c.min;
  }
  if ('fewerWords' in c) {
    const v = value(c.fewerWords, ctx);
    return typeof v === 'string' && v.trim().length > 0 && v.trim().split(/\s+/).length < c.min;
  }
  if ('noNumber' in c) {
    const v = value(c.noNumber, ctx);
    return !(typeof v === 'string' && /\d/.test(v));
  }
  if ('dateWithinDays' in c) {
    const v = value(c.dateWithinDays, ctx);
    if (typeof v !== 'string') return false;
    const days = (Date.parse(`${v}T00:00:00Z`) - Date.UTC(ctx.today.getUTCFullYear(), ctx.today.getUTCMonth(), ctx.today.getUTCDate())) / 86_400_000;
    return days < c.days;
  }
  if ('notEmpty' in c) return !isEmpty(value(c.notEmpty, ctx));
  if ('notActiveMember' in c) {
    const v = value(c.notActiveMember, ctx);
    return typeof v === 'string' && !ctx.activeMembers.has(v);
  }
  if ('linkedNotApproved' in c) {
    const v = value(c.linkedNotApproved, ctx);
    const ids = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
    return ids.some((id) => ctx.linkedStatus.get(String(id)) !== 'approved');
  }
  if ('sameValue' in c) {
    const [a, b] = c.sameValue.map((r) => value(r, ctx));
    return !isEmpty(a) && a === b;
  }
  if ('moreThan' in c) {
    const v = value(c.moreThan, ctx);
    return Array.isArray(v) && v.length > c.max;
  }
  if ('valueIn' in c) return c.values.includes(String(value(c.valueIn, ctx) ?? ''));
  if ('noRow' in c) return !rows(value(c.noRow, ctx)).some((row) => c.where.every((w) => rowHolds(w, row, ctx)));
  if ('notInOptions' in c) {
    const v = value(c.notInOptions, ctx);
    const chosen = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : [];
    const offered = new Set(ctx.options?.[c.notInOptions] ?? []);
    return chosen.some((x) => !offered.has(x));
  }
  if ('anyRow' in c) return rows(value(c.anyRow, ctx)).some((row) => c.where.every((w) => rowHolds(w, row, ctx)));
  if ('choicesNotInColumn' in c) {
    const picked = new Set(rows(value(c.table.field, ctx)).flatMap((r) => stringList(r[c.table.column])));
    return stringList(value(c.choicesNotInColumn, ctx)).some((v) => !picked.has(v));
  }
  if ('columnChoicesNotIn' in c) {
    const held = new Set(stringList(value(c.source, ctx)));
    return rows(value(c.columnChoicesNotIn.field, ctx)).some((r) => stringList(r[c.columnChoicesNotIn.column]).some((v) => !held.has(v)));
  }
  if ('noColumnChoiceIn' in c) {
    const held = new Set(stringList(value(c.source, ctx)));
    return !rows(value(c.noColumnChoiceIn.field, ctx)).some((r) => stringList(r[c.noColumnChoiceIn.column]).some((v) => held.has(v)));
  }
  if ('columnChoiceIn' in c) {
    const held = new Set(stringList(value(c.source, ctx)));
    return rows(value(c.columnChoiceIn.field, ctx)).some((r) => stringList(r[c.columnChoiceIn.column]).some((v) => held.has(v)));
  }
  if ('linkUnreachable' in c) {
    const unreachable = ctx.unreachable ?? new Set<string>();
    return rows(value(c.linkUnreachable.field, ctx)).some((r) => unreachable.has(String(r[c.linkUnreachable.column] ?? '').trim()));
  }
  if ('columnNotIn' in c) {
    const known = new Set(rows(value(c.source.field, ctx)).map((r) => normal(r[c.source.column])));
    return rows(value(c.columnNotIn.field, ctx)).some(
      (r) => (c.where ?? []).every((w) => rowHolds(w, r, ctx)) && !isEmpty(r[c.columnNotIn.column]) && !known.has(normal(r[c.columnNotIn.column])),
    );
  }
  if ('rowShareAbove' in c) {
    const all = rows(value(c.rowShareAbove, ctx));
    return all.length > 0 && all.filter((r) => c.where.every((w) => rowHolds(w, r, ctx))).length / all.length > c.share;
  }
  if ('checklistIncomplete' in c) {
    const v = value(c.checklistIncomplete, ctx);
    const ticked = new Set(Array.isArray(v) ? v.map(String) : []);
    const list = checklistList(c.checklistIncomplete, form, ctx);
    return list.some((k) => !ticked.has(k));
  }
  if ('checklistUnexplained' in c) {
    const ticked = new Set(stringList(value(c.checklistUnexplained, ctx)));
    const { field, column, reason } = c.reasons;
    const explained = new Set(
      rows(value(field, ctx))
        .filter((r) => typeof r[reason] === 'string' && (r[reason] as string).trim() !== '')
        .map((r) => String(r[column] ?? '')),
    );
    return checklistList(c.checklistUnexplained, form, ctx).some((k) => !ticked.has(k) && !explained.has(k));
  }
  if ('shareBelow' in c) {
    const all = stringList(value(c.source, ctx));
    if (!all.length) return false;
    const hit = new Set(rows(value(c.table.field, ctx)).filter((r) => c.where.every((w) => rowHolds(w, r, ctx))).flatMap((r) => stringList(r[c.table.column])));
    return all.filter((v) => hit.has(v)).length / all.length < c.shareBelow;
  }
  if ('breaksPattern' in c) {
    const v = value(c.breaksPattern, ctx);
    const pattern = ctx.patterns?.[c.breaksPattern];
    return !!pattern && typeof v === 'string' && v.trim() !== '' && !pattern.test(v.trim());
  }
  return false;
}

function rowHolds(w: RowCondition, row: Record<string, unknown>, ctx: CheckContext) {
  if ('notInSource' in w) {
    const v = row[w.notInSource];
    return !isEmpty(v) && !stringList(value(w.source, ctx)).includes(String(v));
  }
  if ('empty' in w) return isEmpty(row[w.empty]);
  if ('notHttps' in w) {
    const v = row[w.notHttps];
    return typeof v === 'string' && v.trim() !== '' && !/^https:\/\/[^\s/]+/i.test(v.trim());
  }
  if ('equals' in w) return row[w.equals] === w.value;
  if ('in' in w) return w.values.includes(row[w.in]);
  if ('anyEmpty' in w) return w.anyEmpty.some((col) => isEmpty(typeof row[col] === 'string' ? (row[col] as string).trim() : row[col]));
  if ('notUnder' in w) {
    const [a, b] = w.notUnder.map((col) => row[col]);
    return typeof a === 'string' && typeof b === 'string' && a !== '' && b !== '' && !a.startsWith(`${b}/`);
  }
  if ('emptyOrAbove' in w) {
    const v = row[w.emptyOrAbove];
    return isEmpty(v) || (typeof v === 'number' && v > w.max);
  }
  const filled = w.partly.filter((col) => !isEmpty(row[col])).length;
  return filled > 0 && filled < w.partly.length;
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [];
}

function normal(v: unknown) {
  return String(v ?? '').trim().toLowerCase();
}

/** Entry keys of the company list a checklist field ticks from. */
function checklistList(key: string, form: FormDefinition, ctx: CheckContext) {
  const field = form.fields.find((f) => f.key === key);
  return field?.type === 'checklist' ? (ctx.tenantLists[field.items.tenantList] ?? []) : [];
}
