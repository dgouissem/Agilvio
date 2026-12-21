/**
 * Epic 5, F5.1: the AI adapter (US-502), the company and project switches
 * (US-503) and the prompt version on every AIRequest (US-504).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AiService } from '../src/ai/ai.service.js';
import { AiProviderError } from '../src/ai/provider.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
import {
  addToProjects,
  apiRoleClient,
  auditEvents,
  createCompany,
  createIssuer,
  createPerson,
  createTestApp,
  FakeFileStore,
  FakeMailer,
  FakeProvisioner,
  ownerPrisma,
  type Company,
} from './helpers.js';

const owner = ownerPrisma();
const provider = new FakeAiProvider({ dataTermsVersion: '2026-12', dataTermsUrl: 'https://provider.example/terms' });
let app: INestApplication;
let acme: Company;
let globex: Company;
let adminToken: string;
let globexAdminToken: string;
let pat: { userId: string; token: string }; // project admin, not a tenant admin
let issuer: Awaited<ReturnType<typeof createIssuer>>;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const ctxFor = (tenantId: string, userId: string): TenantContext => ({
  correlationId: randomUUID(),
  userId,
  email: 'x@example.test',
  platformOperator: false,
  tenantId,
  tenantAdmin: false,
});

const aiRequests = (tenantId: string) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return tx.aiRequest.findMany({ orderBy: { createdAt: 'desc' } });
  });

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), provider);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdminToken = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  pat = await createPerson(owner, issuer, acme.tenantId, 'Pat Projectadmin');
  await addToProjects(owner, acme.tenantId, pat.userId, [acme.projectIds[0]], ['product_owner'], true);
  await addToProjects(owner, acme.tenantId, pat.userId, [acme.projectIds[1]], ['product_owner']);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-503 company switch', () => {
  it('is off by default, and shows the provider and its data terms to tenant admins', async () => {
    const tenant = await http().get('/api/v1/tenant').set(as(adminToken)).expect(200);
    expect(tenant.body.settings.aiEnabled).toBe(false);
    const res = await http().get('/api/v1/tenant/ai').set(as(adminToken)).expect(200);
    expect(res.body).toMatchObject({
      configured: true,
      enabled: false,
      acceptedTerms: null,
      provider: { id: 'fake', dataTermsVersion: '2026-12', dataTermsUrl: 'https://provider.example/terms' },
    });
  });

  it('refuses AI requests while off', async () => {
    await expect(app.get(AiService).run(ctxFor(acme.tenantId, acme.adminUserId), { purpose: 'test', promptId: 'connection-test' })).rejects.toMatchObject({
      response: { code: 'AI_OFF' },
    });
  });

  it('is for tenant admins only', async () => {
    await http().get('/api/v1/tenant/ai').set(as(pat.token)).expect(403);
    await http().put('/api/v1/tenant/ai').set(as(pat.token)).send({ enabled: true, termsVersion: '2026-12' }).expect(403);
    await http().post('/api/v1/tenant/ai/test').set(as(pat.token)).expect(403);
  });

  it('needs the current data terms to be accepted before switching on', async () => {
    const missing = await http().put('/api/v1/tenant/ai').set(as(adminToken)).send({ enabled: true }).expect(400);
    expect(missing.body.code).toBe('AI_TERMS_NOT_ACCEPTED');
    const old = await http().put('/api/v1/tenant/ai').set(as(adminToken)).send({ enabled: true, termsVersion: '2025-01' }).expect(400);
    expect(old.body.code).toBe('AI_TERMS_NOT_ACCEPTED');
  });

  it('switches on, keeps the terms accepted and audits the change', async () => {
    const res = await http().put('/api/v1/tenant/ai').set(as(adminToken)).send({ enabled: true, termsVersion: '2026-12' }).expect(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.acceptedTerms).toMatchObject({ provider: 'fake', termsVersion: '2026-12', acceptedBy: acme.adminUserId });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({
      action: 'tenant.ai_switched',
      recordType: 'TenantSettings',
      actorUserId: acme.adminUserId,
      details: { enabled: true, provider: 'fake', termsVersion: '2026-12' },
    });
  });

  it("does not switch another company's AI on", async () => {
    const res = await http().get('/api/v1/tenant/ai').set(as(globexAdminToken, globex.tenantId)).expect(200);
    expect(res.body.enabled).toBe(false);
    await expect(app.get(AiService).run(ctxFor(globex.tenantId, globex.adminUserId), { purpose: 'test', promptId: 'connection-test' })).rejects.toMatchObject({
      response: { code: 'AI_OFF' },
    });
  });
});

describe('US-503 project switch', () => {
  it('lets a tenant admin keep AI out of one project, audited', async () => {
    const [mob, crm] = acme.projectIds;
    await http().put(`/api/v1/projects/${mob}/ai`).set(as(pat.token)).send({ enabled: false }).expect(403);
    const res = await http().put(`/api/v1/projects/${mob}/ai`).set(as(adminToken)).send({ enabled: false }).expect(200);
    expect(res.body).toEqual({ id: mob, aiEnabled: false });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'project.ai_switched', recordType: 'Project', recordId: mob, details: { enabled: false } });

    const ai = app.get(AiService);
    const ctx = ctxFor(acme.tenantId, pat.userId);
    await expect(ai.run(ctx, { purpose: 'test', promptId: 'connection-test', projectId: mob })).rejects.toMatchObject({
      response: { code: 'AI_OFF_FOR_PROJECT' },
    });
    await expect(ai.run(ctx, { purpose: 'test', promptId: 'connection-test', projectId: crm })).resolves.toMatchObject({ finish: 'done' });
    const project = await http().get(`/api/v1/projects/${mob}`).set(as(pat.token)).expect(200);
    expect(project.body.aiEnabled).toBe(false);

    await http().put(`/api/v1/projects/${mob}/ai`).set(as(adminToken)).send({ enabled: true }).expect(200);
  });

  it("can't reach another company's project", async () => {
    await http().put(`/api/v1/projects/${globex.projectIds[0]}/ai`).set(as(adminToken)).send({ enabled: false }).expect(404);
  });
});

describe('US-502 and US-504 requests through the adapter', () => {
  it('tests the connection and logs the request with its prompt version', async () => {
    const res = await http().post('/api/v1/tenant/ai/test').set(as(adminToken)).expect(200);
    expect(res.body).toMatchObject({ ok: true, provider: 'fake', model: 'fake-1' });
    const asked = provider.asked[provider.asked.length - 1];
    expect(asked.system).toContain('Answer with the single word OK');
    const [row] = await aiRequests(acme.tenantId);
    expect(row).toMatchObject({
      id: res.body.requestId,
      userId: acme.adminUserId,
      purpose: 'connection_test',
      promptId: 'connection-test',
      promptVersion: 1,
      provider: 'fake',
      model: 'fake-1',
      outcome: 'ok',
      sources: [{ kind: 'none' }],
    });
  });

  it('records tokens and cost from the configured prices', async () => {
    provider.reply({ text: 'Draft', inputTokens: 1000, outputTokens: 500 });
    const r = await app.get(AiService).run(ctxFor(acme.tenantId, pat.userId), {
      purpose: 'blind_test',
      promptId: 'blind-test-draft',
      values: { language: 'English', code: 'BR-1', title: 'Book meetings', text: 'Customers want to book online.' },
      projectId: acme.projectIds[0],
      sources: [{ kind: 'item_version', code: 'BR-1', versionNumber: 1 }],
    });
    expect(r).toMatchObject({ text: 'Draft', promptId: 'blind-test-draft', promptVersion: 1 });
    const asked = provider.asked[provider.asked.length - 1];
    expect(asked.system).toContain('Rules that never change'); // the shared house rules are included
    expect(asked.user).toContain('<material>');
    const [row] = await aiRequests(acme.tenantId);
    // 1000 input tokens at 2 EUR and 500 output tokens at 10 EUR per million
    expect(Number(row.costEur)).toBeCloseTo(0.007, 6);
    expect(row).toMatchObject({ inputTokens: 1000, outputTokens: 500, projectId: acme.projectIds[0], sources: [{ kind: 'item_version', code: 'BR-1', versionNumber: 1 }] });
  });

  it('logs refusals, truncation and failures too', async () => {
    const ai = app.get(AiService);
    const ctx = ctxFor(acme.tenantId, pat.userId);
    provider.reply({ text: '', finish: 'refused' });
    await expect(ai.run(ctx, { purpose: 'test', promptId: 'connection-test' })).resolves.toMatchObject({ finish: 'refused' });
    provider.reply(new AiProviderError('RATE_LIMITED', 'busy'));
    await expect(ai.run(ctx, { purpose: 'test', promptId: 'connection-test' })).rejects.toMatchObject({ response: { code: 'AI_RATE_LIMITED' } });
    const [failed, refused] = await aiRequests(acme.tenantId);
    expect(failed).toMatchObject({ outcome: 'failed', errorCode: 'RATE_LIMITED', inputTokens: 0 });
    expect(refused).toMatchObject({ outcome: 'refused' });
  });

  it('keeps each company to its own requests, and the API role can neither change nor delete them', async () => {
    expect(await aiRequests(globex.tenantId)).toEqual([]);
    const client = await apiRoleClient();
    try {
      await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [acme.tenantId]);
      await expect(client.query(`UPDATE ai_requests SET cost_eur = 0`)).rejects.toThrow(/permission denied/);
      await expect(client.query(`DELETE FROM ai_requests`)).rejects.toThrow(/permission denied/);
      await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [globex.tenantId]);
      const { rows } = await client.query(`SELECT count(*)::int AS n FROM ai_requests`);
      expect(rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });
});

describe('AI not configured (AI_PROVIDER=off)', () => {
  let offApp: INestApplication;
  beforeAll(async () => {
    offApp = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), null);
  });
  afterAll(() => offApp.close());

  it('says so, and AI can not be switched on', async () => {
    const http2 = () => request(offApp.getHttpServer());
    const status = await http2().get('/api/v1/tenant/ai').set(as(adminToken)).expect(200);
    expect(status.body).toMatchObject({ configured: false, provider: null });
    const res = await http2().put('/api/v1/tenant/ai').set(as(adminToken)).send({ enabled: true, termsVersion: '1' }).expect(409);
    expect(res.body.code).toBe('AI_NOT_CONFIGURED');
    await http2().post('/api/v1/tenant/ai/test').set(as(adminToken)).expect(503);
  });
});
