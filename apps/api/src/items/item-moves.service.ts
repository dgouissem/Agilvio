import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { markReleased, RELEASE_STAGE } from './releases.js';
import { z } from 'zod';
import { PermissionService } from '../access/permission.service.js';
import type { Stage } from '../access/permissions.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { formForReopen, formVersion } from '../forms/registry.js';
import { Prisma } from '../generated/prisma/client.js';
import { ListsService } from '../forms/lists.service.js';
import { ReviewRounds } from '../reviews/review-rounds.js';
import { ToolSendService } from '../integrations/project-tools/send.service.js';
import { GitHubPublishService } from '../integrations/github/publish.service.js';
import { ItemsService, type LoadedItem } from './items.service.js';
import { notifyNewUncovered } from '../trace/coverage.js';
import { notifyChangedCriteria } from '../trace/test-coverage.js';
import { canMove, MOVE_RULES, SUPERSEDED, type Move } from './moves.js';

const comment = z.string().trim().max(2000).optional();

const submitInput = z.object({
  /** The revision the person checked; a newer one means a colleague saved. */
  revision: z.number().int().min(1),
  comment,
  /** The person saw the warnings and submits anyway (US-209). */
  acceptWarnings: z.boolean().default(false),
});
const moveInput = z.object({ comment });
const blockInput = z.object({ reason: z.string().trim().min(1).max(500) });

/**
 * Status moves of an item (US-211), the Blocked flag (US-212), Reopen
 * (US-213) and versions to compare (US-214). Every move is checked against
 * the move table, the person's role on the stage, and their link to the item.
 */
@Injectable()
export class ItemMovesService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly items: ItemsService,
    private readonly lists: ListsService,
    private readonly approvals: ApprovalsService,
    private readonly rounds: ReviewRounds,
    private readonly projectTool: ToolSendService,
    private readonly gitHub: GitHubPublishService,
  ) {}

  /** Submit: runs the checks, locks the version and sends it to review. */
  async submit(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(submitInput, raw);
    await this.assertMove(ctx, projectId, itemId, 'submit');
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.items.load(tx, projectId, itemId);
      this.assertLinked(ctx, loaded);
      if (!canMove('submit', loaded.version.status)) throw notAllowed('submit', loaded.version.status);
      if (input.revision !== loaded.version.revision) {
        throw new ConflictException({ code: 'DRAFT_CHANGED', revision: loaded.version.revision });
      }
      const findings = await this.items.runChecks(tx, projectId, loaded);
      const errors = findings.filter((f) => f.severity === 'error').map(({ check, field }) => ({ check, field }));
      const warnings = findings.filter((f) => f.severity === 'warning').map(({ check, field }) => ({ check, field }));
      if (errors.length) throw new UnprocessableEntityException({ code: 'CHECKS_FAILED', errors, warnings });
      // US-305: nobody eligible to approve stops Submit, with who to ask.
      const resolution = await this.approvals.assertSatisfiable(tx, projectId, loaded.item.stage as Stage, authorsOf(loaded));
      const { ruleSetVersion } = resolution;
      if (warnings.length && !input.acceptWarnings) throw new ConflictException({ code: 'CHECKS_WARNINGS', errors, warnings });

      // The version keeps the company lists it was written against.
      const lists = await this.lists.read(tx);
      await tx.itemVersion.update({
        where: { id: loaded.version.id },
        data: { status: 'in_review', submittedAt: new Date(), submittedById: ctx.userId, lists: lists as object, ruleSetVersion },
      });
      await this.record(tx, ctx, loaded, 'submit', input.comment);
      // US-312: the first group of steps is asked now, later ones in turn.
      const rules = await this.approvals.ruleSet(tx, ruleSetVersion);
      const reviewDays = rules.stages.find((s) => s.stage === loaded.item.stage)?.reviewDays ?? 5;
      await this.rounds.start(tx, ctx, { itemId: loaded.item.id, versionNumber: loaded.version.number }, resolution, reviewDays);
      return { status: 'in_review' as const, warnings };
    });
  }

  /** Withdraw: takes a version out of review so it can be changed again. */
  async withdraw(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(moveInput, raw);
    await this.assertMove(ctx, projectId, itemId, 'withdraw');
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.items.load(tx, projectId, itemId);
      this.assertLinked(ctx, loaded);
      if (!canMove('withdraw', loaded.version.status)) throw notAllowed('withdraw', loaded.version.status);
      // Status first: the lock lets a version that is back in Draft change.
      await tx.itemVersion.update({ where: { id: loaded.version.id }, data: { status: 'draft', submittedAt: null, submittedById: null, ruleSetVersion: null } });
      // A draft uses the company's current lists again.
      await tx.itemVersion.update({ where: { id: loaded.version.id }, data: { lists: Prisma.DbNull } });
      await this.rounds.close(tx, { itemId: loaded.item.id, versionNumber: loaded.version.number }, 'cancelled');
      await this.record(tx, ctx, loaded, 'withdraw', input.comment);
      return { status: 'draft' as const };
    });
  }

  /**
   * Reopen (US-213): the approved version stays as it is; a new Draft version
   * starts from its content. The old one becomes Superseded once the new one
   * is approved.
   */
  async reopen(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(moveInput, raw);
    await this.assertMove(ctx, projectId, itemId, 'reopen');
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.items.load(tx, projectId, itemId);
      const { item, version } = loaded;
      if (item.ownerId !== ctx.userId) throw new ForbiddenException({ code: 'OWNER_ONLY' });
      if (!canMove('reopen', version.status)) throw notAllowed('reopen', version.status);
      const created = await tx.itemVersion.create({
        data: {
          tenantId: ctx.tenantId,
          itemId: item.id,
          number: version.number + 1,
          formKey: version.formKey,
          // US-2101: a reopened item gets the fields added to its form since.
          formVersion: formForReopen(version.formKey, version.formVersion)?.version ?? version.formVersion,
          contentLanguage: version.contentLanguage,
          contributorIds: version.contributorIds,
          tags: version.tags,
          data: version.data as object,
          editorIds: [ctx.userId],
          updatedById: ctx.userId,
        },
        select: { number: true },
      });
      await this.record(tx, ctx, loaded, 'reopen', input.comment, created.number);
      return { status: 'draft' as const, versionNumber: created.number };
    });
  }

  /** Blocked flag (US-212): a reason is required; it sits on any status. */
  async block(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(blockInput, raw);
    await this.assertBlocker(ctx, projectId, itemId);
    return this.db.withTenant(ctx, async (tx) => {
      const { item, version } = await this.items.load(tx, projectId, itemId);
      const now = new Date();
      await tx.item.update({ where: { id: item.id }, data: { blockedReason: input.reason, blockedById: ctx.userId, blockedAt: now } });
      await this.writeHistory(tx, ctx, item.id, version.number, { action: 'blocked', comment: input.reason });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.blocked',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { code: item.code, reason: input.reason },
      });
      return { blockedReason: input.reason, blockedAt: now };
    });
  }

  async unblock(ctx: TenantContext, projectId: string, itemId: string) {
    await this.assertBlocker(ctx, projectId, itemId);
    return this.db.withTenant(ctx, async (tx) => {
      const { item, version } = await this.items.load(tx, projectId, itemId);
      if (!item.blockedAt) return { blockedReason: null, blockedAt: null };
      await tx.item.update({ where: { id: item.id }, data: { blockedReason: null, blockedById: null, blockedAt: null } });
      await this.writeHistory(tx, ctx, item.id, version.number, { action: 'unblocked' });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.unblocked',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { code: item.code },
      });
      return { blockedReason: null, blockedAt: null };
    });
  }

  /**
   * Who is (or would be) asked to approve the current version (US-301). A
   * version in review keeps the rules it was submitted under.
   */
  async approvers(ctx: TenantContext, projectId: string, itemId: string) {
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.items.load(tx, projectId, itemId);
      const version = loaded.version.status === 'draft' || loaded.version.status === 'changes_requested' ? undefined : (loaded.version.ruleSetVersion ?? undefined);
      const resolution = await this.approvals.resolve(tx, projectId, loaded.item.stage as Stage, authorsOf(loaded), version);
      return { ...resolution, askNames: resolution.problems.length ? await this.approvals.whoToAsk(tx, projectId) : [] };
    });
  }

  /** One version with its form, to show or compare (US-214). */
  async version(ctx: TenantContext, projectId: string, itemId: string, number: number) {
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      const version = await tx.itemVersion.findFirst({ where: { itemId, number } });
      if (!version) throw new NotFoundException({ code: 'NOT_FOUND' });
      const lists = version.lists ?? (await this.lists.read(tx));
      return {
        number: version.number,
        status: version.status,
        formKey: version.formKey,
        formVersion: version.formVersion,
        contentLanguage: version.contentLanguage,
        contributorIds: version.contributorIds,
        tags: version.tags,
        data: version.data,
        submittedAt: version.submittedAt,
        decidedAt: version.decidedAt,
        createdAt: version.createdAt,
        updatedAt: version.updatedAt,
        form: formVersion(version.formKey, version.formVersion),
        lists,
      };
    });
  }

  /**
   * The effect of a review decision on the version (approve, request changes,
   * reject). ReviewsService decides who may call it; it trusts its caller.
   */
  async applyDecision(tx: Tx, ctx: TenantContext, loaded: LoadedItem, move: 'approve' | 'request_changes' | 'reject', note?: string) {
    if (!canMove(move, loaded.version.status)) throw notAllowed(move, loaded.version.status);
    const to = MOVE_RULES[move].to;
    // Whatever the outcome, nobody else needs to decide on this round.
    await this.rounds.close(tx, { itemId: loaded.item.id, versionNumber: loaded.version.number }, 'not_needed');
    await tx.itemVersion.update({ where: { id: loaded.version.id }, data: { status: to, decidedAt: new Date() } });
    if (move === 'approve') {
      // Reopen kept the earlier approved version on record: it is now replaced.
      const older = await tx.itemVersion.findMany({
        where: { itemId: loaded.item.id, status: 'approved', number: { lt: loaded.version.number } },
        select: { id: true, number: true },
      });
      for (const v of older) {
        await tx.itemVersion.update({ where: { id: v.id }, data: { status: 'superseded' } });
        await this.writeHistory(tx, ctx, loaded.item.id, v.number, {
          action: SUPERSEDED.history,
          fromStatus: 'approved',
          toStatus: 'superseded',
        });
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'item.superseded',
          recordType: 'Item',
          recordId: loaded.item.id,
          correlationId: ctx.correlationId,
          details: { code: loaded.item.code, version: v.number, by: loaded.version.number },
        });
      }
    }
    await this.record(tx, ctx, loaded, move, note);
    // US-1607: an approved release marks the items it covers, before their tickets get its label.
    if (move === 'approve' && loaded.item.stage === RELEASE_STAGE) {
      await markReleased(tx, ctx, this.audit, loaded.item, { number: loaded.version.number, data: loaded.version.data });
    }
    // Decision Q3: an approved Epic, Feature or story goes to the project's tool (US-604).
    if (move === 'approve') await this.projectTool.onApproved(tx, ctx, loaded.item, loaded.version.number);
    // US-703: every approved version is published to the project's GitHub folder.
    if (move === 'approve') await this.gitHub.onApproved(tx, ctx, loaded.item, loaded.version.number);
    // US-1006: a new requirement no technical specification covers yet is told to its owners.
    if (move === 'approve' && loaded.item.stage === 'functional_spec') {
      await notifyNewUncovered(tx, ctx, loaded.item, loaded.version.number);
    }
    // US-1206: a reworded or dropped acceptance criterion is told to the owners of strategies testing it.
    if (move === 'approve' && loaded.item.stage === 'user_story') {
      await notifyChangedCriteria(tx, ctx, loaded.item, loaded.version.number);
    }
  }

  /** The person's role on the stage allows the move (screens hide it too). */
  private async assertMove(ctx: TenantContext, projectId: string, itemId: string, move: Move) {
    const stage = await this.stageOf(ctx, projectId, itemId);
    await this.permissions.assertProject(ctx, projectId, MOVE_RULES[move].permission, stage);
  }

  /** Anyone who may edit the stage may flag or clear Blocked. */
  private async assertBlocker(ctx: TenantContext, projectId: string, itemId: string) {
    const stage = await this.stageOf(ctx, projectId, itemId);
    await this.permissions.assertProject(ctx, projectId, 'edit', stage);
  }

  private stageOf(ctx: TenantContext, projectId: string, itemId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { stage: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      return item.stage as Stage;
    });
  }

  /** Submit and Withdraw belong to the people writing the version. */
  private assertLinked(ctx: TenantContext, { item, version }: LoadedItem) {
    if (item.ownerId !== ctx.userId && !version.contributorIds.includes(ctx.userId)) {
      throw new ForbiddenException({ code: 'NOT_AN_EDITOR' });
    }
  }

  /** Item status follows its latest version; history and audit log record the move. */
  private async record(tx: Tx, ctx: TenantContext, { item, version }: LoadedItem, move: Move, note: string | undefined, versionNumber = version.number) {
    const rule = MOVE_RULES[move];
    await tx.item.update({ where: { id: item.id }, data: { status: rule.to } });
    await this.writeHistory(tx, ctx, item.id, versionNumber, {
      action: rule.history,
      fromStatus: version.status,
      toStatus: rule.to,
      comment: note || undefined,
    });
    await this.audit.record(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: rule.action,
      recordType: 'Item',
      recordId: item.id,
      correlationId: ctx.correlationId,
      details: { code: item.code, version: versionNumber, from: version.status, to: rule.to, ...(note ? { comment: note } : {}) },
    });
  }

  private writeHistory(
    tx: Tx,
    ctx: TenantContext,
    itemId: string,
    versionNumber: number,
    entry: { action: string; fromStatus?: LoadedItem['version']['status']; toStatus?: LoadedItem['version']['status']; comment?: string },
  ) {
    return tx.itemHistory.create({ data: { tenantId: ctx.tenantId, itemId, versionNumber, actorId: ctx.userId, ...entry } });
  }
}

/** Locked rule (decision 2): the owner and everyone who edited the version. */
export function authorsOf({ item, version }: LoadedItem) {
  return [...new Set([item.ownerId, ...version.editorIds])];
}

function notAllowed(move: Move, status: string) {
  return new ConflictException({ code: 'MOVE_NOT_ALLOWED', move, status });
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
