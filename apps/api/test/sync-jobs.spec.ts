/**
 * Epic 6, F6.4 Reliability and monitoring: background sync jobs that are
 * safe to retry (US-611), the status page with retry and manual fix
 * (US-612), and one company's jobs never touching another's connection
 * (US-613).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { AdoError } from '../src/integrations/azure-devops/ado-client.js';
import { AzureDevOpsService } from '../src/integrations/azure-devops/azure-devops.service.js';
import { SyncError, type SyncHandlers, type SyncJobRun } from '../src/integrations/sync/handlers.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import {
  addToProjects,
  auditEvents,
  createCompany,
  createIssuer,
  createPerson,
  createTestApp,
  FakeFileStore,
  FakeMailer,
  FakeProvisioner,
  FakeSecretStore,
  ownerPrisma,
  type Company,
} from './helpers.js';

const owner = ownerPrisma();
const runs: { jobId: string; tenantId: string; ctxTenant: string; organizationUrl: string; attempt: number }[] = [];
let ado: AzureDevOpsService;

/** A stand-in "send" whose behaviour the job's payload chooses. */
const handlers: SyncHandlers = {
  push_item: async (job: SyncJobRun) => {
    const { target } = await ado.target(job.ctx);
    runs.push({ jobId: job.id, tenantId: job.tenantId, ctxTenant: job.ctx.tenantId, organizationUrl: target.organizationUrl, attempt: job.attempt });
    const mode = job.payload.mode;
    if (mode === 'flaky' && job.attempt < 3) throw new AdoError('ADO_UNREACHABLE', 'Azure DevOps could not be reached.');
    if (mode === 'busy' && job.attempt < 2) throw new AdoError('ADO_ERROR', 'Azure DevOps answered 429.', 429);
    if (mode === 'refused') throw new AdoError('ADO_SIGN_IN_FAILED', 'Azure DevOps did not accept the credentials.', 401);
    if (mode === 'rejected') throw new AdoError('ADO_ERROR', 'Azure DevOps answered 400.', 400);
    if (mode === 'crash') throw new Error('boom');
    if (mode === 'needs-mapping') throw new SyncError('NOT_MAPPED', 'The project is not mapped to Azure DevOps.', true);
    return { workItemId: 42 };
  },
};

let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let jobs: SyncJobsService;
let db: TenantDb;
let acme: Company;
let globex: Company;
let acmeAdmin: string;
let globexAdmin: string;
let pam: { userId: string; token: string };
let bea: { userId: string; token: string };
let mob: string;
let glx: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const asTenant = <T>(tenantId: string, fn: Parameters<TenantDb['withTenant']>[1] extends (tx: infer X) => Promise<unknown> ? (tx: X) => Promise<T> : never) =>
  db.withTenant({ tenantId }, fn as never) as Promise<T>;
const enqueue = (tenantId: string, projectId: string, key: string, payload: Record<string, unknown>, createdById: string, kind: 'push_item' | 'pull_changes' = 'push_item') =>
  asTenant(tenantId, (tx) => jobs.enqueue(tx as never, tenantId, { projectId, kind, dedupeKey: key, payload, createdById }));
const job = (tenantId: string, id: string) => asTenant(tenantId, (tx) => (tx as never as { syncJob: { findUniqueOrThrow: (a: object) => Promise<Record<string, unknown>> } }).syncJob.findUniqueOrThrow({ where: { id } }));
const later = (seconds: number) => new Date(Date.now() + seconds * 1000);

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { secrets: new FakeSecretStore(), syncHandlers: handlers });
  jobs = app.get(SyncJobsService);
  ado = app.get(AzureDevOpsService);
  db = app.get(TenantDb);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  [mob] = acme.projectIds;
  [glx] = globex.projectIds;
  acmeAdmin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  pam = await createPerson(owner, issuer, acme.tenantId, 'Pam Admin');
  await addToProjects(owner, acme.tenantId, pam.userId, [mob], ['scrum_master'], true);
  bea = await createPerson(owner, issuer, acme.tenantId, 'Bea Analyst');
  await addToProjects(owner, acme.tenantId, bea.userId, [mob], ['business_analyst']);
  for (const [token, tenantId, org] of [[acmeAdmin, acme.tenantId, 'acme-bank'], [globexAdmin, globex.tenantId, 'globex']] as const) {
    await http().put('/api/v1/tenant/azure-devops').set(as(token, tenantId)).send({ organizationUrl: `https://dev.azure.com/${org}`, authMethod: 'pat', secret: `${org}-token-value` }).expect(200);
  }
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-611 background jobs, safe to retry', () => {
  it('asking twice for the same sync gives one job', async () => {
    const a = await enqueue(acme.tenantId, mob, 'push:once', { mode: 'ok' }, pam.userId);
    const b = await enqueue(acme.tenantId, mob, 'push:once', { mode: 'ok' }, pam.userId);
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false });
    await jobs.runDue();
    expect(await job(acme.tenantId, a.id)).toMatchObject({ status: 'succeeded', attempts: 1, result: { workItemId: 42 }, errorCode: null });
    // Done: nothing runs again, and a new request is a new job.
    expect(await jobs.runDue()).toBe(0);
    expect((await enqueue(acme.tenantId, mob, 'push:once', { mode: 'ok' }, pam.userId)).created).toBe(true);
    await jobs.runDue();
  });

  it('tries again with back-off when Azure DevOps is not reachable or busy', async () => {
    const { id } = await enqueue(acme.tenantId, mob, 'push:flaky', { mode: 'flaky' }, pam.userId);
    await jobs.runDue();
    const first = await job(acme.tenantId, id);
    expect(first).toMatchObject({ status: 'queued', attempts: 1, errorCode: 'ADO_UNREACHABLE' });
    const wait = ((first.nextRunAt as Date).getTime() - Date.now()) / 1000;
    expect(wait).toBeGreaterThan(50);
    expect(wait).toBeLessThanOrEqual(60);
    // Not due yet: nothing runs.
    expect(await jobs.runDue()).toBe(0);
    await jobs.runDue(later(61));
    expect(await job(acme.tenantId, id)).toMatchObject({ status: 'queued', attempts: 2 });
    await jobs.runDue(later(61 + 121));
    expect(await job(acme.tenantId, id)).toMatchObject({ status: 'succeeded', attempts: 3, errorCode: null });

    const busy = await enqueue(acme.tenantId, mob, 'push:busy', { mode: 'busy' }, pam.userId);
    await jobs.runDue();
    expect(await job(acme.tenantId, busy.id)).toMatchObject({ status: 'queued', errorCode: 'ADO_ERROR' });
    await jobs.runDue(later(61));
    expect(await job(acme.tenantId, busy.id)).toMatchObject({ status: 'succeeded' });
  });

  it('stops at once when a person has to fix something, and logs it', async () => {
    const refused = await enqueue(acme.tenantId, mob, 'push:refused', { mode: 'refused' }, pam.userId);
    const mapping = await enqueue(acme.tenantId, mob, 'push:mapping', { mode: 'needs-mapping' }, pam.userId);
    const rejected = await enqueue(acme.tenantId, mob, 'push:rejected', { mode: 'rejected' }, pam.userId);
    await jobs.runDue();
    expect(await job(acme.tenantId, refused.id)).toMatchObject({ status: 'failed', attempts: 1, errorCode: 'ADO_SIGN_IN_FAILED' });
    expect(await job(acme.tenantId, mapping.id)).toMatchObject({ status: 'failed', attempts: 1, errorCode: 'NOT_MAPPED' });
    expect(await job(acme.tenantId, rejected.id)).toMatchObject({ status: 'failed', attempts: 1, errorCode: 'ADO_REJECTED' });
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.filter((e) => e.action === 'sync_job.failed').map((e) => e.recordId)).toEqual(expect.arrayContaining([refused.id, mapping.id, rejected.id]));
  });

  it('gives up after the last try on a platform error', async () => {
    const { id } = await enqueue(acme.tenantId, mob, 'push:crash', { mode: 'crash' }, pam.userId);
    let at = 0;
    for (let i = 0; i < 6; i++) {
      await jobs.runDue(later(at));
      at += 3700;
    }
    expect(await job(acme.tenantId, id)).toMatchObject({ status: 'failed', attempts: 6, errorCode: 'INTERNAL' });
  });

  it('a job whose worker stopped is taken over once its lock runs out', async () => {
    const { id } = await enqueue(acme.tenantId, mob, 'push:stuck', { mode: 'ok' }, pam.userId);
    await asTenant(acme.tenantId, (tx) => (tx as never as { $executeRaw: (s: TemplateStringsArray, ...v: unknown[]) => Promise<number> }).$executeRaw`UPDATE sync_jobs SET status = 'running', attempts = 1, locked_until = now() + interval '5 minutes' WHERE id = ${id}::uuid`);
    expect(await jobs.runDue()).toBe(0);
    await jobs.runDue(later(11 * 60));
    expect(await job(acme.tenantId, id)).toMatchObject({ status: 'succeeded', attempts: 2 });
  });

  it('a kind with no sync set up yet fails with a clear code', async () => {
    const { id } = await enqueue(acme.tenantId, mob, 'pull:none', {}, pam.userId, 'pull_changes');
    await jobs.runDue();
    expect(await job(acme.tenantId, id)).toMatchObject({ status: 'failed', errorCode: 'NO_HANDLER' });
  });
});

describe('US-612 sync status page', () => {
  const url = (path = '') => `/api/v1/projects/${mob}/sync-jobs${path}`;

  it('lists failures for project admins, with counts', async () => {
    expect((await http().get(url()).set(as(bea.token))).status).toBe(403);
    const res = await http().get(url()).set(as(pam.token)).expect(200);
    expect(res.body.counts.failed).toBeGreaterThanOrEqual(4);
    const failed = await http().get(url('?status=failed')).set(as(pam.token)).expect(200);
    expect(failed.body.jobs.every((j: { status: string }) => j.status === 'failed')).toBe(true);
    expect(failed.body.jobs.find((j: { errorCode: string }) => j.errorCode === 'ADO_SIGN_IN_FAILED')).toMatchObject({ kind: 'push_item', createdByName: 'Pam Admin', errorMessage: 'Azure DevOps did not accept the credentials.' });
  });

  it('retries a failed job, audited; never two waiting for the same sync', async () => {
    const failed = (await http().get(url('?status=failed')).set(as(pam.token))).body.jobs.find((j: { errorCode: string }) => j.errorCode === 'ADO_REJECTED');
    expect((await http().post(url(`/${failed.id}/retry`)).set(as(bea.token))).status).toBe(403);
    const res = await http().post(url(`/${failed.id}/retry`)).set(as(pam.token)).expect(200);
    expect(res.body).toMatchObject({ status: 'queued', attempts: 0 });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'sync_job.retried', recordId: failed.id, details: { code: 'ADO_REJECTED' } });
    expect((await http().post(url(`/${failed.id}/retry`)).set(as(pam.token))).body.code).toBe('SYNC_NOT_FAILED');
  });

  it('records a manual fix with what was done, audited', async () => {
    const failed = (await http().get(url('?status=failed')).set(as(pam.token))).body.jobs.find((j: { errorCode: string }) => j.errorCode === 'NOT_MAPPED');
    expect((await http().post(url(`/${failed.id}/resolve`)).set(as(pam.token)).send({ note: '' })).status).toBe(400);
    const res = await http().post(url(`/${failed.id}/resolve`)).set(as(pam.token)).send({ note: 'Created the work item by hand: 1234' }).expect(200);
    expect(res.body).toMatchObject({ status: 'resolved', resolvedById: pam.userId, resolutionNote: 'Created the work item by hand: 1234' });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'sync_job.resolved', recordId: failed.id, details: { note: 'Created the work item by hand: 1234' } });
  });
});

describe('US-613 one company never touches another', () => {
  it("runs each job with its own company's connection and context", async () => {
    runs.length = 0;
    const a = await enqueue(acme.tenantId, mob, 'push:tenant-check', { mode: 'ok' }, pam.userId);
    const g = await enqueue(globex.tenantId, glx, 'push:tenant-check', { mode: 'ok' }, globex.adminUserId);
    await jobs.runDue();
    const byJob = new Map(runs.map((r) => [r.jobId, r]));
    expect(byJob.get(a.id)).toMatchObject({ tenantId: acme.tenantId, ctxTenant: acme.tenantId, organizationUrl: 'https://dev.azure.com/acme-bank' });
    expect(byJob.get(g.id)).toMatchObject({ tenantId: globex.tenantId, ctxTenant: globex.tenantId, organizationUrl: 'https://dev.azure.com/globex' });
  });

  it("does not show or let anyone act on another company's jobs", async () => {
    const theirs = (await http().get(`/api/v1/projects/${glx}/sync-jobs`).set(as(globexAdmin, globex.tenantId)).expect(200)).body.jobs;
    expect(theirs.length).toBeGreaterThan(0);
    expect((await http().get(`/api/v1/projects/${glx}/sync-jobs`).set(as(pam.token))).status).toBe(404);
    const mine = (await http().get(`/api/v1/projects/${mob}/sync-jobs?status=failed`).set(as(pam.token))).body.jobs[0];
    expect((await http().post(`/api/v1/projects/${glx}/sync-jobs/${mine.id}/retry`).set(as(globexAdmin, globex.tenantId))).status).toBe(404);
    // Even asked directly, a company's context does not see the other's rows.
    const seen = await asTenant(globex.tenantId, (tx) => (tx as never as { syncJob: { count: (a: object) => Promise<number> } }).syncJob.count({ where: { id: mine.id } }));
    expect(seen).toBe(0);
  });
});
