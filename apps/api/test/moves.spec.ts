/** US-211: only the allowed moves between the seven statuses. */
import { describe, expect, it } from 'vitest';
import { canMove, EDITABLE, MOVES, MOVE_RULES } from '../src/items/moves.js';

const STATUSES = ['not_started', 'draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'superseded'] as const;

describe('status moves', () => {
  it('allow exactly these moves', () => {
    const allowed = MOVES.flatMap((m) => STATUSES.filter((s) => canMove(m, s)).map((s) => `${s} -${m}-> ${MOVE_RULES[m].to}`));
    expect(allowed.sort()).toEqual(
      [
        'draft -submit-> in_review',
        'changes_requested -submit-> in_review',
        'in_review -withdraw-> draft',
        'in_review -approve-> approved',
        'in_review -request_changes-> changes_requested',
        'in_review -reject-> rejected',
        'approved -reopen-> draft',
      ].sort(),
    );
  });

  it('rejected and superseded are final', () => {
    for (const m of MOVES) {
      expect(canMove(m, 'rejected')).toBe(false);
      expect(canMove(m, 'superseded')).toBe(false);
    }
  });

  it('only Draft and Changes requested can be edited', () => {
    expect([...EDITABLE].sort()).toEqual(['changes_requested', 'draft']);
  });
});
