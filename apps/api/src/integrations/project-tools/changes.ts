import type { Ticket, ToolConnector } from './connector.js';

/** The revision by ticket id of what changed since the last read-back; null: unknown, read every ticket. */
export type Changed = Map<string, number> | null;

interface Row {
  id: string;
  boardRev: number | null;
  readAt: Date | null;
  missing: boolean;
}

/** US-1911: the rows whose ticket has to be read, and the ids of the rows known to be up to date without reading. */
export function toRead<R extends Row>(rows: R[], ticketId: (row: R) => string, changed: Changed): [R[], string[]] {
  if (!changed) return [rows, []];
  const due = rows.filter((r) => !r.readAt || (changed.has(ticketId(r)) && changed.get(ticketId(r)) !== r.boardRev));
  const waiting = new Set(due.map((r) => r.id));
  // A missing ticket is looked for again when everything is read.
  return [due, rows.filter((r) => !waiting.has(r.id) && !r.missing).map((r) => r.id)];
}

/** Tickets by the id they were asked for. */
export const byAskedId = (tickets: Ticket[]) => new Map(tickets.map((t) => [t.foundAs ?? t.id, t]));

/** The same value, whatever the tool did to its spacing or markup. */
export function sameValue(connector: ToolConnector, sent: unknown, now: unknown) {
  if (typeof sent === 'number' || typeof now === 'number') return Number(sent) === Number(now);
  return connector.plainText(sent) === connector.plainText(now);
}
