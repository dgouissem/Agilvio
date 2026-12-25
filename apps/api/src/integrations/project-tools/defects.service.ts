import { createHash } from 'node:crypto';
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
import { closedOnBoard, defectTag, runDefects, str, type RunDefect } from './defects.js';
import { ofTool, projectTool } from './tools.js';

const RUN_STAGE = 'qa_validation';
/** A save waits this long before its defects go, so a defect being typed is sent once. */
const DEFECT_SEND_DELAY_MS = 30_000;

/**
 * F15.2 Defects on the team's board (US-1505 and US-1506, decision Q2). A
 * defect saved in a QA validation is sent as a bug under the ticket of its
 * case's story (or the Feature's, for a defect with no case). The platform
 * is in charge of the bug's title, steps and severity; the tool of its state
 * and assignee, which come back with the project's read-back. A bug closed
 * on the board makes its defect count as fixed. A defect taken out of the
 * run gets the dp-removed label; its bug is never deleted.
 */
@Injectable()
export class ToolDefectsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly connectors: ToolConnectors,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Called in the save's transaction (US-1505): when the run's defects
   * changed and the project sends bugs, one job is queued a little later.
   */
  async onSaved(tx: Tx, ctx: TenantContext, item: { id: string; projectId: string; stage: string }, before: unknown, after: unknown) {
    if (item.stage !== RUN_STAGE) return null;
    const was = JSON.stringify(runDefects(before));
    const now = runDefects(after);
    if (was === JSON.stringify(now)) return null;
    const mapping = await this.connectors.readyToSend(tx, item.projectId);
    if (!mapping?.bugType) return null;
    // A defect taken out still needs its bug marked, so an empty list is sent too, once something was sent.
    if (!now.length && !(await tx.toolDefect.count({ where: { system: mapping.tool, runId: item.id, removedAt: null } }))) return null;
    return enqueueSyncJob(tx, ctx.tenantId, {
      projectId: item.projectId,
      itemId: item.id,
      kind: 'push_defects',
      // One job per list of defects: a later job finds the bugs up to date and calls nothing.
      dedupeKey: `defects:${item.id}:${createHash('sha256').update(JSON.stringify(now)).digest('hex').slice(0, 16)}`,
      payload: {},
      createdById: ctx.userId,
      runAt: new Date(Date.now() + (this.config.SYNC_JOB_SECONDS === 0 ? 0 : DEFECT_SEND_DELAY_MS)),
    });
  }

  /** The sync job handler for push_defects: sends what the run holds when the job runs; never a duplicate. */
  async push(job: SyncJobRun) {
    const ctx = job.ctx;
    if (!job.itemId) throw new SyncError('NO_ITEM', 'The job names no item.', false);
    const { mapping, run, version, strategy } = await this.db.withTenant(ctx, async (tx) => {
      const mapping = await mappingForJob(tx, job.projectId);
      const run = await tx.item.findFirst({ where: { id: job.itemId!, projectId: job.projectId }, select: { id: true, code: true, stage: true, projectId: true } });
      const version = run && (await tx.itemVersion.findFirst({ where: { itemId: run.id }, orderBy: { number: 'desc' }, select: { data: true, contentLanguage: true } }));
      const strategyId = str((version?.data as Record<string, unknown> | null)?.strategy);
      const strategy = strategyId
        ? await tx.itemVersion.findFirst({ where: { itemId: strategyId, status: 'approved', item: { projectId: job.projectId, stage: 'test_strategy' } }, orderBy: { number: 'desc' }, select: { data: true } })
        : null;
      return { mapping, run, version, strategy };
    });
    if (!mapping.bugType) throw new SyncError('BUGS_NOT_MAPPED', 'The project mapping sends no defects: pick a ticket type for defects.', false);
    if (!run || run.stage !== RUN_STAGE || !version) throw new SyncError('NO_ITEM', 'The item is not a QA validation.', false);

    const data = (version.data ?? {}) as Record<string, unknown>;
    const defects = runDefects(data);
    const rows = await this.db.withTenant(ctx, (tx) => tx.toolDefect.findMany({ where: { system: mapping.tool, runId: run.id } }));
    const byKey = new Map(rows.map((r) => [r.defectKey, r]));
    const kept = new Set(defects.map((d) => d.key));
    const dropped = rows.filter((r) => !kept.has(r.defectKey) && !r.removedAt && r.externalProject === mapping.externalProjectId);
    const language = version.contentLanguage === 'fr' ? 'fr' : 'en';
    const strategyData = (strategy?.data ?? {}) as Record<string, unknown>;
    const caseStory = new Map(
      (Array.isArray(strategyData.test_cases) ? strategyData.test_cases : []).flatMap((r) => {
        const row = (r ?? {}) as Record<string, unknown>;
        return str(row.id) && str(row.story) ? [[row.id as string, row.story as string] as const] : [];
      }),
    );
    const plan = defects.map((d) => {
      const story = d.caseKey ? (caseStory.get(d.caseKey) ?? null) : null;
      const hash = createHash('sha256')
        .update(JSON.stringify([d.title, d.severity, d.caseKey, story, str(data.build), str(data.environment), language, mapping.externalProjectId]))
        .digest('hex');
      return { defect: d, story, hash };
    });
    const todo = plan.filter((p) => {
      const row = byKey.get(p.defect.key);
      return !row || row.sentHash !== p.hash || row.removedAt || row.externalProject !== mapping.externalProjectId;
    });
    const counts = { created: 0, updated: 0, removed: 0, upToDate: plan.length - todo.length };
    if (!todo.length && !dropped.length) return counts;

    const session = await this.connectors.open(ctx, mapping);
    const type = await session.type(mapping.bugType);
    if (!type) throw typeGone(mapping, mapping.bugType);
    const parents = new Map<string, { ticketId: string; storyId: string | null }>();

    for (const { defect, story, hash } of todo) {
      const parentKey = story ?? '';
      if (!parents.has(parentKey)) parents.set(parentKey, await this.parent(ctx, mapping, run.id, story, str(strategyData.feature)));
      const parent = parents.get(parentKey)!;
      const row = byKey.get(defect.key);
      const label = defectTag(run.id, defect.key);
      const ticketId = row?.externalProject === mapping.externalProjectId ? row.ticketId : await session.find(label);
      const ticket = await session.sendDefect({
        type,
        label,
        parentId: parent.ticketId,
        ticketId,
        link: `${this.config.WEB_ORIGIN}/projects/${run.projectId}/items/${run.id}`,
        language,
        defect,
        run: { code: run.code, build: str(data.build), environment: str(data.environment) },
      });
      counts[ticketId ? 'updated' : 'created']++;
      // Recorded straight away, so a retry after a stop finds it.
      await this.db.withTenant(ctx, (tx) => this.save(tx, ctx, run, defect, parent.storyId, hash, mapping, session.url(ticket.id), ticket));
    }

    for (const row of dropped) {
      await session.markRemoved(row.ticketId, type, 'tag');
      await this.db.withTenant(ctx, (tx) => tx.toolDefect.update({ where: { id: row.id }, data: { removedAt: new Date() } }));
      counts.removed++;
    }

    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: null,
        action: 'qa_validation.defects_sent_to_tool',
        recordType: 'Item',
        recordId: run.id,
        correlationId: ctx.correlationId,
        details: { tool: mapping.tool, code: run.code, toolProject: mapping.externalProjectName, ...counts },
      }),
    );
    return counts;
  }

  /** The ticket a defect's bug goes under: its case's story, else the strategy's Feature. */
  private async parent(ctx: TenantContext, mapping: ProjectMapping, runId: string, storyCode: string | null, featureId: string | null) {
    const { storyId, ticketId } = await this.db.withTenant(ctx, async (tx) => {
      const story = storyCode ? await tx.item.findFirst({ where: { projectId: mapping.projectId, code: storyCode, stage: 'user_story' }, select: { id: true } }) : null;
      const itemId = story?.id ?? featureId;
      if (!itemId) throw new SyncError('NO_ITEM', 'The defect has no story and the strategy no Feature.', false);
      return { storyId: story?.id ?? null, ticketId: await parentTicket(tx, ctx, mapping, itemId, { forDefects: runId }) };
    });
    if (ticketId === 'queued') throw parentNotSent();
    if (!ticketId) throw new SyncError('NO_ITEM', 'The story or Feature has no approved version to send.', false);
    return { ticketId, storyId };
  }

  private async save(
    tx: Tx,
    ctx: TenantContext,
    run: { id: string; projectId: string },
    d: RunDefect,
    storyId: string | null,
    hash: string,
    mapping: ProjectMapping,
    url: string,
    ticket: Ticket,
  ) {
    const data = {
      title: d.title.slice(0, 300),
      severity: d.severity,
      caseKey: d.caseKey,
      storyId,
      ticketId: ticket.id,
      url,
      externalProject: mapping.externalProjectId,
      sentHash: hash,
      sentAt: new Date(),
      removedAt: null,
      ...defectBoard(ticket),
    };
    await tx.toolDefect.upsert({
      where: { tenantId_runId_defectKey_system: { system: mapping.tool, tenantId: ctx.tenantId, runId: run.id, defectKey: d.key } },
      create: { tenantId: ctx.tenantId, system: mapping.tool, projectId: run.projectId, runId: run.id, defectKey: d.key, ...data },
      update: data,
    });
  }

  /** US-1506: reads a project's bugs back; called by the project's read-back job. */
  async readBack(ctx: TenantContext, mapping: ProjectMapping, session: ToolSession, changed: Changed = null) {
    const all = await this.db.withTenant(ctx, (tx) =>
      tx.toolDefect.findMany({ where: { system: mapping.tool, projectId: mapping.projectId, externalProject: mapping.externalProjectId }, select: { id: true, ticketId: true, boardRev: true, readAt: true, missing: true } }),
    );
    const [rows, same] = toRead(all, (r) => r.ticketId, changed);
    const found = byAskedId(rows.length ? await session.read(rows.map((r) => r.ticketId)) : []);
    let changes = 0;
    let missing = 0;
    await this.db.withTenant(ctx, async (tx) => {
      if (same.length) await tx.toolDefect.updateMany({ where: { id: { in: same } }, data: { readAt: new Date() } });
      for (const row of rows) {
        const ticket = found.get(row.ticketId);
        if (!ticket) {
          missing++;
          if (!row.missing) await tx.toolDefect.update({ where: { id: row.id }, data: { missing: true, readAt: new Date() } });
          continue;
        }
        if (row.boardRev !== ticket.rev) changes++;
        await tx.toolDefect.update({ where: { id: row.id }, data: { ...defectBoard(ticket), ...(ticket.foundAs ? { ticketId: ticket.id, url: session.url(ticket.id) } : {}), readAt: new Date(), missing: false } });
      }
    });
    return { read: found.size, changed: changes, missing };
  }

  /** A run's defects as the board shows them (US-1506), for the run's page. */
  async forRun(tx: Tx, projectId: string, runId: string) {
    const rows = await tx.toolDefect.findMany({
      where: { runId },
      orderBy: { sentAt: 'asc' },
      select: { system: true, defectKey: true, title: true, severity: true, ticketId: true, url: true, removedAt: true, boardState: true, boardDone: true, boardAssignee: true, readAt: true, missing: true },
    });
    return ofTool(rows, await projectTool(tx, projectId))
      .map(({ boardDone, ...r }) => ({ ...r, fixedOnBoard: closedOnBoard({ ...r, boardDone }) }))
      .sort((a, b) => a.defectKey.localeCompare(b.defectKey));
  }
}

/** What the tool is in charge of (US-1506). */
const defectBoard = (t: Ticket) => ({ boardRev: t.rev, boardState: t.board.state, boardDone: t.board.done ?? null, boardAssignee: t.board.assignee, boardChangedAt: t.changedAt });
