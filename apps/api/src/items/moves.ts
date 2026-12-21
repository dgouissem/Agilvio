/**
 * The seven statuses and the moves between them (US-211, design decision 4b).
 * A move is allowed only from the statuses listed here; everything else is
 * refused, whoever asks. Approve, Request changes and Reject are decided by
 * reviews (Epic 3); this table already holds their effect on the version.
 */
import type { Action } from '../access/permissions.js';
import type { ItemStatus } from '../generated/prisma/client.js';

export const MOVES = ['submit', 'withdraw', 'approve', 'request_changes', 'reject', 'reopen'] as const;
export type Move = (typeof MOVES)[number];

interface MoveRule {
  from: readonly ItemStatus[];
  to: ItemStatus;
  /** The permission it needs on the item's stage. */
  permission: Action;
  /** History entry. */
  history: string;
  /** Audit action. */
  action: string;
}

export const MOVE_RULES: Record<Move, MoveRule> = {
  submit: { from: ['draft', 'changes_requested'], to: 'in_review', permission: 'submit', history: 'submitted', action: 'item.submitted' },
  // Taking an item back before reviewers decide (it becomes editable again).
  withdraw: { from: ['in_review'], to: 'draft', permission: 'submit', history: 'withdrawn', action: 'item.withdrawn' },
  approve: { from: ['in_review'], to: 'approved', permission: 'approve', history: 'approved', action: 'item.approved' },
  request_changes: {
    from: ['in_review'],
    to: 'changes_requested',
    permission: 'request_changes',
    history: 'changes_requested',
    action: 'item.changes_requested',
  },
  reject: { from: ['in_review'], to: 'rejected', permission: 'reject', history: 'rejected', action: 'item.rejected' },
  // Reopen leaves the approved version as it is and starts a new Draft version.
  reopen: { from: ['approved'], to: 'draft', permission: 'reopen', history: 'reopened', action: 'item.reopened' },
};

/** The earlier approved version, once a newer one is approved (US-213). */
export const SUPERSEDED = { history: 'superseded', action: 'item.superseded' } as const;

/** Versions in these statuses can still be edited; all others are locked. */
export const EDITABLE: ReadonlySet<ItemStatus> = new Set<ItemStatus>(['draft', 'changes_requested']);

export function canMove(move: Move, status: ItemStatus) {
  return MOVE_RULES[move].from.includes(status);
}
