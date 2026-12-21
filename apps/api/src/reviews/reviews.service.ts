import { BadRequestException, ConflictException, ForbiddenException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { decide, type Stage } from '../access/permissions.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ItemMovesService } from '../items/item-moves.service.js';
import { ItemsService, type LoadedItem } from '../items/items.service.js';
import { ReviewRounds } from './review-rounds.js';

const decisionInput = z.object({
  decision: z.enum(['approve', 'request_changes', 'reject']),
  reason: z.string().trim().max(2000).optional(),
});

const inviteInput = z.object({ userId: z.uuid() });

/** Statuses in which the owner may still ask colleagues for input. */
const OPEN_FOR_INPUT = new Set(['draft', 'changes_requested', 'in_review']);

const DECIDED_KIND = {
  approve: 'item_approved',
  request_changes: 'item_changes_requested',
  reject: 'item_rejected',
} as const;

const STATUS_OF = { approve: 'approved', request_changes: 'changes_requested', reject: 'rejected' } as const;

/**
 * Reviews (Epic 3, F3.3): approvers decide with a reason (US-311), steps run
 * in parallel or in sequence (US-312), the owner invites reviewers who only
 * comment (US-313), and each request has a due date (US-314).
 *
 * Only a person with an open request on the version may decide. The database
 * refuses a request to an author, so a direct call can't skip the rule.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly db: TenantDb,
    private readonly items: ItemsService,
    private readonly moves: ItemMovesService,
    private readonly approvals: ApprovalsService,
    private readonly rounds: ReviewRounds,
    private readonly audit: AuditService,
  ) {}

  /** The review panel: the latest round of the current version, and invited reviewers. */
  async panel(ctx: TenantContext, projectId: string, itemId: string) {
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.items.load(tx, projectId, itemId);
      const { item, version } = loaded;
      const of = { itemId: item.id, versionNumber: version.number };
      const round = await this.rounds.latestRound(tx, of);
      const rows = await tx.review.findMany({
        where: { ...of, OR: [{ kind: 'reviewer' }, ...(round ? [{ kind: 'approver', round }] : [])] },
        orderBy: [{ stepPosition: 'asc' }, { createdAt: 'asc' }],
      });
      const names = await this.names(tx, rows.flatMap((r) => [r.userId, ...(r.invitedById ? [r.invitedById] : [])]));
      const settings = await this.settings(tx, loaded);
      const now = Date.now();
      const view = (r: (typeof rows)[number]) => ({
        id: r.id,
        userId: r.userId,
        displayName: names.get(r.userId) ?? null,
        status: r.status,
        standIn: r.standIn,
        reason: r.reason,
        askedAt: r.askedAt,
        dueAt: r.dueAt,
        overdue: r.status === 'pending' && !!r.dueAt && r.dueAt.getTime() < now,
        decidedAt: r.decidedAt,
      });
      const approvers = rows.filter((r) => r.kind === 'approver');
      const positions = [...new Set(approvers.map((r) => r.stepPosition!))];
      const mine = approvers.filter((r) => r.userId === ctx.userId && r.status === 'pending');
      return {
        versionNumber: version.number,
        status: version.status,
        round,
        ruleSetVersion: version.ruleSetVersion,
        reasons: { approve: settings.reasonToApprove, request_changes: settings.reasonForChanges, reject: settings.reasonToReject },
        steps: positions.map((position) => {
          const own = approvers.filter((r) => r.stepPosition === position);
          return {
            position,
            needed: own[0].needed!,
            afterPrevious: own[0].afterPrevious,
            approved: own.filter((r) => r.status === 'approved').length,
            people: own.map(view),
          };
        }),
        reviewers: rows.filter((r) => r.kind === 'reviewer').map((r) => ({ ...view(r), invitedBy: r.invitedById ? (names.get(r.invitedById) ?? null) : null })),
        me: {
          canDecide: version.status === 'in_review' && mine.length > 0,
          dueAt: mine[0]?.dueAt ?? null,
          canInvite: item.ownerId === ctx.userId && OPEN_FOR_INPUT.has(version.status),
        },
      };
    });
  }

  /** US-311: approve, request changes or reject, with a reason where the company requires one. */
  async decide(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(decisionInput, raw);
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.items.load(tx, projectId, itemId);
      const { item, version } = loaded;
      if (version.status !== 'in_review') throw new ConflictException({ code: 'MOVE_NOT_ALLOWED', move: input.decision, status: version.status });
      const of = { itemId: item.id, versionNumber: version.number };
      const round = await this.rounds.latestRound(tx, of);
      if (!round) throw new ForbiddenException({ code: 'NOT_AN_APPROVER' });
      const mine = await tx.review.findMany({ where: { ...of, round, kind: 'approver', userId: ctx.userId, status: 'pending' }, select: { id: true, stepPosition: true } });
      if (!mine.length) throw new ForbiddenException({ code: 'NOT_AN_APPROVER' });

      const settings = await this.settings(tx, loaded);
      const required = { approve: settings.reasonToApprove, request_changes: settings.reasonForChanges, reject: settings.reasonToReject }[input.decision];
      const reason = input.reason || null;
      if (required && !reason) throw new UnprocessableEntityException({ code: 'REASON_REQUIRED', decision: input.decision });

      await tx.review.updateMany({ where: { id: { in: mine.map((m) => m.id) } }, data: { status: STATUS_OF[input.decision], reason, decidedAt: new Date() } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'review.decided',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { code: item.code, version: version.number, decision: input.decision, steps: mine.map((m) => m.stepPosition) },
      });

      // Changes requested or rejected by any approver decides the item (field catalogue).
      let outcome: 'in_review' | 'approved' | 'changes_requested' | 'rejected' = 'in_review';
      if (input.decision !== 'approve') {
        await this.moves.applyDecision(tx, ctx, loaded, input.decision, reason ?? undefined);
        outcome = STATUS_OF[input.decision];
      } else if (await this.rounds.advance(tx, ctx, { ...of, round }, settings.reviewDays)) {
        await this.moves.applyDecision(tx, ctx, loaded, 'approve', reason ?? undefined);
        outcome = 'approved';
      }
      if (outcome !== 'in_review') {
        const kind = DECIDED_KIND[input.decision];
        await this.rounds.notify(tx, ctx, [item.ownerId, ...version.contributorIds], kind, item.id);
      }
      return { status: outcome };
    });
  }

  /** US-313: the owner asks a colleague for input; they comment but never decide. */
  async invite(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const { userId } = parse(inviteInput, raw);
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const { item, version } = await this.items.load(tx, projectId, itemId);
      if (item.ownerId !== ctx.userId) throw new ForbiddenException({ code: 'OWNER_ONLY' });
      if (!OPEN_FOR_INPUT.has(version.status)) throw new ConflictException({ code: 'NOT_OPEN_FOR_INPUT', status: version.status });
      if (userId === ctx.userId) throw new UnprocessableEntityException({ code: 'CANNOT_INVITE_SELF' });
      const member = await tx.projectMembership.findFirst({
        where: { projectId, userId, membership: { status: 'active' } },
        select: { roles: true },
      });
      if (!member) throw new UnprocessableEntityException({ code: 'NOT_A_MEMBER' });
      const facts = { roles: member.roles, isProjectMember: true, projectAdmin: false, tenantAdmin: false, supportAccess: false };
      if (!decide(facts, 'comment', item.stage as Stage).allowed) throw new UnprocessableEntityException({ code: 'CANNOT_COMMENT' });
      const existing = await tx.review.findFirst({ where: { itemId: item.id, versionNumber: version.number, kind: 'reviewer', userId } });
      if (existing) throw new ConflictException({ code: 'ALREADY_INVITED' });

      const row = await tx.review.create({
        data: {
          tenantId: ctx.tenantId,
          itemId: item.id,
          versionNumber: version.number,
          round: 0,
          kind: 'reviewer',
          userId,
          status: 'pending',
          askedAt: new Date(),
          invitedById: ctx.userId,
        },
        select: { id: true },
      });
      await this.rounds.notify(tx, ctx, [userId], 'review_invited', item.id);
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'review.reviewer_invited',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { code: item.code, version: version.number, reviewerId: userId },
      });
      return { id: row.id };
    });
  }

  /** Everything waiting for the caller in this company, soonest due first. */
  mine(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.review.findMany({
        where: { userId: ctx.userId, status: 'pending' },
        orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { askedAt: 'asc' }],
        take: 100,
      });
      const items = await tx.item.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.itemId))] } },
        select: { id: true, projectId: true, code: true, title: true, stage: true, status: true, project: { select: { name: true } } },
      });
      const byId = new Map(items.map((i) => [i.id, i]));
      const now = Date.now();
      return rows
        .filter((r) => byId.has(r.itemId))
        .map((r) => {
          const i = byId.get(r.itemId)!;
          return {
            kind: r.kind,
            item: { id: i.id, projectId: i.projectId, projectName: i.project.name, code: i.code, title: i.title, stage: i.stage, status: i.status },
            versionNumber: r.versionNumber,
            askedAt: r.askedAt,
            dueAt: r.dueAt,
            overdue: !!r.dueAt && r.dueAt.getTime() < now,
          };
        });
    });
  }

  /** Reasons and review time of the rules the version was submitted under. */
  private async settings(tx: Tx, { item, version }: LoadedItem) {
    const rules = await this.approvals.ruleSet(tx, version.ruleSetVersion ?? undefined);
    const stage = rules.stages.find((s) => s.stage === item.stage);
    return {
      reasonToApprove: stage?.reasonToApprove ?? false,
      reasonForChanges: stage?.reasonForChanges ?? true,
      reasonToReject: stage?.reasonToReject ?? true,
      reviewDays: stage?.reviewDays ?? 5,
    };
  }

  private async names(tx: Tx, ids: string[]) {
    const users = await tx.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, displayName: true } });
    return new Map(users.map((u) => [u.id, u.displayName]));
  }
}

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw ?? {});
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}

