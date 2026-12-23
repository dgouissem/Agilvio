import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { STAGES, type Stage } from '../access/permissions.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { latestForm } from '../forms/registry.js';
import { DEFAULT_SETTINGS, isDefaultStage } from './default-template.js';
import { resolveApprovers, type Member, type Resolution } from './resolve.js';

const STEP_FIELDS = {
  stage: true,
  position: true,
  role: true,
  userId: true,
  everyone: true,
  minCount: true,
  afterPrevious: true,
  standInRole: true,
  standInUserId: true,
} as const;

/**
 * The approval rules in force and who they ask (Epic 3, F3.1). Each company
 * has its own rule sets; the latest published one applies to new submissions,
 * and a version in review keeps the one it was submitted under.
 */
@Injectable()
export class ApprovalsService {
  constructor(private readonly db: TenantDb) {}

  /** The company's rules in force, for admins and the screens. */
  current(ctx: TenantContext) {
    return this.db.withTenant(ctx, (tx) => this.ruleSet(tx));
  }

  /** The published rule set: the latest one, or the given version. */
  async ruleSet(tx: Tx, version?: number) {
    const set = await this.findSet(tx, { status: 'published', ...(version ? { version } : {}) });
    // Every company is created with one (US-302); a missing set is a setup fault.
    if (!set) throw new ConflictException({ code: 'NO_APPROVAL_RULES' });
    return set;
  }

  /**
   * One rule set with all its stages, each marked Default or Customised
   * (US-306), and the names of the people it mentions. A stage the set
   * has no rules for (published before that stage existed, US-1302) is
   * marked missing: it shows with no steps.
   */
  async findSet(tx: Tx, where: Prisma.ApprovalRuleSetWhereInput) {
    const set = await tx.approvalRuleSet.findFirst({
      where,
      orderBy: { version: 'desc' },
      include: {
        stages: { select: { stage: true, reasonToReject: true, reasonForChanges: true, reasonToApprove: true, reviewDays: true } },
        steps: { select: STEP_FIELDS, orderBy: [{ stage: 'asc' }, { position: 'asc' }] },
      },
    });
    if (!set) return null;
    const ids = [set.publishedById, set.createdById, ...set.steps.flatMap((s) => [s.userId, s.standInUserId])].filter((id): id is string => !!id);
    const users = ids.length ? await tx.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, displayName: true } }) : [];
    return {
      id: set.id,
      version: set.version,
      status: set.status,
      note: set.note,
      publishedAt: set.publishedAt,
      publishedById: set.publishedById,
      createdAt: set.createdAt,
      people: Object.fromEntries(users.map((u) => [u.id, u.displayName])) as Record<string, string>,
      stages: STAGES.map((stage) => {
        const found = set.stages.find((s) => s.stage === stage);
        const settings = found ?? { ...DEFAULT_SETTINGS, stage };
        const steps = set.steps.filter((s) => s.stage === stage);
        return { ...settings, stage, steps, missing: !found, isDefault: !!found && isDefaultStage(stage, { ...settings, steps }) };
      }),
      missingStages: STAGES.filter((stage) => !set.stages.some((s) => s.stage === stage)),
    };
  }

  /** Active members of a project with their roles. */
  async members(tx: Tx, projectId: string): Promise<Member[]> {
    const rows = await tx.projectMembership.findMany({
      where: { projectId, membership: { status: 'active' } },
      select: { userId: true, roles: true, membership: { select: { user: { select: { displayName: true } } } } },
    });
    return rows.map((r) => ({ userId: r.userId, roles: r.roles, displayName: r.membership.user.displayName }));
  }

  /** Who would be asked to approve a version written by these authors. */
  async resolve(tx: Tx, projectId: string, stage: Stage, authorIds: string[], version?: number) {
    const rules = await this.ruleSet(tx, version);
    const steps = rules.stages.find((s) => s.stage === stage)?.steps ?? [];
    return { ruleSetVersion: rules.version, ...resolveApprovers(steps, await this.members(tx, projectId), authorIds) };
  }

  /**
   * Stages this project can't get approved at all, whoever writes the item
   * (decision 3: flagged early on the project page).
   */
  async projectCheck(ctx: TenantContext, projectId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const project = await tx.project.findFirst({ where: { id: projectId }, select: { id: true } });
      if (!project) throw new NotFoundException({ code: 'NOT_FOUND' });
      const rules = await this.ruleSet(tx);
      const members = await this.members(tx, projectId);
      return {
        ruleSetVersion: rules.version,
        // Stages with no rules yet are listed apart (US-1302), not as problems.
        missingStages: rules.missingStages,
        // Only stages people can create items in: a stage's form comes with its Feature.
        stages: rules.stages
          .filter((s) => !s.missing && latestForm(s.stage))
          .map((s) => ({ stage: s.stage, problems: resolveApprovers(s.steps, members, []).problems }))
          .filter((s) => s.problems.length),
      };
    });
  }

  /** The people to ask about a blocked Submit: the project's admins. */
  async whoToAsk(tx: Tx, projectId: string) {
    const admins = await tx.projectMembership.findMany({
      where: { projectId, projectAdmin: true, membership: { status: 'active' } },
      select: { membership: { select: { user: { select: { displayName: true } } } } },
    });
    return admins.map((a) => a.membership.user.displayName);
  }

  /** The people who can publish approval rules: the company's tenant admins. */
  async tenantAdmins(tx: Tx) {
    const admins = await tx.tenantMembership.findMany({
      where: { tenantAdmin: true, status: 'active' },
      select: { user: { select: { displayName: true } } },
    });
    return admins.map((a) => a.user.displayName);
  }

  /** US-305: refuses Submit when a step can't find an eligible approver. */
  async assertSatisfiable(tx: Tx, projectId: string, stage: Stage, authorIds: string[]): Promise<Resolution & { ruleSetVersion: number }> {
    const rules = await this.ruleSet(tx);
    if (rules.missingStages.includes(stage)) {
      // US-1302: the company's rules in force predate this stage.
      throw new ConflictException({ code: 'APPROVAL_RULES_MISSING_STAGE', stage, askNames: await this.tenantAdmins(tx) });
    }
    const resolution = await this.resolve(tx, projectId, stage, authorIds);
    if (resolution.problems.length) {
      throw new ConflictException({
        code: 'NO_ELIGIBLE_APPROVER',
        stage,
        problems: resolution.problems,
        askNames: await this.whoToAsk(tx, projectId),
      });
    }
    return resolution;
  }
}
