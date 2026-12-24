import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { FROM_PARENT } from '../../items/parents.js';
import { ADO_CLIENT, APP_CONFIG } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { PARENT_LINK, workItemApiUrl, workItemUrl, type AdoClient, type AdoWorkItem, type PatchOp } from './ado-client.js';
import { AzureDevOpsService } from './azure-devops.service.js';
import { fieldOps, identityTag, platformValues, type ApprovedItem } from './content.js';
import { SYNCED_STAGES, type ProjectTypes, type SyncedStage } from './model.js';
import { AdoTasksService } from './tasks.service.js';
import { AdoDefectsService } from './defects.service.js';
import { AdoReleaseTagsService } from './release-tags.service.js';
import { mappingInUse } from '../project-tools/tools.js';

const SYSTEM = 'azure_devops';
const isSynced = (stage: string): stage is SyncedStage => (SYNCED_STAGES as readonly string[]).includes(stage);
/** Parents first, so a child finds its parent's work item (US-607). */
const STAGE_ORDER: Record<SyncedStage, number> = { epic: 0, feature: 1, user_story: 2 };

/**
 * F6.2 Sending approved items to Azure DevOps (US-604 to US-607). An
 * approval queues a background job (decision Q3: on approval); the job
 * creates the work item, or updates the one it made before, with the
 * approved content and the parent link of the platform chain.
 */
@Injectable()
export class AdoSendService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly connection: AzureDevOpsService,
    private readonly tasks: AdoTasksService,
    private readonly defects: AdoDefectsService,
    private readonly releaseTags: AdoReleaseTagsService,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Called in the approval's own transaction (US-604): queues the send when
   * the stage goes to Azure DevOps and the project is mapped. Nothing is
   * queued, and the approval goes ahead, otherwise.
   */
  async onApproved(tx: Tx, ctx: TenantContext, item: { id: string; projectId: string; stage: string }, version: number) {
    // US-1105: an approved development plan sends its tasks.
    if (item.stage === 'development_preparation') return this.tasks.onApproved(tx, ctx, item, version);
    // US-1607: an approved release tags its items' work items.
    if (item.stage === 'acceptance_release') return this.releaseTags.onApproved(tx, ctx, item, version);
    if (!isSynced(item.stage)) return null;
    if (!(await this.ready(tx, item.projectId))) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: item.projectId,
      itemId: item.id,
      kind: 'push_item',
      dedupeKey: `push:${item.id}:v${version}`,
      payload: { version },
      createdById: ctx.userId,
    });
  }

  /** The project is mapped to a connected organisation. */
  private async ready(tx: Tx, projectId: string) {
    const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(projectId, SYSTEM), select: { connection: { select: { status: true } } } });
    return mapping?.connection.status === 'active';
  }

  /** The sync job handler for push_item: safe to run twice (US-611). */
  async push(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const loaded = await this.db.withTenant(ctx, async (tx) => {
      const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(job.projectId, SYSTEM) });
      const item = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, projectId: true, code: true, title: true, stage: true } });
      const version = item && (await tx.itemVersion.findFirst({ where: { itemId: item.id, status: 'approved' }, orderBy: { number: 'desc' } }));
      const ref = item && (await tx.externalReference.findFirst({ where: { itemId: item.id, system: SYSTEM } }));
      return { mapping, item, version, ref };
    });
    const { mapping, item, version } = loaded;
    if (!mapping) throw new SyncError('NOT_MAPPED', 'The project is not mapped to an Azure DevOps project.', false);
    if (!item || !isSynced(item.stage)) throw new SyncError('NO_ITEM', 'The item does not go to Azure DevOps.', false);
    // Reopened and not approved again, or never approved: nothing to send.
    if (!version) return { skipped: 'not_approved' };
    let ref = loaded.ref;
    // Already there, unless the approved text is being put back (US-609).
    if (!job.payload.restore && ref && ref.externalProject === mapping.adoProjectId && (ref.sentVersion ?? 0) >= version.number) {
      return { workItemId: Number(ref.externalId), version: ref.sentVersion, upToDate: true };
    }

    const { target } = await this.connection.target(ctx);
    const types = mapping.types as unknown as ProjectTypes;
    const typeMapping = types[item.stage];
    const available = (await this.ado.workItemTypes(target, mapping.adoProjectId)).find((t) => t.name.toLowerCase() === typeMapping.type.toLowerCase());
    if (!available) throw new SyncError('MAPPING_INVALID', `Azure DevOps has no work item type "${typeMapping.type}" in ${mapping.adoProjectName}.`, false);

    const parent = await this.parentWorkItem(ctx, job, item.stage, version.data);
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
    };
    const values = platformValues(approved, `${this.config.WEB_ORIGIN}/projects/${item.projectId}/items/${item.id}`);
    const fields = available.fields.map((f) => f.referenceName);

    // A work item moved to another Azure DevOps project is not followed: a new one is made there.
    if (ref && ref.externalProject !== mapping.adoProjectId) ref = null;
    let existingId = ref ? Number(ref.externalId) : null;
    if (!existingId) {
      // Created before, but the platform did not record it (a stop mid-job).
      const found = await this.ado.findByTag(target, mapping.adoProjectId, identityTag(item.id));
      existingId = found.length ? Math.min(...found) : null;
    }

    let workItem: AdoWorkItem;
    let created = false;
    let skipped: string[];
    let sent: Record<string, unknown>;
    if (existingId) {
      const current = await this.ado.getWorkItem(target, existingId);
      const built = fieldOps(values, typeMapping, fields, (current.fields['System.Tags'] as string | undefined) ?? null);
      skipped = built.skipped;
      sent = built.sent;
      workItem = await this.ado.updateWorkItem(target, existingId, [...built.ops, ...this.parentOps(target.organizationUrl, current, parent)]);
    } else {
      const built = fieldOps(values, typeMapping, fields, null);
      skipped = built.skipped;
      sent = built.sent;
      const ops: PatchOp[] = [{ op: 'add', path: '/fields/System.AreaPath', value: mapping.areaPath }, ...built.ops];
      if (parent) ops.push({ op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: workItemApiUrl(target.organizationUrl, parent) } });
      workItem = await this.ado.createWorkItem(target, mapping.adoProjectId, typeMapping.type, ops);
      created = true;
    }

    const url = workItemUrl(target.organizationUrl, mapping.adoProjectId, workItem.id);
    await this.db.withTenant(ctx, async (tx) => {
      const data = {
        externalId: String(workItem.id),
        url,
        workItemType: typeMapping.type,
        externalProject: mapping.adoProjectId,
        sentVersion: version.number,
        sentAt: new Date(),
        sentFields: sent as Prisma.InputJsonValue,
        // Our own change: the read-back does not take it for a person's edit.
        adoRev: workItem.rev,
        missing: false,
      };
      await tx.externalReference.upsert({
        where: { tenantId_itemId_system: { tenantId: ctx.tenantId, itemId: item.id, system: SYSTEM } },
        create: { tenantId: ctx.tenantId, projectId: item.projectId, itemId: item.id, system: SYSTEM, ...data },
        update: data,
      });
      // The approved content is in Azure DevOps again: an earlier edit there is replaced (it stays on record).
      await tx.toolProposal.updateMany({ where: { itemId: item.id, system: SYSTEM, status: 'open' }, data: { status: 'superseded' } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: created ? 'item.sent_to_ado' : 'item.updated_in_ado',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { code: item.code, version: version.number, workItemId: workItem.id, adoProject: mapping.adoProjectName },
      });
    });
    return { workItemId: workItem.id, version: version.number, created, url, ...(skipped.length ? { skippedFields: skipped } : {}) };
  }

  /**
   * The parent's work item id. A parent approved but not sent yet is queued
   * first and this job waits for it; a parent with no approved version is
   * left out (the link is added when the child is next sent).
   */
  private async parentWorkItem(ctx: TenantContext, job: SyncJobRun, stage: SyncedStage, data: unknown): Promise<number | null> {
    const rule = FROM_PARENT[stage];
    if (!rule) return null;
    const parentId = (data as Record<string, unknown> | null)?.[rule.field];
    if (typeof parentId !== 'string') return null;
    const waiting = await this.db.withTenant(ctx, async (tx) => {
      const ref = await tx.externalReference.findFirst({ where: { itemId: parentId, system: SYSTEM } });
      if (ref) return { id: Number(ref.externalId) };
      const parent = await tx.item.findFirst({ where: { id: parentId }, select: { id: true, projectId: true } });
      const approved = parent && (await tx.itemVersion.findFirst({ where: { itemId: parent.id, status: 'approved' }, orderBy: { number: 'desc' }, select: { number: true } }));
      if (!parent || !approved) return { id: null };
      await enqueueSyncJob(tx, ctx.tenantId, {
        projectId: parent.projectId,
        itemId: parent.id,
        kind: 'push_item',
        dedupeKey: `push:${parent.id}:v${approved.number}`,
        payload: { version: approved.number, forChild: job.itemId },
        createdById: ctx.userId,
      });
      return { id: null, queued: true };
    });
    if ('queued' in waiting) throw new SyncError('PARENT_NOT_SENT', 'The parent is being sent to Azure DevOps first; this is tried again after it.', true);
    return waiting.id;
  }

  /** Points the work item at the right parent, replacing an old link. */
  private parentOps(organizationUrl: string, current: AdoWorkItem, parent: number | null): PatchOp[] {
    if (!parent || current.parent?.id === parent) return [];
    const ops: PatchOp[] = [];
    if (current.parent) ops.push({ op: 'remove', path: `/relations/${current.parent.index}` });
    ops.push({ op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: workItemApiUrl(organizationUrl, parent) } });
    return ops;
  }

  // ----- US-605: where an item is in Azure DevOps -----

  async forItem(ctx: TenantContext, projectId: string, itemId: string) {
    await this.permissions.assertProject(ctx, projectId, 'view');
    return this.db.withTenant(ctx, async (tx) => {
      // An item of another project (or company) is "not found", not "not sent" (US-1311).
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { stage: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      const [ref, job, mapped, proposal] = await Promise.all([
        tx.externalReference.findFirst({
          where: { itemId, projectId, system: SYSTEM },
          select: {
            externalId: true,
            url: true,
            workItemType: true,
            sentVersion: true,
            sentAt: true,
            // US-608: Azure DevOps fields, apart from the platform status.
            adoState: true,
            adoSprint: true,
            adoAssignee: true,
            adoEffort: true,
            adoRemainingWork: true,
            adoChangedAt: true,
            readAt: true,
            missing: true,
          },
        }),
        tx.syncJob.findFirst({ where: { itemId, projectId, kind: 'push_item' }, orderBy: { createdAt: 'desc' }, select: { status: true, errorCode: true, createdAt: true } }),
        this.ready(tx, projectId),
        // US-609: an edit made in Azure DevOps, waiting for the owner.
        tx.toolProposal.findFirst({
          where: { itemId, projectId, system: SYSTEM, status: 'open' },
          select: { id: true, workItemId: true, changedBy: true, changedAt: true, approvedVersion: true, fields: true, createdAt: true },
        }),
      ]);
      // US-1106: a development plan's tasks on the board.
      if (item.stage === 'development_preparation') {
        const [tasks, lastTasksSend] = await Promise.all([
          this.tasks.forPlan(tx, itemId),
          tx.syncJob.findFirst({ where: { itemId, projectId, kind: 'push_tasks' }, orderBy: { createdAt: 'desc' }, select: { status: true, errorCode: true, createdAt: true } }),
        ]);
        return { mapped, reference: ref, lastSend: job, proposal, tasks, lastTasksSend, tasksPlan: null };
      }
      // US-1406: an implementation record shows its plan's tasks as the board has them; Azure DevOps stays in charge of them.
      if (item.stage === 'implementation') {
        const version = await tx.itemVersion.findFirst({ where: { itemId }, orderBy: { number: 'desc' }, select: { data: true } });
        const planId = (version?.data as Record<string, unknown> | null)?.plan;
        const plan = typeof planId === 'string' ? await tx.item.findFirst({ where: { id: planId, projectId, stage: 'development_preparation' }, select: { id: true, code: true } }) : null;
        if (plan) return { mapped, reference: ref, lastSend: job, proposal, tasks: await this.tasks.forPlan(tx, plan.id), lastTasksSend: null, tasksPlan: plan };
      }
      // US-1505 and US-1506: a test run's defects as Bugs on the board.
      if (item.stage === 'qa_validation') {
        const [defects, lastDefectsSend] = await Promise.all([
          this.defects.forRun(tx, itemId),
          tx.syncJob.findFirst({ where: { itemId, projectId, kind: 'push_defects' }, orderBy: { createdAt: 'desc' }, select: { status: true, errorCode: true, createdAt: true } }),
        ]);
        return { mapped, reference: ref, lastSend: job, proposal, tasks: null, lastTasksSend: null, tasksPlan: null, defects, lastDefectsSend };
      }
      return { mapped, reference: ref, lastSend: job, proposal, tasks: null, lastTasksSend: null, tasksPlan: null };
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
        action: 'project.ado_backfill',
        recordType: 'Project',
        recordId: projectId,
        correlationId: ctx.correlationId,
        details: { queued, create: plan.counts.create, update: plan.counts.update, upToDate: plan.counts.up_to_date, waiting: plan.counts.waiting },
      });
      return { queued, counts: plan.counts };
    });
  }

  /** What a backfill would do, item by item; already sent and waiting items are left alone. */
  private async plan(tx: Tx, projectId: string) {
    const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(projectId, SYSTEM), select: { adoProjectId: true, adoProjectName: true, connection: { select: { status: true } } } });
    if (!mapping) throw new ConflictException({ code: 'MAPPING_REQUIRED' });
    if (mapping.connection.status !== 'active') throw new ConflictException({ code: 'NOT_CONNECTED' });
    const items = await tx.item.findMany({
      where: { projectId, stage: { in: [...SYNCED_STAGES] }, versions: { some: { status: 'approved' } } },
      select: {
        id: true,
        code: true,
        title: true,
        stage: true,
        versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { number: true } },
        externalReferences: { where: { system: SYSTEM }, select: { externalId: true, url: true, sentVersion: true, externalProject: true } },
        syncJobs: { where: { kind: 'push_item', status: { in: ['queued', 'running'] } }, select: { id: true }, take: 1 },
      },
    });
    const rows = items
      .map((i) => {
        const version = i.versions[0]!.number;
        const ref = i.externalReferences[0];
        const sent = ref && ref.externalProject === mapping.adoProjectId ? ref : null;
        const action: 'create' | 'update' | 'up_to_date' | 'waiting' = i.syncJobs.length
          ? 'waiting'
          : !sent
            ? 'create'
            : (sent.sentVersion ?? 0) >= version
              ? 'up_to_date'
              : 'update';
        return { id: i.id, code: i.code, title: i.title, stage: i.stage as SyncedStage, version, action, workItemId: sent ? Number(sent.externalId) : null, url: sent?.url ?? null };
      })
      .sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || a.code.localeCompare(b.code));
    const counts = { create: 0, update: 0, up_to_date: 0, waiting: 0 };
    for (const r of rows) counts[r.action]++;
    return { adoProjectName: mapping.adoProjectName, counts, items: rows };
  }
}
