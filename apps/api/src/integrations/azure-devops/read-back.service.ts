import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { PrismaService } from '../../db/prisma.service.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { ADO_CLIENT, APP_CONFIG } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { AdoError, workItemUrl, type AdoClient, type AdoWorkItem } from './ado-client.js';
import { AzureDevOpsService, adoFailure } from './azure-devops.service.js';
import { PLATFORM_FIELDS, plainText, sameValue } from './content.js';
import { SYNCED_STAGES, type MappedField, type ProjectTypes, type SyncedStage } from './model.js';
import { AdoTasksService } from './tasks.service.js';
import { AdoDefectsService } from './defects.service.js';
import { mappingInUse } from '../project-tools/tools.js';

const SYSTEM = 'azure_devops';
const BATCH = 200;
const EDITABLE = ['draft', 'changes_requested'];
const isSynced = (stage: string): stage is SyncedStage => (SYNCED_STAGES as readonly string[]).includes(stage);

const linkInput = z.object({ workItemId: z.coerce.number().int().min(1).max(2_147_483_647) });
const decideInput = z.object({ decision: z.enum(['apply', 'keep_approved']) });
const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  return r.data;
};

/** An identity field (Assigned to, Changed by) holds a person: only the name is kept, never the email. */
function personName(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === 'object') return ((v as { displayName?: string }).displayName ?? null) || null;
  // Older answers give "Name <email>".
  return String(v).replace(/\s*<[^>]*>\s*$/, '').trim() || null;
}
const num = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const text = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

/**
 * F6.3 Reading back from Azure DevOps (US-608 to US-610): board state,
 * sprint, assignee and effort come back every few minutes and are shown
 * apart from the platform status; an edit there to a platform-owned field
 * becomes a proposal for the owner (decision Q1); an existing work item can
 * be linked to an item.
 */
@Injectable()
export class AdoReadBackService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AdoReadBackService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly connection: AzureDevOpsService,
    private readonly tasks: AdoTasksService,
    private readonly defects: AdoDefectsService,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    const seconds = this.config.ADO_READ_BACK_SECONDS;
    if (!seconds) return;
    this.timer = setInterval(() => void this.schedule().catch((e) => this.logger.error(`read-back scheduling failed: ${String(e)}`)), seconds * 1000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Queues a read-back for every mapped project of every company; one waiting per project. */
  async schedule() {
    const companies = await this.prisma.$queryRaw<{ id: string }[]>`SELECT app.company_ids() AS id`;
    let queued = 0;
    for (const { id: tenantId } of companies) {
      await this.db.withTenant({ tenantId }, async (tx) => {
        const mappings = await tx.toolMapping.findMany({ where: { system: SYSTEM, project: { projectTool: SYSTEM }, connection: { status: 'active' } }, select: { projectId: true, updatedById: true } });
        for (const m of mappings) {
          const hasRefs =
            (await tx.externalReference.count({ where: { projectId: m.projectId, system: SYSTEM } })) + (await tx.toolTask.count({ where: { projectId: m.projectId, system: SYSTEM } }));
          if (!hasRefs) continue;
          const r = await enqueueSyncJob(tx, tenantId, { projectId: m.projectId, kind: 'pull_changes', dedupeKey: `pull:${m.projectId}`, createdById: m.updatedById });
          if (r.created) queued++;
        }
      });
    }
    return queued;
  }

  /** The sync job handler for pull_changes. */
  async pull(job: SyncJobRun) {
    const ctx = job.ctx;
    const { mapping, refs } = await this.db.withTenant(ctx, async (tx) => ({
      mapping: await tx.toolMapping.findFirst({ where: mappingInUse(job.projectId, SYSTEM) }),
      refs: await tx.externalReference.findMany({
        where: { projectId: job.projectId, system: SYSTEM },
        select: { id: true, itemId: true, externalId: true, externalProject: true, sentAt: true, adoRev: true, item: { select: { stage: true } } },
      }),
    }));
    if (!mapping) throw new SyncError('NOT_MAPPED', 'The project is not mapped to an Azure DevOps project.', false);
    const mine = refs.filter((r) => r.externalProject === mapping.adoProjectId && isSynced(r.item.stage));
    const [taskCount, defectCount] = await this.db.withTenant(ctx, (tx) =>
      Promise.all([
        tx.toolTask.count({ where: { projectId: job.projectId, system: SYSTEM, externalProject: mapping.adoProjectId } }),
        tx.toolDefect.count({ where: { projectId: job.projectId, system: SYSTEM, externalProject: mapping.adoProjectId } }),
      ]),
    );
    if (!mine.length && !taskCount && !defectCount) return { read: 0 };
    const { target } = await this.connection.target(ctx);
    // US-1106: the tasks of approved development plans (state, assignee name, remaining work).
    const tasks = taskCount ? await this.tasks.readBack(ctx, job.projectId, mapping.adoProjectId, target) : { read: 0, changed: 0, missing: 0 };
    // US-1506: the Bugs of QA defects (state and assignee name).
    const bugs = defectCount ? await this.defects.readBack(ctx, job.projectId, mapping.adoProjectId, target) : { read: 0, changed: 0, missing: 0 };
    const types = mapping.types as unknown as ProjectTypes;
    const found = new Map<number, AdoWorkItem>();
    for (let i = 0; i < mine.length; i += BATCH) {
      for (const w of await this.ado.getWorkItems(target, mine.slice(i, i + BATCH).map((r) => Number(r.externalId)))) found.set(w.id, w);
    }
    let edits = 0;
    let missing = 0;
    let board = 0;
    for (const ref of mine) {
      const wi = found.get(Number(ref.externalId));
      if (!wi) missing++;
      const r = await this.db.withTenant(ctx, (tx) => this.record(tx, ctx, ref, wi ?? null, types[ref.item.stage as SyncedStage]));
      if (r.proposal) edits++;
      if (r.board) board++;
    }
    // US-802: a read-back that changed something is in the audit log (counts only, no content).
    if (board || edits || missing || tasks.changed || tasks.missing || bugs.changed || bugs.missing) {
      await this.db.withTenant(ctx, (tx) =>
        this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: null,
          action: 'project.read_from_ado',
          recordType: 'Project',
          recordId: job.projectId,
          correlationId: job.id,
          details: { read: found.size, boardChanges: board, proposals: edits, missing, tasksRead: tasks.read, taskChanges: tasks.changed, tasksMissing: tasks.missing, ...(defectCount ? { bugsRead: bugs.read, bugChanges: bugs.changed, bugsMissing: bugs.missing } : {}) },
        }),
      );
    }
    return { read: found.size, missing, edits, board, tasks, ...(defectCount ? { bugs } : {}) };
  }

  /**
   * Saves what Azure DevOps says about one work item and, when a person
   * changed a platform-owned field there, opens (or refreshes) a proposal.
   */
  private async record(tx: Tx, ctx: TenantContext, loaded: { id: string; sentAt: Date | null }, wi: AdoWorkItem | null, mapping: ProjectTypes[SyncedStage]): Promise<{ proposal: boolean; board: boolean }> {
    const none = { proposal: false, board: false };
    // Read again: a send may have finished since the work item was read.
    const ref = await tx.externalReference.findUnique({ where: { id: loaded.id }, include: { item: { select: { id: true, code: true, title: true, ownerId: true, projectId: true } } } });
    if (!ref) return none;
    if (!wi) {
      if (!ref.missing) await tx.externalReference.update({ where: { id: ref.id }, data: { missing: true, readAt: new Date() } });
      return none;
    }
    if (ref.sentAt?.getTime() !== loaded.sentAt?.getTime() || (ref.adoRev ?? 0) > wi.rev) return none;
    const field = (key: MappedField) => (mapping.fields[key] ? wi.fields[mapping.fields[key]!] : undefined);
    const execution = {
      adoState: text(field('state')),
      adoSprint: text(field('sprint')),
      adoAssignee: personName(field('assignee')),
      adoEffort: num(field('effort')),
      adoRemainingWork: num(field('remaining_work')),
    };
    const board = (Object.keys(execution) as (keyof typeof execution)[]).some((k) => (ref[k] ?? null) !== (execution[k] ?? null));
    await tx.externalReference.update({
      where: { id: ref.id },
      data: {
        ...execution,
        adoChangedAt: wi.fields['System.ChangedDate'] ? new Date(String(wi.fields['System.ChangedDate'])) : null,
        adoRev: wi.rev,
        readAt: new Date(),
        missing: false,
      },
    });
    if (ref.adoRev === wi.rev || !ref.sentFields || ref.sentVersion === null) return { proposal: false, board };

    // US-609: a person changed what the platform owns.
    const sent = ref.sentFields as Record<string, unknown>;
    const changed: Record<string, { sent: unknown; now: unknown }> = {};
    for (const key of PLATFORM_FIELDS) {
      if (!(key in sent) || !mapping.fields[key]) continue;
      const now = wi.fields[mapping.fields[key]!];
      if (!sameValue(sent[key], now)) {
        const long = key === 'description' || key === 'acceptance_criteria';
        changed[key] = { sent: long ? plainText(String(sent[key] ?? '')) : sent[key], now: long ? plainText(String(now ?? '')) : (now ?? null) };
      }
    }
    if (!Object.keys(changed).length) return { proposal: false, board };
    const data = {
      workItemId: ref.externalId,
      adoRev: wi.rev,
      changedBy: personName(wi.fields['System.ChangedBy']),
      changedAt: wi.fields['System.ChangedDate'] ? new Date(String(wi.fields['System.ChangedDate'])) : null,
      approvedVersion: ref.sentVersion,
      fields: changed as Prisma.InputJsonValue,
    };
    const open = await tx.toolProposal.findFirst({ where: { itemId: ref.itemId, system: SYSTEM, status: 'open' }, select: { id: true } });
    if (open) {
      await tx.toolProposal.update({ where: { id: open.id }, data });
      return { proposal: true, board };
    }
    const created = await tx.toolProposal.create({ data: { tenantId: ctx.tenantId, projectId: ref.projectId, itemId: ref.itemId, system: SYSTEM, ...data } });
    await tx.notification.create({ data: { tenantId: ctx.tenantId, userId: ref.item.ownerId, kind: 'ado_edit', actorId: ref.item.ownerId, itemId: ref.itemId } });
    await this.audit.record(tx, {
      tenantId: ctx.tenantId,
      actorUserId: null,
      action: 'ado_proposal.opened',
      recordType: 'Item',
      recordId: ref.itemId,
      correlationId: ctx.correlationId,
      details: { code: ref.item.code, proposalId: created.id, workItemId: Number(ref.externalId), fields: Object.keys(changed), changedBy: data.changedBy },
    });
    return { proposal: true, board };
  }

  // ----- US-609: the owner decides -----

  /**
   * apply: the changes go into the item's new draft (the owner reopens an
   * approved item first), which then needs approval like any version.
   * keep_approved: the approved text is put back in Azure DevOps.
   */
  async decide(ctx: TenantContext, projectId: string, itemId: string, proposalId: string, raw: unknown) {
    const { decision } = parse(decideInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'view');
    return this.db.withTenant(ctx, async (tx) => {
      const proposal = await tx.toolProposal.findFirst({ where: { id: proposalId, itemId, projectId, system: SYSTEM }, include: { item: { select: { ownerId: true, code: true, title: true, stage: true } } } });
      if (!proposal) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (proposal.item.ownerId !== ctx.userId) throw new ForbiddenException({ code: 'OWNER_ONLY' });
      if (proposal.status !== 'open') throw new ConflictException({ code: 'PROPOSAL_CLOSED', status: proposal.status });
      const fields = proposal.fields as Record<MappedField, { sent: unknown; now: unknown }>;
      let newVersion: number | null = null;
      if (decision === 'apply') {
        const draft = await tx.itemVersion.findFirst({ where: { itemId }, orderBy: { number: 'desc' } });
        if (!draft || !EDITABLE.includes(draft.status)) throw new ConflictException({ code: 'NOT_A_DRAFT' });
        const data = { ...((draft.data ?? {}) as Record<string, unknown>) };
        if (fields.priority && num(fields.priority.now) !== null) data.priority = String(num(fields.priority.now));
        if (fields.business_value && proposal.item.stage === 'epic' && num(fields.business_value.now) !== null) data.value_score = num(fields.business_value.now);
        await tx.itemVersion.update({
          where: { id: draft.id },
          data: { data: data as Prisma.InputJsonValue, revision: { increment: 1 }, updatedById: ctx.userId, editorIds: draft.editorIds.includes(ctx.userId) ? undefined : { push: ctx.userId } },
        });
        if (fields.title && text(fields.title.now)) await tx.item.update({ where: { id: itemId }, data: { title: String(fields.title.now).slice(0, 200) } });
        newVersion = draft.number;
      } else if (await tx.toolMapping.count({ where: mappingInUse(projectId, SYSTEM) })) {
        // Not when the project has moved to another tool: the old work item is left as it is (US-1802).
        await enqueueSyncJob(tx, ctx.tenantId, { projectId, itemId, kind: 'push_item', dedupeKey: `push:${itemId}:restore:${proposal.id}`, payload: { restore: true, proposalId: proposal.id }, createdById: ctx.userId });
      }
      const updated = await tx.toolProposal.update({
        where: { id: proposal.id },
        data: { status: decision === 'apply' ? 'applied' : 'kept_approved', decidedById: ctx.userId, decidedAt: new Date(), newVersion },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: decision === 'apply' ? 'ado_proposal.applied' : 'ado_proposal.kept_approved',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { code: proposal.item.code, proposalId: proposal.id, fields: Object.keys(fields), ...(newVersion ? { version: newVersion } : {}) },
      });
      return updated;
    });
  }

  // ----- US-610: link an existing work item -----

  async link(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const { workItemId } = parse(linkInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'administer');
    const { item, mapping } = await this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, code: true, stage: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (!isSynced(item.stage)) throw new ConflictException({ code: 'STAGE_NOT_SYNCED' });
      const mapping = await tx.toolMapping.findFirst({ where: mappingInUse(projectId, SYSTEM) });
      if (!mapping) throw new ConflictException({ code: 'MAPPING_REQUIRED' });
      if (await tx.externalReference.findFirst({ where: { itemId, system: SYSTEM }, select: { id: true } })) throw new ConflictException({ code: 'ALREADY_LINKED' });
      const taken = await tx.externalReference.findFirst({ where: { system: SYSTEM, externalProject: mapping.adoProjectId, externalId: String(workItemId) }, select: { item: { select: { code: true } } } });
      if (taken) throw new ConflictException({ code: 'WORK_ITEM_LINKED', item: taken.item.code });
      return { item, mapping };
    });
    const { target } = await this.connection.target(ctx);
    let wi: AdoWorkItem;
    try {
      wi = await this.ado.getWorkItem(target, workItemId);
    } catch (e) {
      if (e instanceof AdoError && e.code === 'ADO_NOT_FOUND') throw new NotFoundException({ code: 'WORK_ITEM_NOT_FOUND' });
      adoFailure(e);
    }
    if (String(wi.fields['System.TeamProject'] ?? '').toLowerCase() !== mapping.adoProjectName.toLowerCase()) {
      throw new ConflictException({ code: 'WORK_ITEM_OTHER_PROJECT', project: mapping.adoProjectName });
    }
    const type = (mapping.types as unknown as ProjectTypes)[item.stage as SyncedStage].type;
    if (String(wi.fields['System.WorkItemType'] ?? '').toLowerCase() !== type.toLowerCase()) {
      throw new ConflictException({ code: 'WORK_ITEM_WRONG_TYPE', expected: type });
    }
    await this.db.withTenant(ctx, async (tx) => {
      const ref = await tx.externalReference.create({
        data: {
          tenantId: ctx.tenantId,
          projectId,
          itemId,
          system: SYSTEM,
          externalId: String(workItemId),
          url: workItemUrl(target.organizationUrl, mapping.adoProjectId, workItemId),
          workItemType: type,
          externalProject: mapping.adoProjectId,
        },
      });
      await this.record(tx, ctx, { id: ref.id, sentAt: null }, wi, (mapping.types as unknown as ProjectTypes)[item.stage as SyncedStage]);
      // The approved content goes to the linked work item (decision Q1); Azure DevOps keeps the old text in its history.
      const approved = await tx.itemVersion.findFirst({ where: { itemId, status: 'approved' }, orderBy: { number: 'desc' }, select: { number: true } });
      if (approved) {
        await enqueueSyncJob(tx, ctx.tenantId, { projectId, itemId, kind: 'push_item', dedupeKey: `push:${itemId}:v${approved.number}`, payload: { version: approved.number, linked: true }, createdById: ctx.userId });
      }
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.linked_to_ado',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { code: item.code, workItemId, adoProject: mapping.adoProjectName, willSend: approved?.number ?? null },
      });
    });
  }
}
