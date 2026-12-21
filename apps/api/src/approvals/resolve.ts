/**
 * Who is asked to approve an item (US-301, US-303, US-305). Pure: the caller
 * passes the steps of one stage, the project's active members and the item's
 * authors. The two locked rules live here and in the database:
 * - nobody approves their own work: the owner and everyone who edited the
 *   version are never asked and never count toward "how many";
 * - every step must find enough people, or Submit is refused.
 */

export interface StepRule {
  position: number;
  role: string | null;
  userId: string | null;
  everyone: boolean;
  minCount: number;
  afterPrevious: boolean;
  standInRole: string | null;
  standInUserId: string | null;
}

export interface Member {
  userId: string;
  displayName: string;
  roles: readonly string[];
}

export interface ResolvedStep {
  position: number;
  role: string | null;
  userId: string | null;
  /** How many approvals the step needs. */
  needed: number;
  /** Asked at the same time as the previous step, or after it. */
  afterPrevious: boolean;
  approvers: { userId: string; displayName: string; standIn: boolean }[];
}

export type Problem =
  /** Nobody on the project holds the role (or the named person left). */
  | { position: number; role: string | null; userId: string | null; reason: 'NOBODY' }
  /** Holders exist, but they wrote the item and no stand-in is available. */
  | { position: number; role: string | null; userId: string | null; reason: 'ONLY_AUTHORS' }
  /** Fewer eligible people than the step needs. */
  | { position: number; role: string | null; userId: string | null; reason: 'NOT_ENOUGH'; needed: number; found: number };

export interface Resolution {
  steps: ResolvedStep[];
  problems: Problem[];
}

export function resolveApprovers(rules: readonly StepRule[], members: readonly Member[], authorIds: readonly string[]): Resolution {
  const authors = new Set(authorIds);
  const holders = (role: string | null, userId: string | null) =>
    members.filter((m) => (userId ? m.userId === userId : role !== null && m.roles.includes(role)));
  const steps: ResolvedStep[] = [];
  const problems: Problem[] = [];

  for (const rule of [...rules].sort((a, b) => a.position - b.position)) {
    const who = { position: rule.position, role: rule.role, userId: rule.userId };
    const candidates = holders(rule.role, rule.userId);
    const eligible = candidates.filter((m) => !authors.has(m.userId));
    const needed = rule.everyone ? Math.max(eligible.length, 1) : rule.minCount;
    const approvers = eligible.map((m) => ({ userId: m.userId, displayName: m.displayName, standIn: false }));

    if (approvers.length < needed && (rule.standInRole || rule.standInUserId)) {
      // The stand-in is asked when the step's own people are the authors.
      for (const m of holders(rule.standInRole, rule.standInUserId)) {
        if (!authors.has(m.userId) && !approvers.some((a) => a.userId === m.userId)) {
          approvers.push({ userId: m.userId, displayName: m.displayName, standIn: true });
        }
      }
    }

    if (approvers.length < needed) {
      if (candidates.length === 0 && approvers.length === 0) problems.push({ ...who, reason: 'NOBODY' });
      else if (eligible.length === 0 && approvers.length === 0) problems.push({ ...who, reason: 'ONLY_AUTHORS' });
      else problems.push({ ...who, reason: 'NOT_ENOUGH', needed, found: approvers.length });
    }
    steps.push({ ...who, needed, afterPrevious: rule.afterPrevious, approvers });
  }
  return { steps, problems };
}
