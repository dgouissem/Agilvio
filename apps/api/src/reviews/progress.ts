/**
 * How a review round moves on (US-312). Pure: the caller passes the
 * approver rows of one round and gets back what to change.
 *
 * Steps are grouped: a step "at the same time as the step before" joins the
 * previous step's group; a step "after the step before" starts a new group.
 * All steps of a group are asked together; the next group is asked only once
 * every step of the group has enough approvals.
 */

export type ReviewState = 'waiting' | 'pending' | 'approved' | 'changes_requested' | 'rejected' | 'not_needed' | 'cancelled';

export interface ApproverRow {
  id: string;
  stepPosition: number;
  needed: number;
  afterPrevious: boolean;
  status: ReviewState;
}

export interface Progress {
  /** Every step has enough approvals: the version is approved. */
  complete: boolean;
  /** Rows to ask now (they were waiting for an earlier group). */
  ask: string[];
  /** Rows nobody needs any more: their step already has enough approvals. */
  notNeeded: string[];
}

export function progress(rows: readonly ApproverRow[]): Progress {
  const positions = [...new Set(rows.map((r) => r.stepPosition))].sort((a, b) => a - b);
  const steps = positions.map((position) => {
    const own = rows.filter((r) => r.stepPosition === position);
    const approved = own.filter((r) => r.status === 'approved').length;
    return { position, own, satisfied: approved >= own[0].needed, afterPrevious: own[0].afterPrevious };
  });

  // Group number of each step.
  let group = 0;
  const grouped = steps.map((s, i) => ({ ...s, group: i > 0 && s.afterPrevious ? ++group : group }));
  const current = grouped.find((s) => !s.satisfied)?.group;

  const open = (r: ApproverRow) => r.status === 'waiting' || r.status === 'pending';
  const notNeeded = grouped.filter((s) => s.satisfied).flatMap((s) => s.own.filter(open).map((r) => r.id));
  if (current === undefined) return { complete: true, ask: [], notNeeded };
  const ask = grouped
    .filter((s) => s.group === current && !s.satisfied)
    .flatMap((s) => s.own.filter((r) => r.status === 'waiting').map((r) => r.id));
  return { complete: false, ask, notNeeded };
}

/** A date some working days (Monday to Friday) later (US-314). */
export function addWorkingDays(from: Date, days: number): Date {
  const date = new Date(from);
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return date;
}
