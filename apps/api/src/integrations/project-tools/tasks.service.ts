import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { APP_CONFIG } from '../../tokens.js';
import { SyncError, type SyncJobRun } from '../sync/handlers.js';
import { enqueueSyncJob } from '../sync/sync-jobs.service.js';
import { byAskedId, toRead, type Changed } from './changes.js';
import type { Ticket, ToolSession } from './connector.js';
import { mappingForJob, parentNotSent, parentTicket, ToolConnectors, typeGone, type ProjectMapping } from './connectors.js';
import { planTasks, taskTag, type PlanTask } from './tasks.js';
import { ofTool, projectTool } from './tools.js';

const PLAN_STAGE = 'development_preparation';

/**
 * F11.2 Tasks on the team's board (US-1105 to US-1107, decision Q3). When a
 * development plan is approved, one sync job sends its tasks under the
 * story's ticket. The platform is in charge of a task's title, description
 * and estimate; the tool of its state, assignee and remaining work, which
 * come back with the read-back (US-1106). A task a newer approved plan drops
 * is marked removed, never deleted.
 */
@Injectable()
export class ToolTasksService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly connectors: ToolConnectors,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Called in the approval's transaction: one job per plan version, when the project sends tasks. */
  async onApproved(tx: Tx, ctx: TenantContext, item: { id: string; projectId: string; stage: string }, version: number) {
    if (item.stage !== PLAN_STAGE) return null;
    if (!(await this.connectors.readyToSend(tx, item.projectId))?.taskType) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: item.projectId,
      itemId: item.id,
      kind: 'push_tasks',
      dedupeKey: `tasks:${item.id}:v${version}`,
      payload: { version },
      createdById: ctx.userId,
    });
  }

  /** The sync job handler for push_tasks: safe to run twice, never a duplicate (US-1105). */
  async push(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const { mapping, plan, version } = await this.db.withTenant(ctx, async (tx) => {
      const mapping = await mappingForJob(tx, job.projectId);
      const plan = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, code: true, stage: true, projectId: true } });
      const version = plan && (await tx.itemVersion.findFirst({ where: { itemId: plan.id, status: 'approved' }, orderBy: { number: 'desc' } }));
      return { mapping, plan, version };
    });
    if (!mapping.taskType) throw new SyncError('TASKS_NOT_MAPPED', 'The project mapping sends no tasks: pick a ticket type for tasks.', false);
    if (!plan || plan.stage !== PLAN_STAGE) throw new SyncError('NO_ITEM', 'The item is not a development plan.', false);
    if (!version) return { skipped: 'not_approved' };

    const storyTicket = await this.storyTicket(ctx, mapping, plan.id, version.data);
    const session = await this.connectors.open(ctx, mapping);
    const type = await session.type(mapping.taskType);
    if (!type) throw typeGone(mapping, mapping.taskType);

    const tasks = planTasks(version.data);
    const rows = await this.db.withTenant(ctx, (tx) => tx.toolTask.findMany({ where: { system: mapping.tool, planId: plan.id } }));
    const byKey = new Map(rows.map((r) => [r.taskKey, r]));
    const counts = { created: 0, updated: 0, removed: 0, upToDate: 0 };

    for (const task of tasks) {
      const row = byKey.get(task.key);
      const here = row?.externalProject === mapping.externalProjectId ? row : undefined;
      if (here && here.sentVersion >= version.number && !here.removedAt) {
        counts.upToDate++;
        continue;
      }
      const label = taskTag(plan.id, task.key);
      const ticketId = here?.ticketId ?? (await session.find(label));
      const ticket = await session.sendTask({
        type,
        label,
        parentId: storyTicket,
        ticketId,
        link: `${this.config.WEB_ORIGIN}/projects/${plan.projectId}/items/${plan.id}`,
        language: version.contentLanguage === 'fr' ? 'fr' : 'en',
        task,
        plan: { code: plan.code, version: version.number },
        wasRemoved: row?.removedHow === 'state',
      });
      counts[ticketId ? 'updated' : 'created']++;
      // Recorded straight away, so a retry after a stop finds it.
      await this.db.withTenant(ctx, (tx) => this.save(tx, ctx, plan, task, version.number, mapping, session.url(ticket.id), ticket));
    }

    // US-1107: tasks the approved plan no longer has.
    const kept = new Set(tasks.map((t) => t.key));
    for (const row of rows) {
      if (kept.has(row.taskKey) || row.removedAt || row.externalProject !== mapping.externalProjectId) continue;
      const how = await session.markRemoved(row.ticketId, type, 'state_or_tag');
      await this.db.withTenant(ctx, async (tx) => {
        await tx.toolTask.update({ where: { id: row.id }, data: { removedAt: new Date(), removedHow: how } });
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: null,
          action: 'task_ticket.removed',
          recordType: 'Item',
          recordId: plan.id,
          correlationId: ctx.correlationId,
          details: { tool: mapping.tool, code: plan.code, version: version.number, task: row.taskKey, ticketId: row.ticketId, how },
        });
      });
      counts.removed++;
    }

    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: 'plan.tasks_sent_to_tool',
        recordType: 'Item',
        recordId: plan.id,
        correlationId: ctx.correlationId,
        details: { tool: mapping.tool, code: plan.code, version: version.number, ticketId: storyTicket, toolProject: mapping.externalProjectName, ...counts },
      }),
    );
    return { version: version.number, storyTicket, ...counts };
  }

  private async storyTicket(ctx: TenantContext, mapping: ProjectMapping, planId: string, data: unknown) {
    const storyId = (data as Record<string, unknown> | null)?.story;
    if (typeof storyId !== 'string') throw new SyncError('NO_ITEM', 'The plan names no user story.', false);
    const ticket = await this.db.withTenant(ctx, (tx) => parentTicket(tx, ctx, mapping, storyId, { forTasks: planId }));
    if (ticket === 'queued') throw parentNotSent();
    if (!ticket) throw new SyncError('NO_ITEM', 'The user story has no approved version to send.', false);
    return ticket;
  }

  private async save(tx: Tx, ctx: TenantContext, plan: { id: string; projectId: string }, task: PlanTask, version: number, mapping: ProjectMapping, url: string, ticket: Ticket) {
    const data = {
      title: task.task.slice(0, 300),
      ticketId: ticket.id,
      url,
      externalProject: mapping.externalProjectId,
      sentVersion: version,
      sentAt: new Date(),
      removedAt: null,
      removedHow: null,
      ...taskBoard(ticket),
    };
    await tx.toolTask.upsert({
      where: { tenantId_planId_taskKey_system: { system: mapping.tool, tenantId: ctx.tenantId, planId: plan.id, taskKey: task.key } },
      create: { tenantId: ctx.tenantId, system: mapping.tool, projectId: plan.projectId, planId: plan.id, taskKey: task.key, ...data },
      update: data,
    });
  }

  /** US-1106: reads the tasks of a project back; called by the project's read-back job. */
  async readBack(ctx: TenantContext, mapping: ProjectMapping, session: ToolSession, changed: Changed = null) {
    const all = await this.db.withTenant(ctx, (tx) =>
      tx.toolTask.findMany({ where: { system: mapping.tool, projectId: mapping.projectId, externalProject: mapping.externalProjectId }, select: { id: true, ticketId: true, boardRev: true, readAt: true, missing: true } }),
    );
    const [rows, same] = toRead(all, (r) => r.ticketId, changed);
    const found = byAskedId(rows.length ? await session.read(rows.map((r) => r.ticketId)) : []);
    let changes = 0;
    let missing = 0;
    await this.db.withTenant(ctx, async (tx) => {
      if (same.length) await tx.toolTask.updateMany({ where: { id: { in: same } }, data: { readAt: new Date() } });
      for (const row of rows) {
        const ticket = found.get(row.ticketId);
        if (!ticket) {
          missing++;
          if (!row.missing) await tx.toolTask.update({ where: { id: row.id }, data: { missing: true, readAt: new Date() } });
          continue;
        }
        if (row.boardRev !== ticket.rev) changes++;
        await tx.toolTask.update({ where: { id: row.id }, data: { ...taskBoard(ticket), ...(ticket.foundAs ? { ticketId: ticket.id, url: session.url(ticket.id) } : {}), readAt: new Date(), missing: false } });
      }
    });
    return { read: found.size, changed: changes, missing };
  }

  /** The tasks of a plan as the board shows them (US-1106), for the plan's page. */
  async forPlan(tx: Tx, projectId: string, planId: string) {
    const rows = await tx.toolTask.findMany({
      where: { planId },
      orderBy: { sentAt: 'asc' },
      select: {
        system: true,
        taskKey: true,
        title: true,
        ticketId: true,
        url: true,
        sentVersion: true,
        removedAt: true,
        removedHow: true,
        boardState: true,
        boardAssignee: true,
        boardRemainingWork: true,
        readAt: true,
        missing: true,
      },
    });
    return ofTool(rows, await projectTool(tx, projectId)).sort((a, b) => a.taskKey.localeCompare(b.taskKey));
  }
}

/** What the tool is in charge of (US-1106). */
const taskBoard = (t: Ticket) => ({ boardRev: t.rev, boardState: t.board.state, boardDone: t.board.done ?? null, boardAssignee: t.board.assignee, boardRemainingWork: t.board.remainingWork, boardChangedAt: t.changedAt });
