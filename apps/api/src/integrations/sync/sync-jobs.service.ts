import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { PrismaService } from '../../db/prisma.service.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { GitHubError } from '../github/github-client.js';
import type { ToolConnector, ToolFailure } from '../project-tools/connector.js';
import { APP_CONFIG, SYNC_HANDLERS, TOOL_CONNECTORS } from '../../tokens.js';
import { NEEDS_A_PERSON, SYNC_KINDS, SyncError, TOOL_JOBS, backoffSeconds, type SyncHandlers, type SyncKind } from './handlers.js';

/** How long a claimed job may run before another worker may take it over. */
const LOCK_MINUTES = 10;
const BATCH = 20;
/** A tool that names how long to wait is waited for, however often it does, until a job is this old. */
const WAIT_HOURS = 24;

const JOB_FIELDS = {
  id: true,
  itemId: true,
  kind: true,
  tool: true,
  status: true,
  attempts: true,
  maxAttempts: true,
  nextRunAt: true,
  startedAt: true,
  finishedAt: true,
  result: true,
  errorCode: true,
  errorMessage: true,
  resolvedById: true,
  resolutionNote: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface EnqueueInput {
  projectId: string;
  itemId?: string | null;
  kind: SyncKind;
  /** What the job does, for example `push:<itemId>:v3`: one waiting or running job per key. */
  dedupeKey: string;
  payload?: Record<string, unknown>;
  createdById: string;
  /** When to run it; now by default. */
  runAt?: Date;
}

/**
 * Adds a job in the caller's transaction, so it only exists if what asked
 * for it (an approval) is saved. While a job with the same key is waiting or
 * running, that job is returned instead: asking twice never makes two.
 */
export async function enqueueSyncJob(tx: Tx, tenantId: string, input: EnqueueInput): Promise<{ id: string; created: boolean }> {
  if (!SYNC_KINDS.includes(input.kind)) throw new Error(`unknown sync kind ${input.kind}`);
  const id = randomUUID();
  const runAt = input.runAt ?? new Date();
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO sync_jobs (id, tenant_id, project_id, item_id, kind, tool, dedupe_key, payload, next_run_at, created_by)
    VALUES (${id}::uuid, ${tenantId}::uuid, ${input.projectId}::uuid, ${input.itemId ?? null}::uuid, ${input.kind},
            (SELECT project_tool FROM projects WHERE ${TOOL_JOBS.includes(input.kind)} AND tenant_id = ${tenantId}::uuid AND id = ${input.projectId}::uuid), ${input.dedupeKey},
            ${JSON.stringify(input.payload ?? {})}::jsonb, ${runAt}, ${input.createdById}::uuid)
    ON CONFLICT (tenant_id, dedupe_key) WHERE status IN ('queued', 'running') DO NOTHING
    RETURNING id`;
  if (inserted.length) return { id, created: true };
  const existing = await tx.syncJob.findFirstOrThrow({ where: { dedupeKey: input.dedupeKey, status: { in: ['queued', 'running'] } }, select: { id: true } });
  return { id: existing.id, created: false };
}

/**
 * Sync jobs (Epic 6, F6.4): every sync runs as a background
 * job that is safe to retry (US-611), shown on a status page with plain
 * failures, a retry button and a manual fix (US-612). Each company's jobs
 * run in that company's own context (US-613).
 */
@Injectable()
export class SyncJobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SyncJobsService.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SYNC_HANDLERS) private readonly handlers: SyncHandlers,
    @Inject(TOOL_CONNECTORS) private readonly connectors: ToolConnector[],
  ) {}

  onApplicationBootstrap() {
    const seconds = this.config.SYNC_JOB_SECONDS;
    if (!seconds) return;
    this.timer = setInterval(() => void this.tick(), seconds * 1000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.runDue();
    } catch (e) {
      this.logger.error(`sync jobs failed: ${String(e)}`);
    } finally {
      this.running = false;
    }
  }

  /** See enqueueSyncJob. */
  enqueue(tx: Tx, tenantId: string, input: EnqueueInput) {
    return enqueueSyncJob(tx, tenantId, input);
  }

  /** Runs the jobs that are due, company by company; returns how many ran. */
  async runDue(now = new Date()) {
    const companies = await this.prisma.$queryRaw<{ id: string }[]>`SELECT app.company_ids() AS id`;
    let ran = 0;
    for (const { id: tenantId } of companies) {
      const claimed = await this.db.withTenant({ tenantId }, (tx) => this.claim(tx, now));
      // In the order they were due: a parent queued for its child runs first.
      claimed.sort((a, b) => a.next_run_at.getTime() - b.next_run_at.getTime());
      for (const job of claimed) {
        await this.runOne(tenantId, job);
        ran++;
      }
    }
    return ran;
  }

  /**
   * Takes due jobs, and jobs whose worker stopped (lock expired), so that
   * two workers never run the same job at the same time.
   */
  private claim(tx: Tx, now: Date) {
    return tx.$queryRaw<{ id: string; project_id: string; item_id: string | null; kind: SyncKind; payload: Record<string, unknown>; attempts: number; max_attempts: number; created_by: string; next_run_at: Date; created_at: Date }[]>`
      UPDATE sync_jobs SET status = 'running', attempts = attempts + 1, started_at = ${now},
             locked_until = ${now}::timestamptz + make_interval(mins => ${LOCK_MINUTES}), updated_at = ${now}
       WHERE id IN (
         SELECT id FROM sync_jobs
          WHERE ((status = 'queued' AND next_run_at <= ${now})
             OR (status = 'running' AND locked_until < ${now}))
            -- One job per item at a time: another worker may be sending it.
            AND NOT EXISTS (SELECT 1 FROM sync_jobs r
                             WHERE r.item_id = sync_jobs.item_id AND r.id <> sync_jobs.id
                               AND r.status = 'running' AND r.locked_until >= ${now})
            -- A ticket of the item may have been made without an answer: only that job's next try may look for it.
            AND NOT EXISTS (SELECT 1 FROM sync_jobs h
                             WHERE h.item_id = sync_jobs.item_id AND h.id <> sync_jobs.id
                               AND h.status = 'queued' AND h.hold_item AND h.next_run_at > ${now})
          ORDER BY next_run_at
          LIMIT ${BATCH}
          FOR UPDATE SKIP LOCKED)
      RETURNING id, project_id, item_id, kind, payload, attempts, max_attempts, created_by, next_run_at, created_at`;
  }

  private async runOne(tenantId: string, job: Awaited<ReturnType<SyncJobsService['claim']>>[number]) {
    const ctx: TenantContext = { tenantId, tenantAdmin: false, userId: job.created_by, email: '', platformOperator: false, correlationId: `sync-${job.id}` };
    let result: Record<string, unknown> | null = null;
    let failure: ToolFailure | null = null;
    const handler = this.handlers[job.kind];
    try {
      if (!handler) throw new SyncError('NO_HANDLER', `No sync is set up for ${job.kind} yet.`, false);
      result = (await handler({ id: job.id, tenantId, projectId: job.project_id, itemId: job.item_id, kind: job.kind, payload: job.payload, attempt: job.attempts, ctx })) ?? {};
    } catch (e) {
      const ofTool = this.connectors.map((c) => c.failure(e)).find((f) => f) ?? null;
      failure = ofTool ?? describe(e);
      if (!ofTool && !(e instanceof SyncError) && !(e instanceof GitHubError)) this.logger.error(`sync job ${job.id} (${job.kind}) failed: ${String(e)}`);
    }
    const finishedAt = new Date();
    await this.db.withTenant({ tenantId }, async (tx) => {
      if (!failure) {
        await tx.syncJob.update({ where: { id: job.id }, data: { status: 'succeeded', holdItem: false, finishedAt, lockedUntil: null, result: (result ?? {}) as Prisma.InputJsonValue, errorCode: null, errorMessage: null } });
        return;
      }
      const asked = Boolean(failure.retryAfterSeconds && !failure.holdItem) && finishedAt.getTime() - job.created_at.getTime() < WAIT_HOURS * 3_600_000;
      const again = failure.retryable && (job.attempts < job.max_attempts || asked);
      await tx.syncJob.update({
        where: { id: job.id },
        data: {
          status: again ? 'queued' : 'failed',
          lockedUntil: null,
          nextRunAt: again ? new Date(finishedAt.getTime() + Math.max(backoffSeconds(job.attempts), failure.retryAfterSeconds ?? 0) * 1000) : undefined,
          finishedAt: again ? null : finishedAt,
          holdItem: again && Boolean(failure.holdItem),
          errorCode: failure.code,
          errorMessage: failure.message.slice(0, 1000),
        },
      });
      if (!again) {
        await this.audit.record(tx, {
          tenantId,
          actorUserId: null,
          action: 'sync_job.failed',
          recordType: 'SyncJob',
          recordId: job.id,
          correlationId: ctx.correlationId,
          details: { projectId: job.project_id, itemId: job.item_id, kind: job.kind, code: failure.code, attempts: job.attempts },
        });
      }
    });
  }

  // ----- US-612: the status page (project admin) -----

  async list(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(z.object({ status: z.enum(['queued', 'running', 'succeeded', 'failed', 'resolved']).optional() }), raw);
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const [jobs, counts] = await Promise.all([
        tx.syncJob.findMany({
          where: { projectId, ...(input.status ? { status: input.status } : {}) },
          orderBy: { createdAt: 'desc' },
          take: 100,
          select: { ...JOB_FIELDS, item: { select: { code: true, title: true } } },
        }),
        tx.syncJob.groupBy({ by: ['status'], where: { projectId }, _count: { _all: true } }),
      ]);
      const ids = [...new Set(jobs.flatMap((j) => [j.createdById, j.resolvedById].filter((x): x is string => Boolean(x))))];
      const people = ids.length ? await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } }) : [];
      const names = new Map(people.map((p) => [p.id, p.displayName]));
      return {
        counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
        jobs: jobs.map((j) => ({ ...j, createdByName: names.get(j.createdById) ?? null, resolvedByName: j.resolvedById ? (names.get(j.resolvedById) ?? null) : null })),
      };
    });
  }

  /** Runs a failed job again from the start, audited. */
  async retry(ctx: TenantContext, projectId: string, jobId: string) {
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const job = await this.failedJob(tx, projectId, jobId);
      const active = await tx.syncJob.findFirst({ where: { dedupeKey: job.dedupeKey, status: { in: ['queued', 'running'] } }, select: { id: true } });
      if (active) throw new ConflictException({ code: 'SYNC_ALREADY_WAITING', jobId: active.id });
      const n = await tx.syncJob.updateMany({ where: { id: job.id, status: 'failed' }, data: { status: 'queued', attempts: 0, nextRunAt: new Date(), finishedAt: null } });
      if (n.count !== 1) throw new ConflictException({ code: 'SYNC_NOT_FAILED' });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'sync_job.retried',
        recordType: 'SyncJob',
        recordId: job.id,
        correlationId: ctx.correlationId,
        details: { projectId, itemId: job.itemId, kind: job.kind, code: job.errorCode },
      });
      return tx.syncJob.findUniqueOrThrow({ where: { id: job.id }, select: JOB_FIELDS });
    });
  }

  /** Records that a person fixed it by hand, with what they did; audited. */
  async resolve(ctx: TenantContext, projectId: string, jobId: string, raw: unknown) {
    const input = parse(z.object({ note: z.string().trim().min(3).max(1000) }), raw);
    await this.permissions.assertProject(ctx, projectId, 'administer');
    return this.db.withTenant(ctx, async (tx) => {
      const job = await this.failedJob(tx, projectId, jobId);
      const n = await tx.syncJob.updateMany({
        where: { id: job.id, status: 'failed' },
        data: { status: 'resolved', resolvedById: ctx.userId, resolutionNote: input.note, finishedAt: new Date() },
      });
      if (n.count !== 1) throw new ConflictException({ code: 'SYNC_NOT_FAILED' });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'sync_job.resolved',
        recordType: 'SyncJob',
        recordId: job.id,
        correlationId: ctx.correlationId,
        details: { projectId, itemId: job.itemId, kind: job.kind, code: job.errorCode, note: input.note },
      });
      return tx.syncJob.findUniqueOrThrow({ where: { id: job.id }, select: JOB_FIELDS });
    });
  }

  private async failedJob(tx: Tx, projectId: string, jobId: string) {
    const job = await tx.syncJob.findFirst({ where: { id: jobId, projectId } });
    if (!job) throw new NotFoundException({ code: 'NOT_FOUND' });
    if (job.status !== 'failed') throw new ConflictException({ code: 'SYNC_NOT_FAILED', status: job.status });
    return job;
  }
}

function describe(e: unknown): ToolFailure {
  if (e instanceof SyncError) return { code: e.code, message: e.message, retryable: e.retryable && !NEEDS_A_PERSON.has(e.code) };
  if (e instanceof GitHubError) {
    const retryable = e.code === 'GITHUB_UNREACHABLE' || (e.code === 'GITHUB_ERROR' && (e.status === undefined || e.status === 429 || e.status >= 500));
    return { code: e.code === 'GITHUB_ERROR' && !retryable ? 'GITHUB_REJECTED' : e.code, message: e.message, retryable };
  }
  const code = (e as { response?: { code?: string } }).response?.code;
  if (code) return { code, message: code, retryable: !NEEDS_A_PERSON.has(code) };
  return { code: 'INTERNAL', message: 'Something went wrong on the platform; it will be tried again.', retryable: true };
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  return r.data;
}
