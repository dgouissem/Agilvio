import type { ColumnField } from '../../core/items.models';

type Row = Record<string, unknown>;

/**
 * Gives each filled row without a number the next one (FR-01, FR-02...), as
 * the API does on save, so the number shows while typing. Numbers already
 * given never change; empty rows get none (the API drops them).
 */
export function numberRows(rows: Row[], columns: ColumnField[]): Row[] {
  const ids = columns.filter((c): c is ColumnField & { type: 'auto_id'; prefix: string } => c.type === 'auto_id');
  if (!ids.length) return rows;
  let out = rows;
  for (const column of ids) {
    const numberOf = (v: unknown) => (typeof v === 'string' ? Number(v.slice(column.prefix.length + 1)) : NaN);
    let last = Math.max(0, ...out.map((r) => numberOf(r[column.key])).filter(Number.isFinite));
    const seen = new Set<string>();
    out = out.map((row) => {
      const current = row[column.key];
      if (typeof current === 'string' && !seen.has(current)) {
        seen.add(current);
        return row;
      }
      if (!filled(row, ids)) return row;
      last += 1;
      const id = `${column.prefix}-${String(last).padStart(2, '0')}`;
      seen.add(id);
      return { ...row, [column.key]: id };
    });
  }
  return out;
}

function filled(row: Row, ids: ColumnField[]) {
  const skip = new Set(ids.map((c) => c.key));
  return Object.entries(row).some(([k, v]) => !skip.has(k) && v !== null && v !== undefined && v !== '');
}
