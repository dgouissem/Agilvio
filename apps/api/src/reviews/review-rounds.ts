import { Injectable } from '@nestjs/common';
import type { TenantContext } from '../common/request-context.js';
import type { Tx } from '../db/tenant-db.service.js';
import type { Resolution } from '../approvals/resolve.js';
import { addWorkingDays, progress, type ApproverRow } from './progress.js';

export type NotificationKind =
  | 'review_requested'
  | 'review_invited'
  | 'review_reminder'
  | 'item_approved'
  | 'item_changes_requested'
  | 'item_rejected';

interface RoundOf {
  itemId: string;
  versionNumber: number;
}

/**
 * Review rounds of a version (Epic 3, F3.3). Each Submit starts a round with
 * one row per approver of each step; Withdraw cancels the open rows. Rows
 * run inside the caller's transaction, so a round and the status move are
 * saved together.
 */
@Injectable()
export class ReviewRounds {
  /** Starts a round on Submit and asks the first group of steps (US-312). */
  async start(tx: Tx, ctx: TenantContext, of: RoundOf, resolution: Resolution, reviewDays: number) {
    const last = await tx.review.aggregate({ where: { itemId: of.itemId, versionNumber: of.versionNumber }, _max: { round: true } });
    const round = (last._max.round ?? 0) + 1;
    await tx.review.createMany({
      data: resolution.steps.flatMap((step) =>
        step.approvers.map((a) => ({
          tenantId: ctx.tenantId,
          itemId: of.itemId,
          versionNumber: of.versionNumber,
          round,
          kind: 'approver',
          stepPosition: step.position,
          needed: Math.min(step.needed, step.approvers.length),
          afterPrevious: step.afterPrevious,
          userId: a.userId,
          standIn: a.standIn,
          status: 'waiting' as const,
        })),
      ),
    });
    await this.advance(tx, ctx, { ...of, round }, reviewDays);
    return round;
  }

  /**
   * Asks the next group once the current one has enough approvals, and closes
   * rows nobody needs any more. Returns true when every step is satisfied.
   */
  async advance(tx: Tx, ctx: TenantContext, of: RoundOf & { round: number }, reviewDays: number) {
    const rows = await this.approverRows(tx, of);
    const next = progress(rows);
    if (next.notNeeded.length) {
      await tx.review.updateMany({ where: { id: { in: next.notNeeded } }, data: { status: 'not_needed' } });
    }
    if (next.ask.length) {
      const now = new Date();
      await tx.review.updateMany({
        where: { id: { in: next.ask } },
        data: { status: 'pending', askedAt: now, dueAt: addWorkingDays(now, reviewDays) },
      });
      const asked = await tx.review.findMany({ where: { id: { in: next.ask } }, select: { userId: true } });
      await this.notify(tx, ctx, asked.map((a) => a.userId), 'review_requested', of.itemId);
    }
    return next.complete;
  }

  /** The version left review some other way: open rows are closed. */
  async close(tx: Tx, of: RoundOf, status: 'cancelled' | 'not_needed') {
    await tx.review.updateMany({
      where: { itemId: of.itemId, versionNumber: of.versionNumber, kind: 'approver', status: { in: ['waiting', 'pending'] } },
      data: { status },
    });
  }

  /** The latest round of a version, or null before the first Submit. */
  async latestRound(tx: Tx, of: RoundOf) {
    const last = await tx.review.aggregate({ where: { itemId: of.itemId, versionNumber: of.versionNumber, kind: 'approver' }, _max: { round: true } });
    return last._max.round;
  }

  async approverRows(tx: Tx, of: RoundOf & { round: number }): Promise<ApproverRow[]> {
    const rows = await tx.review.findMany({
      where: { itemId: of.itemId, versionNumber: of.versionNumber, round: of.round, kind: 'approver' },
      select: { id: true, stepPosition: true, needed: true, afterPrevious: true, status: true },
    });
    return rows.map((r) => ({ ...r, stepPosition: r.stepPosition!, needed: r.needed! }));
  }

  /** In-app notifications; nobody is told about their own action. */
  async notify(tx: Tx, ctx: TenantContext, userIds: readonly string[], kind: NotificationKind, itemId: string, actorId = ctx.userId) {
    const to = [...new Set(userIds)].filter((id) => id !== actorId);
    if (!to.length) return;
    await tx.notification.createMany({ data: to.map((userId) => ({ tenantId: ctx.tenantId, userId, kind, actorId, itemId })) });
  }
}
