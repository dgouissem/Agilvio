import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { FROM_PARENT } from '../../items/parents.js';
import { APP_CONFIG } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { sameValue } from './changes.js';
import { identityTag, type ApprovedItem, type ToolSession } from './connector.js';
import { mappingForJob, parentNotSent, parentTicket, ticketType, ToolConnectors, typeGone, type ProjectMapping } from './connectors.js';
import { changedBySpec, covered } from './covered.js';
import { ToolDefectsService } from './defects.service.js';
import { isSynced, PLATFORM_FIELDS, SYNCED_STAGES, type PriorityMapping, type ProjectTypes, type SyncedStage } from './mapping.js';
import { ToolReleaseTagsService } from './release-tags.service.js';
import { ToolTasksService } from './tasks.service.js';
import { currentMapping, ofTool, projectTool, PROJECT_TOOLS, type ProjectTool } from './tools.js';

/** Parents first, so a child finds its parent's ticket (US-607). */
const STAGE_ORDER: Record<SyncedStage, number> = { epic: 0, feature: 1, user_story: 2 };

/**
 * F18.2 Sending approved items to the project's tool (first built for Azure
 * DevOps: US-604 to US-607). An approval queues a background job (decision
 * Q3: on approval); the job creates the ticket, or updates the one it made
 * before, with the approved content and the parent link of the platform chain.
 */
@Injectable()
export class ToolSendService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly connectors: ToolConnectors,
    private readonly tasks: ToolTasksService,
    private readonly defects: ToolDefectsService,
    private readonly releaseTags: ToolReleaseTagsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Called in the approval's own transaction (US-604): queues the send when
   * the stage goes to a tool and the project is mapped. Nothing is
   * queued, and the approval goes ahead, otherwise.
   */
  async onApproved(tx: Tx, ctx: TenantContext, item: { id: string; projectId: string; stage: string }, version: number) {
    // US-1105: an approved development plan sends its tasks.
    if (item.stage === 'development_preparation') return this.tasks.onApproved(tx, ctx, item, version);
    // US-1607: an approved release labels its items' tickets.
    if (item.stage === 'acceptance_release') return this.releaseTags.onApproved(tx, ctx, item, version);
    // US-2105: the tickets that show its requirements follow an approved specification.
    if (item.stage === 'functional_spec') return this.refresh(tx, ctx, item, version);
    if (!isSynced(item.stage)) return null;
    const mapping = await this.connectors.readyToSend(tx, item.projectId);
    if (!mapping || !ticketType(mapping, item.stage)) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: item.projectId,
      itemId: item.id,
      kind: 'push_item',
      dedupeKey: `push:${item.id}:v${version}`,
      payload: { version },
      createdById: ctx.userId,
    });
  }

  /** Writes the tickets again whose requirements or use cases the specification changed; items without a ticket get them when they are sent. */
  private async refresh(tx: Tx, ctx: TenantContext, spec: { id: string; projectId: string }, version: number) {
    const mapping = await this.connectors.readyToSend(tx, spec.projectId);
    if (!mapping) return null;
    const refs = await tx.externalReference.findMany({
      where: { itemId: { in: await changedBySpec(tx, spec, version) }, system: mapping.tool, externalProject: mapping.externalProjectId, sentVersion: { not: null } },
      select: { itemId: true },
    });
    for (const { itemId } of refs) {
      await enqueueSyncJob(tx, ctx.tenantId, {
        projectId: spec.projectId,
        itemId,
        kind: 'push_item',
        dedupeKey: `push:${itemId}:${spec.id}:v${version}`,
        payload: { refresh: true, specification: spec.id },
        createdById: ctx.userId,
      });
    }
    return { queued: refs.length };
  }

  /** The sync job handler for push_item: safe to run twice (US-611). */
  async push(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const { mapping, item, version, ref, shown, proposal } = await this.db.withTenant(ctx, async (tx) => {
      const mapping = await mappingForJob(tx, job.projectId);
      const item = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, projectId: true, code: true, title: true, stage: true } });
      const version = item && (await tx.itemVersion.findFirst({ where: { itemId: item.id, status: 'approved' }, orderBy: { number: 'desc' } }));
      const ref = item && (await tx.externalReference.findFirst({ where: { itemId: item.id, system: mapping.tool } }));
      const shown = item && version && isSynced(item.stage) ? await covered(tx, { ...item, stage: item.stage }, version.data) : undefined;
      const proposal = item && (await tx.toolProposal.findFirst({ where: { itemId: item.id, system: mapping.tool, status: 'open' }, select: { id: true } }));
      return { mapping, item, version, ref, shown, proposal };
    });
    if (!item || !isSynced(item.stage)) throw new SyncError('NO_ITEM', 'Items of this stage are not sent.', false);
    const typeMapping = (mapping.types as unknown as ProjectTypes)[item.stage];
    // The mapping changed: the stage is only a label there now.
    if (!typeMapping.type) return { skipped: 'label' };
    // Reopened and not approved again, or never approved: nothing to send.
    if (!version) return { skipped: 'not_approved' };
    // A ticket moved to another project of the tool is not followed: a new one is made in the mapped project.
    const sent = ref?.externalProject === mapping.externalProjectId ? ref : null;
    // Already there, unless the approved text is being put back (US-609).
    const refresh = Boolean(job.payload.refresh) && sent !== null && (sent.sentVersion ?? 0) >= version.number;
    if (!job.payload.restore && !refresh && sent && (sent.sentVersion ?? 0) >= version.number) {
      return { ticketId: sent.externalId, version: sent.sentVersion, upToDate: true };
    }

    // Someone's edit waits for the owner, whose choice sends the ticket again, with the new requirements.
    if (refresh && proposal) return { skipped: 'edited_in_tool' };

    const session = await this.connectors.open(ctx, mapping);
    if (refresh && (await this.edited(session, mapping, sent, typeMapping))) return { skipped: 'edited_in_tool' };
    const type = await session.type(typeMapping.type);
    if (!type) throw typeGone(mapping, typeMapping.type);

    const { parentId, parentLabel } = await this.parent(ctx, mapping, item.id, item.stage, version.data);
    const approved: ApprovedItem = {
      id: item.id,
      projectId: item.projectId,
      code: item.code,
      title: item.title,
      stage: item.stage,
      version: version.number,
      language: version.contentLanguage,
      tags: version.tags,
      data: (version.data ?? {}) as Record<string, unknown>,
      covered: shown,
    };
    // Found by its label: created before, but the platform did not record it (a stop mid-job).
    const ticketId = sent?.externalId ?? (await session.find(identityTag(item.id)));
    const result = await session.sendItem({
      item: approved,
      link: `${this.config.WEB_ORIGIN}/projects/${item.projectId}/items/${item.id}`,
      mapping: { ...typeMapping, type },
      priorities: mapping.priorities as PriorityMapping | null,
      parentId,
      parentLabel,
      ticketId,
    });
    const { ticket, skipped } = result;
    const created = !ticketId;

    const url = session.url(ticket.id);
    await this.db.withTenant(ctx, async (tx) => {
      const data = {
        externalId: ticket.id,
        url,
        ticketType: type,
        externalProject: mapping.externalProjectId,
        sentVersion: version.number,
        sentAt: new Date(),
        sentFields: result.sent as Prisma.InputJsonValue,
        // Our own change: the read-back does not take it for a person's edit.
        boardRev: ticket.rev,
        missing: false,
      };
      await tx.externalReference.upsert({
        where: { tenantId_itemId_system: { tenantId: ctx.tenantId, itemId: item.id, system: mapping.tool } },
        create: { tenantId: ctx.tenantId, projectId: item.projectId, itemId: item.id, system: mapping.tool, ...data },
        update: data,
      });
      // The approved content is in the tool again: an earlier edit there is replaced (it stays on record).
      await tx.toolProposal.updateMany({ where: { itemId: item.id, system: mapping.tool, status: 'open' }, data: { status: 'superseded' } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: created ? 'item.sent_to_tool' : 'item.updated_in_tool',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { tool: mapping.tool, code: item.code, version: version.number, ticketId: ticket.id, toolProject: mapping.externalProjectName },
      });
    });
    return { ticketId: ticket.id, version: version.number, created, url, ...(skipped.length ? { skippedFields: skipped } : {}) };
  }

  /** An edit in the tool that the read-back has not seen yet: it must become a proposal, not be written over. */
  private async edited(session: ToolSession, mapping: ProjectMapping, sent: { externalId: string; sentFields: unknown }, typeMapping: ProjectTypes[SyncedStage]) {
    const [ticket] = await session.read([sent.externalId], () => typeMapping);
    const connector = this.connectors.get(mapping.tool);
    const fields = (sent.sentFields ?? {}) as Record<string, unknown>;
    return Boolean(ticket && PLATFORM_FIELDS.some((f) => f in fields && f in ticket.values && !sameValue(connector, fields[f], ticket.values[f])));
  }

  /**
   * The parent's ticket. A parent approved but not sent yet is queued first
   * and this job waits for it; a parent with no approved version is left out
   * (the link is added when the child is next sent).
   */
  private async parent(ctx: TenantContext, mapping: ProjectMapping, itemId: string, stage: SyncedStage, data: unknown) {
    const rule = FROM_PARENT[stage];
    const parentId = rule && (data as Record<string, unknown> | null)?.[rule.field];
    if (typeof parentId !== 'string') return { parentId: null, parentLabel: null };
    const { ticket, parent } = await this.db.withTenant(ctx, async (tx) => ({
      ticket: await parentTicket(tx, ctx, mapping, parentId, { forChild: itemId }),
      parent: await tx.item.findFirst({ where: { id: parentId, projectId: mapping.projectId }, select: { code: true, stage: true } }),
    }));
    if (ticket === 'queued') throw parentNotSent();
    const asLabel = parent && isSynced(parent.stage) && !ticketType(mapping, parent.stage);
    return { parentId: ticket, parentLabel: asLabel ? parent.code : null };
  }

  // ----- US-605: where an item is in the project's tool -----

  async forItem(ctx: TenantContext, projectId: string, itemId: string) {
    await this.permissions.assertProject(ctx, projectId, 'view');
    return this.db.withTenant(ctx, async (tx) => {
      // An item of another project (or company) is "not found", not "not sent" (US-1311).
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { stage: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      const current = await projectTool(tx, projectId);
      const [refs, job, ready, proposals] = await Promise.all([
        tx.externalReference.findMany({
          where: { itemId, projectId, system: { in: [...PROJECT_TOOLS] } },
          orderBy: { createdAt: 'asc' },
          select: {
            system: true,
            externalId: true,
            url: true,
            ticketType: true,
            sentVersion: true,
            sentAt: true,
            // US-608: the tool's fields, apart from the platform status.
            boardState: true,
            boardSprint: true,
            boardAssignee: true,
            boardEffort: true,
            boardRemainingWork: true,
            boardChangedAt: true,
            readAt: true,
            missing: true,
          },
        }),
        tx.syncJob.findFirst({ where: { itemId, projectId, kind: 'push_item' }, orderBy: { createdAt: 'desc' }, select: { status: true, errorCode: true, createdAt: true } }),
        this.connectors.readyToSend(tx, projectId),
        // US-609: an edit made in the tool, waiting for the owner.
        tx.toolProposal.findMany({
          where: { itemId, projectId, status: 'open' },
          select: { system: true, id: true, ticketId: true, changedBy: true, changedAt: true, approvedVersion: true, fields: true, createdAt: true },
        }),
      ]);
      const reference = ofTool(refs, current)[0] ?? null;
      /** The tool the shown tickets are in: an earlier one of the project until the current one has some. */
      const toolOf = (rows: { system: string }[] = []) => (rows[0]?.system ?? reference?.system ?? current) as ProjectTool | null;
      const base = {
        tool: toolOf(),
        mapped: Boolean(ready),
        /** The project's mapping makes this stage a label on its children's tickets: it gets none of its own. */
        asLabel: Boolean(ready) && (ready?.types as ProjectTypes | undefined)?.[item.stage as SyncedStage]?.type === null,
        reference,
        lastSend: job,
        proposal: proposals.find((p) => p.system === reference?.system) ?? null,
        tasks: null,
        lastTasksSend: null,
        tasksPlan: null,
      };
      // US-1106: a development plan's tasks on the board.
      if (item.stage === 'development_preparation') {
        const [tasks, lastTasksSend] = await Promise.all([
          this.tasks.forPlan(tx, projectId, itemId),
          tx.syncJob.findFirst({ where: { itemId, projectId, kind: 'push_tasks' }, orderBy: { createdAt: 'desc' }, select: { status: true, errorCode: true, createdAt: true } }),
        ]);
        return { ...base, tool: toolOf(tasks), tasks, lastTasksSend };
      }
      // US-1406: an implementation record shows its plan's tasks as the board has them; the tool stays in charge of them.
      if (item.stage === 'implementation') {
        const version = await tx.itemVersion.findFirst({ where: { itemId }, orderBy: { number: 'desc' }, select: { data: true } });
        const planId = (version?.data as Record<string, unknown> | null)?.plan;
        const plan = typeof planId === 'string' ? await tx.item.findFirst({ where: { id: planId, projectId, stage: 'development_preparation' }, select: { id: true, code: true } }) : null;
        if (plan) {
          const tasks = await this.tasks.forPlan(tx, projectId, plan.id);
          return { ...base, tool: toolOf(tasks), tasks, tasksPlan: plan };
        }
      }
      // US-1505 and US-1506: a test run's defects as bugs on the board.
      if (item.stage === 'qa_validation') {
        const [defects, lastDefectsSend] = await Promise.all([
          this.defects.forRun(tx, projectId, itemId),
          tx.syncJob.findFirst({ where: { itemId, projectId, kind: 'push_defects' }, orderBy: { createdAt: 'desc' }, select: { status: true, errorCode: true, createdAt: true } }),
        ]);
        return { ...base, tool: toolOf(defects), defects, lastDefectsSend };
      }
      return base;
    });
  }

  // ----- US-607: send the already-approved items in one go -----

  async backfillPreview(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, (tx) => this.plan(tx, projectId));
  }

  async backfill(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const plan = await this.plan(tx, projectId);
      const start = Date.now();
      let queued = 0;
      for (const row of plan.items) {
        if (row.action !== 'create' && row.action !== 'update') continue;
        const r = await enqueueSyncJob(tx, ctx.tenantId, {
          projectId,
          itemId: row.id,
          kind: 'push_item',
          dedupeKey: `push:${row.id}:v${row.version}`,
          payload: { version: row.version, backfill: true },
          createdById: ctx.userId,
          // Epics first, then Features, then stories.
          runAt: new Date(start + STAGE_ORDER[row.stage] * 1000),
        });
        if (r.created) queued++;
      }
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'project.tool_backfill',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { tool: plan.tool, queued, create: plan.counts.create, update: plan.counts.update, upToDate: plan.counts.up_to_date, waiting: plan.counts.waiting },
      });
      return { queued, counts: plan.counts };
    });
  }

  /** What a backfill would do, item by item; already sent and waiting items are left alone. */
  private async plan(tx: Tx, projectId: string) {
    const mapping = await currentMapping(tx, projectId);
    if (!mapping) throw new ConflictException({ code: 'MAPPING_REQUIRED' });
    if (mapping.connection.status !== 'active') throw new ConflictException({ code: 'NOT_CONNECTED' });
    const items = await tx.item.findMany({
      where: { projectId, stage: { in: SYNCED_STAGES.filter((s) => ticketType(mapping, s)) }, versions: { some: { status: 'approved' } } },
      select: {
        id: true,
        code: true,
        title: true,
        stage: true,
        versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { number: true } },
        externalReferences: { where: { system: mapping.tool }, select: { externalId: true, url: true, sentVersion: true, externalProject: true } },
        syncJobs: { where: { kind: 'push_item', status: { in: ['queued', 'running'] } }, select: { id: true }, take: 1 },
      },
    });
    const rows = items
      .map((i) => {
        const version = i.versions[0]!.number;
        const ref = i.externalReferences[0];
        const sent = ref && ref.externalProject === mapping.externalProjectId ? ref : null;
        const action: 'create' | 'update' | 'up_to_date' | 'waiting' = i.syncJobs.length
          ? 'waiting'
          : !sent
            ? 'create'
            : (sent.sentVersion ?? 0) >= version
              ? 'up_to_date'
              : 'update';
        return { id: i.id, code: i.code, title: i.title, stage: i.stage as SyncedStage, version, action, ticketId: sent?.externalId ?? null, url: sent?.url ?? null };
      })
      .sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || a.code.localeCompare(b.code));
    const counts = { create: 0, update: 0, up_to_date: 0, waiting: 0 };
    for (const r of rows) counts[r.action]++;
    return { tool: mapping.tool, externalProjectName: mapping.externalProjectName, counts, items: rows };
  }
}
