import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { STAGES, type Stage } from '../access/permissions.js';
import { PROJECT_ROLES } from '../access/roles.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ApprovalsService } from './approvals.service.js';
import { sameStage, type StageSettings } from './default-template.js';
import { resolveApprovers, type StepRule } from './resolve.js';

const role = z.enum(PROJECT_ROLES);

const stepInput = z
  .object({
    role: role.nullable().default(null),
    userId: z.uuid().nullable().default(null),
    everyone: z.boolean().default(false),
    minCount: z.number().int().min(1).max(20).default(1),
    afterPrevious: z.boolean().default(false),
    standInRole: role.nullable().default(null),
    standInUserId: z.uuid().nullable().default(null),
  })
  .refine((s) => (s.role === null) !== (s.userId === null), { message: 'a step asks a role or one named person', path: ['role'] })
  .refine((s) => s.standInRole === null || s.standInUserId === null, { message: 'one stand-in at most', path: ['standInRole'] });

/** One stage of the draft, as the editor saves it (US-307). */
export const stageInput = z.object({
  // Locked rule: every stage needs at least one approver (US-304).
  steps: z.array(stepInput).min(1).max(10),
  reasonToReject: z.boolean(),
  reasonForChanges: z.boolean(),
  reasonToApprove: z.boolean(),
  reviewDays: z.number().int().min(1).max(60),
});

export const publishInput = z.object({ note: z.string().trim().min(1).max(500) });

export const tryInput = z.object({
  projectId: z.uuid(),
  authorId: z.uuid(),
  /** Try the draft being edited, or the rules in force. */
  rules: z.enum(['draft', 'published']).default('draft'),
});

const stageParam = z.enum(STAGES);

/**
 * The approval-rules editor (Epic 3, F3.2, US-306 to US-310). Changes go to
 * one draft rule set per company and apply only once a tenant admin
 * publishes it; items already in review keep the version they were
 * submitted under.
 */
@Injectable()
export class RulesEditorService {
  constructor(
    private readonly db: TenantDb,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  /** The draft being edited, or null when there is none. */
  draft(ctx: TenantContext) {
    return this.db.withTenant(ctx, (tx) => this.approvals.findSet(tx, { status: 'draft' }));
  }

  /** Starts a draft as a copy of the rules in force; returns the existing one if any. */
  startDraft(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.ensureDraft(ctx, tx);
      return this.approvals.findSet(tx, { status: 'draft' });
    });
  }

  /** Replaces one stage's steps and settings in the draft (US-307). */
  saveStage(ctx: TenantContext, rawStage: string, raw: unknown) {
    const stage = parse(stageParam, rawStage);
    // Locked rule: every stage needs at least one approver (US-304).
    if (Array.isArray((raw as { steps?: unknown } | null)?.steps) && (raw as { steps: unknown[] }).steps.length === 0) {
      throw new UnprocessableEntityException({ code: 'STAGE_NEEDS_APPROVER', stages: [stage] });
    }
    const input = parse(stageInput, raw);
    return this.db.withTenant(ctx, async (tx) => {
      const draftId = await this.ensureDraft(ctx, tx);
      const named = input.steps.flatMap((s) => [s.userId, s.standInUserId]).filter((id): id is string => !!id);
      if (named.length) {
        const found = await tx.tenantMembership.count({ where: { userId: { in: [...new Set(named)] }, status: 'active' } });
        if (found !== new Set(named).size) throw new UnprocessableEntityException({ code: 'NOT_A_MEMBER' });
      }
      await tx.approvalStep.deleteMany({ where: { ruleSetId: draftId, stage } });
      await tx.approvalStageRule.upsert({
        where: { tenantId_ruleSetId_stage: { tenantId: ctx.tenantId, ruleSetId: draftId, stage } },
        create: { tenantId: ctx.tenantId, ruleSetId: draftId, stage, ...settingsOf(input) },
        update: settingsOf(input),
      });
      await tx.approvalStep.createMany({
        data: input.steps.map((s, i) => ({
          tenantId: ctx.tenantId,
          ruleSetId: draftId,
          stage,
          position: i + 1,
          ...s,
          // The first step has nothing before it to wait for.
          afterPrevious: i === 0 ? false : s.afterPrevious,
        })),
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'approval_rules.stage_saved',
        recordType: 'ApprovalRuleSet',
        recordId: draftId,
        correlationId: ctx.correlationId,
        details: { stage, steps: input.steps.length },
      });
      return this.approvals.findSet(tx, { id: draftId });
    });
  }

  /** Puts one stage back to the default template, in a draft (US-310). */
  resetStage(ctx: TenantContext, rawStage: string) {
    const stage = parse(stageParam, rawStage);
    return this.db.withTenant(ctx, async (tx) => {
      const draftId = await this.ensureDraft(ctx, tx);
      await tx.approvalStep.deleteMany({ where: { ruleSetId: draftId, stage } });
      await tx.approvalStageRule.deleteMany({ where: { ruleSetId: draftId, stage } });
      await tx.$executeRaw`SELECT app.add_default_approval_rules(${ctx.tenantId}::uuid, ${draftId}::uuid, ${stage})`;
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'approval_rules.stage_reset',
        recordType: 'ApprovalRuleSet',
        recordId: draftId,
        correlationId: ctx.correlationId,
        details: { stage },
      });
      return this.approvals.findSet(tx, { id: draftId });
    });
  }

  /** Throws the draft away; the rules in force don't change. */
  discard(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const draft = await tx.approvalRuleSet.findFirst({ where: { status: 'draft' }, select: { id: true, version: true } });
      if (!draft) throw new NotFoundException({ code: 'NO_DRAFT' });
      await tx.approvalStep.deleteMany({ where: { ruleSetId: draft.id } });
      await tx.approvalStageRule.deleteMany({ where: { ruleSetId: draft.id } });
      await tx.approvalRuleSet.delete({ where: { id: draft.id } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'approval_rules.draft_discarded',
        recordType: 'ApprovalRuleSet',
        recordId: draft.id,
        correlationId: ctx.correlationId,
        details: { version: draft.version },
      });
    });
  }

  /** Publishes the draft with a note; new submissions use it from now on (US-309). */
  publish(ctx: TenantContext, raw: unknown) {
    const { note } = parse(publishInput, raw);
    return this.db.withTenant(ctx, async (tx) => {
      const draft = await tx.approvalRuleSet.findFirst({ where: { status: 'draft' }, select: { id: true, version: true } });
      if (!draft) throw new NotFoundException({ code: 'NO_DRAFT' });
      // A draft started before release 3 gets stages 6 to 9 before it is checked.
      await this.addMissingStages(ctx, tx, draft.id);
      const empty = await this.emptyStages(tx, draft.id);
      if (empty.length) throw new UnprocessableEntityException({ code: 'STAGE_NEEDS_APPROVER', stages: empty });
      const current = await this.approvals.ruleSet(tx);
      const proposed = await this.approvals.findSet(tx, { id: draft.id });
      const changed = changedStages(current, proposed!);
      if (!changed.length) throw new ConflictException({ code: 'NOTHING_TO_PUBLISH' });
      await tx.approvalRuleSet.update({
        where: { id: draft.id },
        data: { status: 'published', note, publishedAt: new Date(), publishedById: ctx.userId },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'approval_rules.published',
        recordType: 'ApprovalRuleSet',
        recordId: draft.id,
        correlationId: ctx.correlationId,
        details: { version: draft.version, stages: changed },
      });
      return this.approvals.findSet(tx, { id: draft.id });
    });
  }

  /** Every published version, newest first, with what changed (US-309). */
  history(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.approvalRuleSet.findMany({ where: { status: 'published' }, orderBy: { version: 'asc' }, select: { version: true } });
      const sets: NonNullable<Awaited<ReturnType<ApprovalsService['findSet']>>>[] = [];
      for (const { version } of rows) sets.push((await this.approvals.findSet(tx, { status: 'published', version }))!);
      return sets
        .map((set, i) => ({
          version: set.version,
          note: set.note,
          publishedAt: set.publishedAt,
          publishedBy: set.publishedById ? (set.people[set.publishedById] ?? null) : null,
          changedStages: i === 0 ? [] : changedStages(sets[i - 1], set),
        }))
        .reverse();
    });
  }

  /** One published version, to look back at it from the history. */
  version(ctx: TenantContext, version: number) {
    return this.db.withTenant(ctx, async (tx) => {
      const set = await this.approvals.findSet(tx, { status: 'published', version });
      if (!set) throw new NotFoundException({ code: 'NOT_FOUND' });
      return set;
    });
  }

  /**
   * Try it (US-308): who would be asked on this project if this person wrote
   * the item, stage by stage, and which stages can't be approved at all.
   */
  tryRules(ctx: TenantContext, raw: unknown) {
    const input = parse(tryInput, raw);
    return this.db.withTenant(ctx, async (tx) => {
      const project = await tx.project.findFirst({ where: { id: input.projectId }, select: { id: true, name: true } });
      if (!project) throw new NotFoundException({ code: 'NOT_FOUND' });
      const author = await tx.tenantMembership.findFirst({ where: { userId: input.authorId }, select: { user: { select: { displayName: true } } } });
      if (!author) throw new UnprocessableEntityException({ code: 'NOT_A_MEMBER' });
      const set =
        input.rules === 'draft'
          ? ((await this.approvals.findSet(tx, { status: 'draft' })) ?? (await this.approvals.ruleSet(tx)))
          : await this.approvals.ruleSet(tx);
      const members = await this.approvals.members(tx, project.id);
      return {
        ruleSetVersion: set.version,
        status: set.status,
        project: project.name,
        author: author.user.displayName,
        stages: set.stages.map((s) => ({ stage: s.stage, ...resolveApprovers(s.steps, members, [input.authorId]) })),
      };
    });
  }

  /**
   * The id of the company's draft, creating it from the rules in force if
   * needed. Stages the draft has no rules for yet get the default template
   * (US-1302), so a company published before release 3 gets stages 6 to 9
   * in its next draft, and nothing changes until it is published.
   */
  private async ensureDraft(ctx: TenantContext, tx: Tx): Promise<string> {
    const existing = await tx.approvalRuleSet.findFirst({ where: { status: 'draft' }, select: { id: true } });
    if (existing) {
      await this.addMissingStages(ctx, tx, existing.id);
      return existing.id;
    }
    const current = await this.approvals.ruleSet(tx);
    const latest = await tx.approvalRuleSet.aggregate({ _max: { version: true } });
    const draft = await tx.approvalRuleSet.create({
      data: { tenantId: ctx.tenantId, version: (latest._max.version ?? 0) + 1, createdById: ctx.userId },
      select: { id: true, version: true },
    });
    const copied = current.stages.filter((s) => !s.missing);
    await tx.approvalStageRule.createMany({
      data: copied.map((s) => ({ tenantId: ctx.tenantId, ruleSetId: draft.id, stage: s.stage, ...settingsOf(s) })),
    });
    await tx.approvalStep.createMany({
      data: copied.flatMap((s) => s.steps.map((step) => ({ tenantId: ctx.tenantId, ruleSetId: draft.id, ...step }))),
    });
    await this.addMissingStages(ctx, tx, draft.id);
    await this.audit.record(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'approval_rules.draft_started',
      recordType: 'ApprovalRuleSet',
      recordId: draft.id,
      correlationId: ctx.correlationId,
      details: { version: draft.version, from: current.version },
    });
    return draft.id;
  }

  /** Adds the default template for each stage the draft has no rules for. */
  private async addMissingStages(ctx: TenantContext, tx: Tx, draftId: string) {
    const present = await tx.approvalStageRule.findMany({ where: { ruleSetId: draftId }, select: { stage: true } });
    const missing = STAGES.filter((s) => !present.some((p) => p.stage === s));
    for (const stage of missing) {
      await tx.$executeRaw`SELECT app.add_default_approval_rules(${ctx.tenantId}::uuid, ${draftId}::uuid, ${stage})`;
    }
    if (missing.length) {
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'approval_rules.stages_added',
        recordType: 'ApprovalRuleSet',
        recordId: draftId,
        correlationId: ctx.correlationId,
        details: { stages: missing },
      });
    }
  }

  private async emptyStages(tx: Tx, ruleSetId: string): Promise<Stage[]> {
    const steps = await tx.approvalStep.groupBy({ by: ['stage'], where: { ruleSetId } });
    return STAGES.filter((s) => !steps.some((x) => x.stage === s));
  }
}

type StageRules = StageSettings & { stage: string; steps: StepRule[] };

/** Stages whose steps or settings differ between two rule sets. */
export function changedStages(before: { stages: readonly StageRules[] }, after: { stages: readonly StageRules[] }): Stage[] {
  return STAGES.filter((stage) => {
    const x = before.stages.find((s) => s.stage === stage);
    const y = after.stages.find((s) => s.stage === stage);
    return !x || !y || !sameStage(x, y);
  });
}

function settingsOf(s: StageSettings): StageSettings {
  return { reasonToReject: s.reasonToReject, reasonForChanges: s.reasonForChanges, reasonToApprove: s.reasonToApprove, reviewDays: s.reviewDays };
}

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
