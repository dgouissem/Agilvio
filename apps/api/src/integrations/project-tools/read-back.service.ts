import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { PrismaService } from '../../db/prisma.service.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { APP_CONFIG } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { byAskedId, toRead, type Changed } from './changes.js';
import { answerFailure, type Ticket, type ToolConnector, type ToolSession } from './connector.js';
import { mappingForJob, ticketType, ToolConnectors, type ProjectMapping } from './connectors.js';
import { ToolDefectsService } from './defects.service.js';
import { isSynced, LONG_TEXT, PLATFORM_FIELDS, platformPriority, PRIORITIES, type MappedField, type PriorityMapping, type ProjectTypes, type SyncedStage } from './mapping.js';
import { ToolTasksService } from './tasks.service.js';
import { currentMapping, PROJECT_TOOLS, type ProjectTool } from './tools.js';

/** Where only changes are read, every ticket is still read this often: a deleted one shows up in no list of changes. */
const READ_ALL_MINUTES = 60;
/** A tool may list a change a little late. */
const OVERLAP_MINUTES = 10;

const EDITABLE = ['draft', 'changes_requested'];

const linkInput = z.object({ ticketId: z.coerce.string().trim().min(1).max(100) });
const decideInput = z.object({ decision: z.enum(['apply', 'keep_approved']) });
const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  return r.data;
};

const num = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const text = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

/**
 * F18.2 Reading back from the project's tool (first built for Azure DevOps:
 * US-608 to US-610): board state,
 * sprint, assignee and effort come back every few minutes and are shown
 * apart from the platform status; an edit there to a platform-owned field
 * becomes a proposal for the owner (decision Q1); an existing ticket can be
 * linked to an item.
 */
@Injectable()
export class ToolReadBackService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ToolReadBackService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly connectors: ToolConnectors,
    private readonly tasks: ToolTasksService,
    private readonly defects: ToolDefectsService,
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
        const mappings = await tx.toolMapping.findMany({
          where: { OR: PROJECT_TOOLS.map((tool) => ({ system: tool, project: { projectTool: tool } })), connection: { status: 'active' } },
          select: { projectId: true, system: true, updatedById: true },
        });
        for (const m of mappings) {
          if (!this.connectors.sends(m.system as ProjectTool)) continue;
          const where = { projectId: m.projectId, system: m.system };
          if (!(await tx.externalReference.count({ where })) && !(await tx.toolTask.count({ where }))) continue;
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
    const { mapping, mine, taskCount, defectCount } = await this.db.withTenant(ctx, async (tx) => {
      const mapping = await mappingForJob(tx, job.projectId);
      const where = { projectId: job.projectId, system: mapping.tool, externalProject: mapping.externalProjectId };
      const refs = await tx.externalReference.findMany({ where, select: { id: true, externalId: true, sentAt: true, boardRev: true, readAt: true, missing: true, item: { select: { stage: true } } } });
      return { mapping, mine: refs.filter((r) => isSynced(r.item.stage)), taskCount: await tx.toolTask.count({ where }), defectCount: await tx.toolDefect.count({ where }) };
    });
    if (!mine.length && !taskCount && !defectCount) return { read: 0 };
    const connector = this.connectors.get(mapping.tool);
    const session = await this.connectors.open(ctx, mapping);
    const changed = await this.changes(ctx, job, mapping, session);
    const nothing = { read: 0, changed: 0, missing: 0 };
    // US-1106: the tasks of approved development plans (state, assignee name, remaining work).
    const tasks = taskCount ? await this.tasks.readBack(ctx, mapping, session, changed) : nothing;
    // US-1506: the bugs of QA defects (state and assignee name).
    const bugs = defectCount ? await this.defects.readBack(ctx, mapping, session, changed) : nothing;
    const types = mapping.types as unknown as ProjectTypes;
    const [due, same] = toRead(mine, (r) => r.externalId, changed);
    if (same.length) await this.db.withTenant(ctx, (tx) => tx.externalReference.updateMany({ where: { id: { in: same } }, data: { readAt: new Date() } }));
    const mappings = new Map(due.map((r) => [r.externalId, types[r.item.stage as SyncedStage]]));
    const found = byAskedId(
      due.length
        ? await session.read(
            due.map((r) => r.externalId),
            (id) => mappings.get(id)!,
          )
        : [],
    );
    let edits = 0;
    let missing = 0;
    let board = 0;
    for (const ref of due) {
      const ticket = found.get(ref.externalId) ?? null;
      if (!ticket) missing++;
      const r = await this.db.withTenant(ctx, (tx) => this.record(tx, ctx, connector, session, ref, ticket, mapping.priorities as PriorityMapping | null));
      if (r.proposal) edits++;
      if (r.board) board++;
    }
    // US-802: a read-back that changed something is in the audit log (counts only, no content).
    if (board || edits || missing || tasks.changed || tasks.missing || bugs.changed || bugs.missing) {
      await this.db.withTenant(ctx, (tx) =>
        this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: null,
          action: 'project.read_from_tool',
          recordType: 'Project',
          recordId: job.projectId,
          correlationId: job.id,
          details: {
            tool: mapping.tool,
            read: found.size,
            boardChanges: board,
            proposals: edits,
            missing,
            tasksRead: tasks.read,
            taskChanges: tasks.changed,
            tasksMissing: tasks.missing,
            ...(defectCount ? { bugsRead: bugs.read, bugChanges: bugs.changed, bugsMissing: bugs.missing } : {}),
          },
        }),
      );
    }
    return { read: found.size, missing, edits, board, tasks, ...(defectCount ? { bugs } : {}), ...(session.changedSince ? { all: !changed } : {}) };
  }

  /** US-1911: what changed since the last read-back, for a tool that can say; null: read every ticket. */
  private async changes(ctx: TenantContext, job: SyncJobRun, mapping: ProjectMapping, session: ToolSession): Promise<Changed> {
    if (!session.changedSince) return null;
    const from = new Date(Date.now() - READ_ALL_MINUTES * 60_000);
    const { earlier, changedAt } = await this.db.withTenant(ctx, async (tx) => ({
      earlier: await tx.syncJob.findMany({
        where: { projectId: job.projectId, kind: 'pull_changes', tool: mapping.tool, status: 'succeeded', startedAt: { gte: from } },
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true, result: true },
      }),
      changedAt: (await tx.toolMapping.findUniqueOrThrow({ where: { id: mapping.id }, select: { updatedAt: true } })).updatedAt,
    }));
    const all = earlier.find((j) => (j.result as { all?: boolean } | null)?.all);
    // Another mapping reads other fields, perhaps of another project.
    if (!all?.startedAt || changedAt > all.startedAt) return session.changedSince(null);
    return session.changedSince(new Date(earlier[0]!.startedAt!.getTime() - OVERLAP_MINUTES * 60_000));
  }

  /**
   * Saves what the tool says about one ticket and, when a person changed a
   * platform-owned field there, opens (or refreshes) a proposal.
   */
  private async record(
    tx: Tx,
    ctx: TenantContext,
    connector: ToolConnector,
    session: ToolSession,
    loaded: { id: string; sentAt: Date | null },
    ticket: Ticket | null,
    priorities: PriorityMapping | null,
  ): Promise<{ proposal: boolean; board: boolean }> {
    const none = { proposal: false, board: false };
    // Read again: a send may have finished since the ticket was read.
    const ref = await tx.externalReference.findUnique({ where: { id: loaded.id }, include: { item: { select: { id: true, code: true, title: true, ownerId: true, projectId: true } } } });
    if (!ref) return none;
    if (!ticket) {
      if (!ref.missing) await tx.externalReference.update({ where: { id: ref.id }, data: { missing: true, readAt: new Date() } });
      return none;
    }
    if (ref.sentAt?.getTime() !== loaded.sentAt?.getTime() || (ref.boardRev ?? 0) > ticket.rev) return none;
    const execution = {
      boardState: ticket.board.state,
      boardDone: ticket.board.done ?? null,
      boardSprint: ticket.board.sprint,
      boardAssignee: ticket.board.assignee,
      boardEffort: ticket.board.effort,
      boardRemainingWork: ticket.board.remainingWork,
    };
    const board = (Object.keys(execution) as (keyof typeof execution)[]).some((k) => (ref[k] ?? null) !== (execution[k] ?? null));
    await tx.externalReference.update({ where: { id: ref.id }, data: { ...execution, ...(ticket.foundAs ? { externalId: ticket.id, url: session.url(ticket.id) } : {}), boardChangedAt: ticket.changedAt, boardRev: ticket.rev, readAt: new Date(), missing: false } });
    if (ref.boardRev === ticket.rev || !ref.sentFields || ref.sentVersion === null) return { proposal: false, board };

    // US-609: a person changed what the platform owns.
    const sent = ref.sentFields as Record<string, unknown>;
    const changed: Record<string, { sent: unknown; now: unknown }> = {};
    const shown = (key: MappedField, v: unknown) => {
      if (LONG_TEXT.includes(key)) return connector.plainText(v);
      if (key === 'priority') return platformPriority(priorities, v) ?? v ?? null;
      return v ?? null;
    };
    for (const key of PLATFORM_FIELDS) {
      if (!(key in sent) || !(key in ticket.values)) continue;
      const now = ticket.values[key];
      if (!sameValue(connector, sent[key], now)) changed[key] = { sent: shown(key, sent[key]), now: shown(key, now) };
    }
    if (!Object.keys(changed).length) return { proposal: false, board };
    const data = {
      ticketId: ticket.id,
      boardRev: ticket.rev,
      changedBy: ticket.changedBy,
      changedAt: ticket.changedAt,
      approvedVersion: ref.sentVersion,
      fields: changed as Prisma.InputJsonValue,
    };
    const open = await tx.toolProposal.findFirst({ where: { itemId: ref.itemId, system: ref.system, status: 'open' }, select: { id: true } });
    if (open) {
      await tx.toolProposal.update({ where: { id: open.id }, data });
      return { proposal: true, board };
    }
    const created = await tx.toolProposal.create({ data: { tenantId: ctx.tenantId, projectId: ref.projectId, itemId: ref.itemId, system: ref.system, ...data } });
    await tx.notification.create({ data: { tenantId: ctx.tenantId, userId: ref.item.ownerId, kind: 'ado_edit', actorId: ref.item.ownerId, itemId: ref.itemId } });
    await this.audit.record(tx, {
      tenantId: ctx.tenantId,
      actorUserId: null,
      action: 'ticket_proposal.opened',
      recordType: 'Item',
      recordId: ref.itemId,
      correlationId: ctx.correlationId,
      details: { tool: ref.system, code: ref.item.code, proposalId: created.id, ticketId: ticket.id, fields: Object.keys(changed), changedBy: data.changedBy },
    });
    return { proposal: true, board };
  }

  // ----- US-609: the owner decides -----

  /**
   * apply: the changes go into the item's new draft (the owner reopens an
   * approved item first), which then needs approval like any version.
   * keep_approved: the approved text is put back in the tool.
   */
  async decide(ctx: TenantContext, projectId: string, itemId: string, proposalId: string, raw: unknown) {
    const { decision } = parse(decideInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'view');
    return this.db.withTenant(ctx, async (tx) => {
      const proposal = await tx.toolProposal.findFirst({ where: { id: proposalId, itemId, projectId }, include: { item: { select: { ownerId: true, code: true, title: true, stage: true } } } });
      if (!proposal) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (proposal.item.ownerId !== ctx.userId) throw new ForbiddenException({ code: 'OWNER_ONLY' });
      if (proposal.status !== 'open') throw new ConflictException({ code: 'PROPOSAL_CLOSED', status: proposal.status });
      const fields = proposal.fields as Record<MappedField, { sent: unknown; now: unknown }>;
      let newVersion: number | null = null;
      if (decision === 'apply') {
        const draft = await tx.itemVersion.findFirst({ where: { itemId }, orderBy: { number: 'desc' } });
        if (!draft || !EDITABLE.includes(draft.status)) throw new ConflictException({ code: 'NOT_A_DRAFT' });
        const data = { ...((draft.data ?? {}) as Record<string, unknown>) };
        const priority = PRIORITIES.find((p) => p === String(fields.priority?.now));
        if (priority) data.priority = priority;
        if (fields.business_value && proposal.item.stage === 'epic' && num(fields.business_value.now) !== null) data.value_score = num(fields.business_value.now);
        await tx.itemVersion.update({
          where: { id: draft.id },
          data: { data: data as Prisma.InputJsonValue, revision: { increment: 1 }, updatedById: ctx.userId, editorIds: draft.editorIds.includes(ctx.userId) ? undefined : { push: ctx.userId } },
        });
        if (fields.title && text(fields.title.now)) await tx.item.update({ where: { id: itemId }, data: { title: String(fields.title.now).slice(0, 200) } });
        newVersion = draft.number;
      } else if ((await currentMapping(tx, projectId))?.tool === proposal.system) {
        // Not when the project has moved to another tool: the old ticket is left as it is (US-1802).
        await enqueueSyncJob(tx, ctx.tenantId, { projectId, itemId, kind: 'push_item', dedupeKey: `push:${itemId}:restore:${proposal.id}`, payload: { restore: true, proposalId: proposal.id }, createdById: ctx.userId });
      }
      const updated = await tx.toolProposal.update({
        where: { id: proposal.id },
        data: { status: decision === 'apply' ? 'applied' : 'kept_approved', decidedById: ctx.userId, decidedAt: new Date(), newVersion },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: decision === 'apply' ? 'ticket_proposal.applied' : 'ticket_proposal.kept_approved',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { tool: proposal.system, code: proposal.item.code, proposalId: proposal.id, fields: Object.keys(fields), ...(newVersion ? { version: newVersion } : {}) },
      });
      return updated;
    });
  }

  // ----- US-610: link an existing ticket -----

  async link(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const { ticketId: typed } = parse(linkInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'administer');
    const { item, mapping, connector, ticketId } = await this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, code: true, stage: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (!isSynced(item.stage)) throw new ConflictException({ code: 'STAGE_NOT_SYNCED' });
      const mapping = await currentMapping(tx, projectId);
      if (!mapping) throw new ConflictException({ code: 'MAPPING_REQUIRED' });
      const connector = this.connectors.get(mapping.tool);
      if (!this.connectors.sends(mapping.tool)) throw new ConflictException({ code: 'TOOL_NOT_SENDING' });
      if (!ticketType(mapping, item.stage)) throw new ConflictException({ code: 'STAGE_NOT_SYNCED' });
      const ticketId = connector.ticketId(typed);
      if (!ticketId) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'ticketId', code: 'invalid_format' }] });
      if (await tx.externalReference.findFirst({ where: { itemId, system: mapping.tool }, select: { id: true } })) throw new ConflictException({ code: 'ALREADY_LINKED' });
      const taken = await tx.externalReference.findFirst({ where: { system: mapping.tool, externalProject: mapping.externalProjectId, externalId: ticketId }, select: { item: { select: { code: true } } } });
      if (taken) throw new ConflictException({ code: 'TICKET_LINKED', item: taken.item.code });
      return { item, mapping, connector, ticketId };
    });
    const typeMapping = (mapping.types as unknown as ProjectTypes)[item.stage as SyncedStage];
    const session = await this.connectors.open(ctx, mapping);
    const [ticket] = await session.read([ticketId], () => typeMapping).catch((e: unknown) => answerFailure(connector, e));
    if (!ticket) throw new NotFoundException({ code: 'TICKET_NOT_FOUND' });
    if (![mapping.externalProjectId, mapping.externalProjectName].some((p) => p.toLowerCase() === ticket.project.toLowerCase())) {
      throw new ConflictException({ code: 'TICKET_OTHER_PROJECT', project: mapping.externalProjectName });
    }
    if (ticket.type.toLowerCase() !== typeMapping.type!.toLowerCase()) throw new ConflictException({ code: 'TICKET_WRONG_TYPE', expected: typeMapping.type });
    await this.db.withTenant(ctx, async (tx) => {
      // Typed by an old number of the same ticket.
      const taken = ticket.foundAs && (await tx.externalReference.findFirst({ where: { system: mapping.tool, externalProject: mapping.externalProjectId, externalId: ticket.id }, select: { item: { select: { code: true } } } }));
      if (taken) throw new ConflictException({ code: 'TICKET_LINKED', item: taken.item.code });
      const ref = await tx.externalReference.create({
        data: { tenantId: ctx.tenantId, projectId, itemId, system: mapping.tool, externalId: ticket.id, url: session.url(ticket.id), ticketType: typeMapping.type, externalProject: mapping.externalProjectId },
      });
      await this.record(tx, ctx, connector, session, { id: ref.id, sentAt: null }, ticket, mapping.priorities as PriorityMapping | null);
      // The approved content goes to the linked ticket (decision Q1); the tool keeps the old text in its history.
      const approved = await tx.itemVersion.findFirst({ where: { itemId, status: 'approved' }, orderBy: { number: 'desc' }, select: { number: true } });
      if (approved) {
        await enqueueSyncJob(tx, ctx.tenantId, { projectId, itemId, kind: 'push_item', dedupeKey: `push:${itemId}:v${approved.number}`, payload: { version: approved.number, linked: true }, createdById: ctx.userId });
      }
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.linked_to_ticket',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { tool: mapping.tool, code: item.code, ticketId: ticket.id, toolProject: mapping.externalProjectName, willSend: approved?.number ?? null },
      });
    });
  }
}

/** The same value, whatever the tool did to its spacing or markup. */
function sameValue(connector: ToolConnector, sent: unknown, now: unknown) {
  if (typeof sent === 'number' || typeof now === 'number') return Number(sent) === Number(now);
  return connector.plainText(sent) === connector.plainText(now);
}
