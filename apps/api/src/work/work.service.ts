import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { STAGES, type Stage } from '../access/permissions.js';
import type { TenantContext } from '../common/request-context.js';
import type { AppConfig } from '../config.js';
import { APP_CONFIG } from '../tokens.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { missingRequired } from '../forms/checks.js';
import { formVersion, latestForm } from '../forms/registry.js';
import { ItemsService } from '../items/items.service.js';
import { EDITABLE } from '../items/moves.js';
import { approvedDesignData, storiesWithoutDesign } from '../trace/designs.js';
import { criteriaWithoutCase, requirementsWithoutComponent } from '../trace/gaps.js';
import { bySeverity, defectsPerFeature, openDefects } from '../trace/defects.js';
import { casesWithoutResult, featuresInNoRelease, storiesWithoutImplementation } from '../trace/delivery.js';
import { ToolConnectors } from '../integrations/project-tools/connectors.js';
import { currentMapping, ofTool, PROJECT_TOOLS, projectTool, type ProjectTool } from '../integrations/project-tools/tools.js';

/** The 12 lifecycle stages (spec v0.8, 4.1); release 3 adds stages 6 to 9 to STAGES. */
export const LIFECYCLE = STAGES;

const STATUSES = ['not_started', 'draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'superseded'] as const;

const searchInput = z.object({
  q: z.string().trim().max(120).optional(),
  projectId: z.uuid().optional(),
  stage: z.enum(STAGES).optional(),
  status: z.enum(STATUSES).optional(),
  ownerId: z.uuid().optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  blocked: z.stringbool().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const SUMMARY = {
  id: true,
  projectId: true,
  stage: true,
  code: true,
  title: true,
  status: true,
  ownerId: true,
  blockedReason: true,
  updatedAt: true,
} as const;

/**
 * Where a project stands and what waits for me (Epic 4, F4.2): the project
 * dashboard (US-408), the 12-stage navigator (US-409), My work (US-410) and
 * search (US-411). Everything is counted from the items themselves.
 */
@Injectable()
export class WorkService {
  constructor(
    private readonly db: TenantDb,
    private readonly items: ItemsService,
    private readonly connectors: ToolConnectors,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async dashboard(ctx: TenantContext, projectId: string) {
    await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const items = await tx.item.findMany({
        where: { projectId },
        select: {
          ...SUMMARY,
          blockedAt: true,
          versions: { orderBy: { number: 'desc' }, take: 1, select: { formKey: true, formVersion: true, data: true } },
        },
      });
      const names = await this.names(tx, [...items.map((i) => i.ownerId)]);
      // US-605: each item's ticket in the project's tool, to jump across; an earlier tool's while it has none there (US-1807).
      const tool = await projectTool(tx, projectId);
      const allRefs = await tx.externalReference.findMany({ where: { projectId, system: { in: [...PROJECT_TOOLS] } }, orderBy: { createdAt: 'asc' }, select: { system: true, itemId: true, externalId: true, url: true, boardState: true, boardSprint: true, boardAssignee: true } });
      const refs = ofTool(allRefs, tool);
      const failedSends = await tx.syncJob.count({ where: { projectId, status: 'failed' } });
      const tickets = new Map([...allRefs, ...refs].map((r) => [r.itemId, { tool: r.system as ProjectTool, id: r.externalId, url: r.url, state: r.boardState, sprint: r.boardSprint, assignee: r.boardAssignee }]));
      // US-801: the GitHub file of each item, its code, and the health of both connections.
      const files = await tx.externalReference.findMany({ where: { projectId, system: 'github' }, select: { itemId: true, url: true, ghPullUrl: true, ghPullState: true } });
      const gitHub = new Map(files.map((f) => [f.itemId, { url: f.url }]));
      const connections = await this.connections(tx, projectId, refs.length, files);
      // US-608: real progress on the board, by the tool's state.
      const boardStates: Record<string, number> = {};
      for (const r of refs) if (r.boardState) boardStates[r.boardState] = (boardStates[r.boardState] ?? 0) + 1;
      const row = (i: { id: string; projectId: string; code: string; title: string; stage: string; status: string; ownerId: string }) => ({
        ...this.summary(i, names),
        ticket: tickets.get(i.id) ?? null,
        gitHub: gitHub.get(i.id) ?? null,
      });

      const navigator = LIFECYCLE.map((stage, index) => {
        const here = items.filter((i) => i.stage === stage);
        // A stage whose form is not built yet shows as coming later.
        if (!latestForm(stage)) return { stage, number: index + 1, later: true as const };
        const byStatus = Object.fromEntries(STATUSES.map((s) => [s, here.filter((i) => i.status === s).length]));
        // Filled in: every required field has a value; approval is counted apart.
        const filledIn = here.filter((i) => {
          const v = i.versions[0];
          const form = v && formVersion(v.formKey, v.formVersion);
          return !!form && missingRequired(form, (v.data ?? {}) as Record<string, unknown>).length === 0;
        }).length;
        const live = here.filter((i) => i.status !== 'superseded' && i.status !== 'rejected');
        return {
          stage,
          number: index + 1,
          later: false as const,
          total: here.length,
          byStatus,
          filledIn,
          approved: byStatus.approved,
          blocked: here.filter((i) => i.blockedReason).length,
          /** Every live item of the stage is approved. */
          done: live.length > 0 && live.every((i) => i.status === 'approved'),
        };
      });

      const blocked = items
        .filter((i) => i.blockedReason)
        .sort((a, b) => (a.blockedAt?.getTime() ?? 0) - (b.blockedAt?.getTime() ?? 0))
        .map((i) => ({ ...row(i), reason: i.blockedReason, since: i.blockedAt }));

      const ids = items.map((i) => i.id);
      const byId = new Map(items.map((i) => [i.id, i]));
      const overdueRows = ids.length
        ? await tx.review.findMany({
            where: { itemId: { in: ids }, status: 'pending', dueAt: { lt: new Date() } },
            orderBy: { dueAt: 'asc' },
            take: 50,
          })
        : [];
      const reviewers = await this.names(tx, overdueRows.map((r) => r.userId));
      const overdueReviews = overdueRows.map((r) => ({
        item: row(byId.get(r.itemId)!),
        reviewerName: reviewers.get(r.userId) ?? null,
        kind: r.kind,
        dueAt: r.dueAt,
      }));

      const history = ids.length
        ? await tx.itemHistory.findMany({ where: { itemId: { in: ids } }, orderBy: { createdAt: 'desc' }, take: 15 })
        : [];
      const actors = await this.names(tx, history.map((h) => h.actorId));
      const recent = history.map((h) => ({
        item: row(byId.get(h.itemId)!),
        action: h.action,
        versionNumber: h.versionNumber,
        toStatus: h.toStatus,
        actorName: actors.get(h.actorId) ?? null,
        at: h.createdAt,
      }));

      // US-906: approved stories that no approved design covers yet.
      const withoutDesign = storiesWithoutDesign(
        items.filter((i) => i.stage === 'user_story').map((i) => ({ ...i, data: (i.versions[0]?.data ?? {}) as Record<string, unknown> })),
        await approvedDesignData(tx, projectId),
      );
      const storiesWithoutDesignRows = withoutDesign.slice(0, 50).map((s) => ({
        ...row(byId.get(s.id)!),
        feature: s.featureId && byId.get(s.featureId) ? { id: s.featureId, code: byId.get(s.featureId)!.code } : null,
      }));

      // US-1304: acceptance criteria no test case checks, requirements no component covers.
      const live = items.map((i) => ({ ...i, data: (i.versions[0]?.data ?? {}) as Record<string, unknown> }));
      const uncheckedCriteria = await criteriaWithoutCase(tx, projectId, live);
      const uncoveredRequirements = await requirementsWithoutComponent(tx, projectId, live);
      const criteriaWithoutCaseRows = uncheckedCriteria.slice(0, 50).map((c) => ({ story: row(byId.get(c.storyId)!), ref: c.ref, text: c.text }));
      const requirementsWithoutComponentRows = uncoveredRequirements.slice(0, 50).map((r) => ({ spec: row(byId.get(r.specId)!), ref: r.ref, text: r.text }));

      // US-1507: open defects of the test runs, per Feature, critical first.
      const defects = await openDefects(tx, live);
      const defectFeatures = defectsPerFeature(defects)
        .filter((f) => byId.has(f.featureId))
        .slice(0, 50)
        .map(({ featureId, ...counts }) => ({ feature: row(byId.get(featureId)!), ...counts }));

      // US-1607: the latest approved releases and how many items each covers.
      const releaseRows = await tx.itemRelease.groupBy({ by: ['releaseId', 'releaseName', 'releasedAt'], where: { projectId }, _count: { itemId: true }, orderBy: { releasedAt: 'desc' }, take: 10 });
      const releases = releaseRows
        .filter((r) => byId.has(r.releaseId))
        .map((r) => ({ release: row(byId.get(r.releaseId)!), name: r.releaseName, releasedAt: r.releasedAt, items: r._count.itemId }));

      // US-1703 / US-1704: Features released or not, stories not built, cases without a result.
      const releasedIds = new Set((await tx.itemRelease.findMany({ where: { projectId }, select: { itemId: true }, distinct: ['itemId'] })).map((r) => r.itemId));
      const notReleased = featuresInNoRelease(live, releasedIds);
      const notBuilt = storiesWithoutImplementation(live);
      const noResult = casesWithoutResult(live);
      const approvedFeatures = items.filter((i) => i.stage === 'feature' && i.status === 'approved').length;

      return {
        totals: {
          items: items.length,
          approved: items.filter((i) => i.status === 'approved').length,
          inReview: items.filter((i) => i.status === 'in_review').length,
          blocked: blocked.length,
          overdueReviews: overdueReviews.length,
          inTool: refs.length,
          syncFailures: failedSends,
          storiesWithoutDesign: withoutDesign.length,
          criteriaWithoutCase: uncheckedCriteria.length,
          requirementsWithoutComponent: uncoveredRequirements.length,
          openDefects: bySeverity(defects),
          featuresReleased: approvedFeatures - notReleased.length,
          featuresInNoRelease: notReleased.length,
          storiesWithoutImplementation: notBuilt.length,
          casesWithoutResult: noResult.length,
        },
        navigator,
        boardStates,
        connections,
        blocked,
        overdueReviews,
        storiesWithoutDesign: storiesWithoutDesignRows,
        criteriaWithoutCase: criteriaWithoutCaseRows,
        requirementsWithoutComponent: requirementsWithoutComponentRows,
        openDefects: defectFeatures,
        releases,
        featuresInNoRelease: notReleased.slice(0, 50).map((f) => row(byId.get(f.id)!)),
        storiesWithoutImplementation: notBuilt.slice(0, 50).map((s) => ({ ...row(byId.get(s.id)!), feature: s.featureId && byId.get(s.featureId) ? { id: s.featureId, code: byId.get(s.featureId)!.code } : null })),
        casesWithoutResult: noResult.slice(0, 50).map((c) => ({ run: row(byId.get(c.runId)!), caseId: c.caseId, title: c.title })),
        recent,
      };
    });
  }

  /**
   * My work (US-410): drafts I own or help write, reviews waiting for me and
   * unread mentions, in this company, soonest due first.
   */
  async myWork(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const projectIds = await this.myProjects(tx, ctx);
      const drafts = await tx.item.findMany({
        where: {
          projectId: { in: projectIds },
          status: { in: [...EDITABLE] },
          OR: [{ ownerId: ctx.userId }, { versions: { some: { contributorIds: { has: ctx.userId }, status: { in: [...EDITABLE] } } } }],
        },
        select: { ...SUMMARY, project: { select: { name: true } }, versions: { orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      });

      const reviewRows = await tx.review.findMany({
        where: { userId: ctx.userId, status: 'pending' },
        orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { askedAt: 'asc' }],
        take: 100,
      });
      const mentionRows = await tx.notification.findMany({
        where: { userId: ctx.userId, kind: 'mention', readAt: null },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      const referenced = await tx.item.findMany({
        where: { projectId: { in: projectIds }, id: { in: [...new Set([...reviewRows.map((r) => r.itemId), ...mentionRows.flatMap((m) => (m.itemId ? [m.itemId] : []))])] } },
        select: { ...SUMMARY, project: { select: { name: true } } },
      });
      const byId = new Map(referenced.map((i) => [i.id, i]));
      const actors = await this.names(tx, mentionRows.map((m) => m.actorId));
      const now = Date.now();
      const item = (i: { id: string; projectId: string; code: string; title: string; stage: string; status: string; project: { name: string } }) => ({
        id: i.id,
        projectId: i.projectId,
        projectName: i.project.name,
        code: i.code,
        title: i.title,
        stage: i.stage,
        status: i.status,
      });

      const entries = [
        ...reviewRows
          .filter((r) => byId.has(r.itemId))
          .map((r) => ({
            type: r.kind === 'approver' ? ('approve' as const) : ('review' as const),
            item: item(byId.get(r.itemId)!),
            dueAt: r.dueAt,
            overdue: !!r.dueAt && r.dueAt.getTime() < now,
            at: r.askedAt,
          })),
        ...drafts.map((d) => {
          // A draft is due by the target date its form names, when it has one.
          const data = (d.versions[0]?.data ?? {}) as Record<string, unknown>;
          const due = typeof data.target_date === 'string' ? new Date(data.target_date) : null;
          return {
            type: d.status === 'changes_requested' ? ('rework' as const) : ('draft' as const),
            item: item(d),
            dueAt: due,
            overdue: !!due && due.getTime() < now,
            at: d.updatedAt,
          };
        }),
        ...mentionRows
          .filter((m) => m.itemId && byId.has(m.itemId))
          .map((m) => ({
            type: 'mention' as const,
            item: item(byId.get(m.itemId!)!),
            dueAt: null,
            overdue: false,
            at: m.createdAt,
            notificationId: m.id,
            commentId: m.commentId,
            actorName: actors.get(m.actorId) ?? null,
          })),
      ];
      // Sorted by due date (US-410); undated work after, newest first.
      return entries.sort((a, b) => {
        if (a.dueAt && b.dueAt) return a.dueAt.getTime() - b.dueAt.getTime();
        if (a.dueAt || b.dueAt) return a.dueAt ? -1 : 1;
        return (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0);
      });
    });
  }

  /**
   * Search (US-411): items of the projects I belong to in this company,
   * filtered on the server and returned a page at a time.
   */
  async search(ctx: TenantContext, raw: unknown) {
    const input = parse(searchInput, raw);
    return this.db.withTenant(ctx, async (tx) => {
      const mine = await this.myProjects(tx, ctx);
      const projectIds = input.projectId ? mine.filter((p) => p === input.projectId) : mine;
      const where = {
        projectId: { in: projectIds },
        ...(input.stage ? { stage: input.stage } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.ownerId ? { ownerId: input.ownerId } : {}),
        ...(input.blocked !== undefined ? { blockedReason: input.blocked ? { not: null } : null } : {}),
        ...(input.tag ? { versions: { some: { tags: { has: input.tag } } } } : {}),
        ...(input.q
          ? { OR: [{ title: { contains: input.q, mode: 'insensitive' as const } }, { code: { contains: input.q, mode: 'insensitive' as const } }] }
          : {}),
      };
      const [total, rows] = await Promise.all([
        tx.item.count({ where }),
        tx.item.findMany({
          where,
          select: { ...SUMMARY, project: { select: { name: true } } },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
      ]);
      const names = await this.names(tx, rows.map((r) => r.ownerId));
      return {
        total,
        page: input.page,
        pageSize: input.pageSize,
        items: rows.map((r) => ({ ...this.summary(r, names), projectName: r.project.name, blockedReason: r.blockedReason, updatedAt: r.updatedAt })),
      };
    });
  }

  /** Projects whose items I may read: those I am a member of, or all of them on support access. */
  private async myProjects(tx: Tx, ctx: TenantContext) {
    if (ctx.supportGrantId) return (await tx.project.findMany({ select: { id: true } })).map((p) => p.id);
    const rows = await tx.projectMembership.findMany({
      where: { userId: ctx.userId, membership: { status: 'active' } },
      select: { projectId: true },
    });
    return rows.map((r) => r.projectId);
  }

  private summary(i: { id: string; projectId: string; code: string; title: string; stage: string; status: string; ownerId: string }, names: Map<string, string>) {
    return { id: i.id, projectId: i.projectId, code: i.code, title: i.title, stage: i.stage, status: i.status, ownerName: names.get(i.ownerId) ?? null };
  }

  /**
   * US-801: where the project's work lives outside the platform and whether
   * the syncs are healthy: the tool's project, the GitHub repository,
   * linked code, and the sync jobs (failed ones, waiting ones, last success).
   */
  private async connections(tx: Tx, projectId: string, inTool: number, files: { ghPullUrl: string | null; ghPullState: string | null }[]) {
    const [mapping, ghMapping, codeLinks, jobs, lastOk, lastRead] = await Promise.all([
      currentMapping(tx, projectId),
      tx.gitHubProjectMapping.findFirst({ where: { projectId }, select: { repositoryFullName: true, branch: true, folder: true, codeScannedAt: true, connection: { select: { status: true } } } }),
      tx.codeLink.groupBy({ by: ['kind', 'state'], where: { projectId, dismissedAt: null }, _count: { _all: true } }),
      tx.syncJob.groupBy({ by: ['status'], where: { projectId, status: { in: ['queued', 'running', 'failed'] } }, _count: { _all: true } }),
      tx.syncJob.findFirst({ where: { projectId, status: 'succeeded' }, orderBy: { finishedAt: 'desc' }, select: { finishedAt: true } }),
      tx.externalReference.findFirst({ where: { projectId, system: { in: [...PROJECT_TOOLS] }, readAt: { not: null } }, orderBy: { readAt: 'desc' }, select: { readAt: true } }),
    ]);
    const count = (kind: string, state: string) => codeLinks.find((c) => c.kind === kind && c.state === state)?._count._all ?? 0;
    const jobsIn = (status: string) => jobs.find((j) => j.status === status)?._count._all ?? 0;
    const web = this.config.GITHUB_WEB_URL.replace(/\/$/, '');
    return {
      projectTool: mapping
        ? {
            tool: mapping.tool,
            connected: mapping.connection.status === 'active',
            project: mapping.externalProjectName,
            url: this.connectors.has(mapping.tool) ? this.connectors.get(mapping.tool).projectUrl(mapping.connection.settings, { id: mapping.externalProjectId, name: mapping.externalProjectName }) : null,
            items: inTool,
            lastReadAt: lastRead?.readAt ?? null,
          }
        : null,
      gitHub: ghMapping
        ? {
            connected: ghMapping.connection.status === 'active',
            repository: ghMapping.repositoryFullName,
            url: `${web}/${ghMapping.repositoryFullName}/tree/${ghMapping.branch.split('/').map(encodeURIComponent).join('/')}/${ghMapping.folder}`,
            published: files.length,
            openPublishPulls: files.filter((f) => f.ghPullUrl && f.ghPullState === 'open').length,
            pulls: { open: count('pull', 'open'), merged: count('pull', 'merged'), closed: count('pull', 'closed') },
            branches: count('branch', 'active'),
            codeScannedAt: ghMapping.codeScannedAt,
          }
        : null,
      sync: { failed: jobsIn('failed'), waiting: jobsIn('queued') + jobsIn('running'), lastSucceededAt: lastOk?.finishedAt ?? null },
    };
  }

  private async names(tx: Tx, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map<string, string>();
    const users = await tx.user.findMany({ where: { id: { in: unique } }, select: { id: true, displayName: true } });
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
