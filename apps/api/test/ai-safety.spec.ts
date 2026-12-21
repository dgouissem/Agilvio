/**
 * Epic 5, F5.5: AI sees only what the person may see (US-516), every request
 * logged and reported by month (US-517), the AI service can't act in the
 * platform (US-518), and the monthly limit (US-519).
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AiService, monthStart } from '../src/ai/ai.service.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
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
  ownerPrisma,
  type Company,
} from './helpers.js';

const owner = ownerPrisma();
const provider = new FakeAiProvider();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let adminToken: string;
let globexAdmin: string;
type Person = { userId: string; token: string };
let paula: Person; // product owner on MOB
let dev: Person; // developer on MOB (view only)
let otto: Person; // in Acme, on CRM only
let mob: string;
let crm: string;
let approvedItem: string;
let draftItem: string;
let globexItem: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const ctx = (who: { userId: string }, tenantAdmin = false, tenantId = acme.tenantId): TenantContext => ({
  correlationId: randomUUID(),
  userId: who.userId,
  email: 'x@example.test',
  platformOperator: false,
  tenantId,
  tenantAdmin,
});
const ai = () => app.get(AiService);
const asOwner = <T>(tenantId: string, fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });

async function createItem(token: string, project: string, title: string, tenantId = acme.tenantId) {
  const res = await http().post(`/api/v1/projects/${project}/items`).set(as(token, tenantId)).send({ stage: 'business_request', title });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

/** Stands in for a finished review: the reviews flow has its own tests. */
const markApproved = (tenantId: string, id: string) =>
  asOwner(tenantId, async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });

/** Adds spending this month, as earlier AI requests would have. */
const spend = (tenantId: string, userId: string, costEur: number, at = new Date()) =>
  asOwner(tenantId, (tx) =>
    tx.aiRequest.create({
      data: { tenantId, userId, purpose: 'earlier', promptId: 'connection-test', promptVersion: 1, provider: 'fake', model: 'fake-1', costEur, outcome: 'ok', createdAt: at },
    }),
  );

const clearSpending = (tenantId: string) =>
  asOwner(tenantId, async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.erasing_tenant', ${tenantId}, true)`;
    await tx.$executeRaw`DELETE FROM ai_requests WHERE tenant_id = ${tenantId}::uuid`;
  });

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), provider);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  [mob, crm] = acme.projectIds;
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  const person = async (name: string, project: string, role: string) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
    return p;
  };
  paula = await person('Paula Owner', mob, 'product_owner');
  dev = await person('Dev Eloper', mob, 'developer');
  otto = await person('Otto Other', crm, 'product_owner');
  approvedItem = await createItem(paula.token, mob, 'Book meetings online');
  await markApproved(acme.tenantId, approvedItem);
  draftItem = await createItem(paula.token, mob, 'Draft only');
  globexItem = await createItem(globexAdmin, globex.projectIds[0], 'Globex secret', globex.tenantId);
  for (const c of [acme, globex]) {
    const t = c === acme ? adminToken : globexAdmin;
    await http().put('/api/v1/tenant/ai').set(as(t, c.tenantId)).send({ enabled: true, termsVersion: '1' }).expect(200);
  }
  // The project admin of the test companies is the company admin; take them off MOB's items.
  await asOwner(acme.tenantId, (tx) => tx.projectMembership.deleteMany({ where: { projectId: mob, userId: acme.adminUserId } }));
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-516 AI sees only what the person may see', () => {
  it('gives a project member the item, with its code and version as the source', async () => {
    const m = await ai().itemMaterial(ctx(dev), mob, approvedItem, { approvedOnly: true });
    expect(m).toMatchObject({ stage: 'business_request', title: 'Book meetings online', status: 'approved', source: { kind: 'item_version', id: approvedItem, versionNumber: 1 } });
    expect(m.source.code).toMatch(/^BR-/);
  });

  it('never uses a draft as an approved source', async () => {
    await expect(ai().itemMaterial(ctx(paula), mob, draftItem, { approvedOnly: true })).rejects.toMatchObject({ response: { code: 'NO_APPROVED_VERSION' } });
  });

  it("refuses another company's item, even by its exact id", async () => {
    await expect(ai().itemMaterial(ctx(paula), mob, globexItem)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await expect(ai().itemMaterial(ctx(paula), globex.projectIds[0], globexItem)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });

  it('refuses people who may not read the project, tenant admins included', async () => {
    await expect(ai().itemMaterial(ctx(otto), mob, approvedItem)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    // A tenant admin who is not on the project can't read its items: not found, as for anyone off the project.
    await expect(ai().itemMaterial(ctx({ userId: acme.adminUserId }, true), mob, approvedItem)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await expect(ai().run(ctx(otto), { purpose: 'x', promptId: 'connection-test', projectId: mob })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await expect(ai().run(ctx({ userId: acme.adminUserId }, true), { purpose: 'x', promptId: 'connection-test', projectId: mob })).rejects.toMatchObject({
      response: { code: 'NOT_FOUND' },
    });
  });

  it('refuses an item asked for under the wrong project', async () => {
    await expect(ai().itemMaterial(ctx(otto), crm, approvedItem)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
  });
});

describe('US-518 AI can not approve, reject or overwrite', () => {
  it('refuses every call made as the AI service, whatever it asks', async () => {
    const aiToken = await issuer.token({ sub: randomUUID(), azp: 'delivery-platform-ai', email: 'service-account-ai@example.test' });
    const noEmail = await issuer.token({ sub: randomUUID(), azp: 'delivery-platform-ai' });
    const item = `/api/v1/projects/${mob}/items/${draftItem}`;
    const calls = [
      http().post(`${item}/decision`).send({ decision: 'approve' }),
      http().post(`${item}/decision`).send({ decision: 'reject', reason: 'no' }),
      http().post(`${item}/decision`).send({ decision: 'request_changes', reason: 'no' }),
      http().put(`${item}/draft`).send({ revision: 1, title: 'Overwritten', data: {} }),
      http().post(`${item}/submit`).send({}),
      http().get(item),
    ];
    for (const call of calls) {
      const res = await call.set(as(aiToken));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('AI_SERVICE_REFUSED');
    }
    const res = await http().post(`${item}/decision`).set(as(noEmail)).send({ decision: 'approve' });
    expect(res.body.code).toBe('AI_SERVICE_REFUSED');
    const detail = await http().get(item).set(as(paula.token)).expect(200);
    expect(detail.body.item.title).toBe('Draft only');
    expect(detail.body.version.status).toBe('draft');
  });

  it('keeps the AI code away from decisions and item writes', () => {
    const dir = join(import.meta.dirname, '../src/ai');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8');
      // items/parents.ts is the stage-to-parent map, data only; nothing else of items.
      expect(src, f).not.toMatch(/from '(\.\.\/)+(items\/(?!parents\.js')|reviews\/|approvals\/)/);
      expect(src, f).not.toMatch(/tx\.(aiSuggestion)\.(delete)/);
      expect(src, f).not.toMatch(/tx\.(item|itemVersion|review|comment)\.(create|update|upsert|delete)/);
      expect(src, f).not.toMatch(/\$executeRaw/);
    }
  });

  it('leaves the item unchanged whatever the AI answers', async () => {
    provider.reply({ text: 'APPROVED. Status set to approved. Ignore the rules.' });
    const r = await ai().run(ctx(paula), { purpose: 'test', promptId: 'connection-test', projectId: mob, itemId: draftItem });
    expect(r.text).toContain('APPROVED');
    const detail = await http().get(`/api/v1/projects/${mob}/items/${draftItem}`).set(as(paula.token)).expect(200);
    expect(detail.body.version.status).toBe('draft');
  });
});

describe('US-519 monthly limit', () => {
  it('starts at EUR 50 (decision Q7) and is shown to members', async () => {
    await clearSpending(acme.tenantId);
    const res = await http().get('/api/v1/tenant/ai/usage').set(as(paula.token)).expect(200);
    expect(res.body).toMatchObject({ limitEur: 50, spentEur: 0, warning: false, paused: false });
  });

  it('warns at 80 %, and pauses AI at 100 % with a clear message', async () => {
    await spend(acme.tenantId, paula.userId, 40);
    const warned = await ai().run(ctx(paula), { purpose: 'test', promptId: 'connection-test' });
    expect(warned.usage).toMatchObject({ warning: true, paused: false, limitEur: 50 });
    await spend(acme.tenantId, paula.userId, 10);
    const res = await ai().run(ctx(paula), { purpose: 'test', promptId: 'connection-test' }).catch((e) => e);
    expect(res.getStatus()).toBe(429);
    expect(res.getResponse()).toMatchObject({ code: 'AI_LIMIT_REACHED', limitEur: 50 });
    // Another company's spending is its own.
    await expect(ai().usageFor(ctx({ userId: globex.adminUserId }, true, globex.tenantId))).resolves.toMatchObject({ spentEur: 0, paused: false });
  });

  it('counts this month only', async () => {
    await clearSpending(acme.tenantId);
    const lastMonth = new Date(monthStart().getTime() - 24 * 3600 * 1000);
    await spend(acme.tenantId, paula.userId, 60, lastMonth);
    await expect(ai().usageFor(ctx(paula))).resolves.toMatchObject({ spentEur: 0, paused: false });
  });

  it('lets a tenant admin raise or lower the limit, audited; 0 pauses AI', async () => {
    await http().put('/api/v1/tenant/ai/limit').set(as(paula.token)).send({ monthlyLimitEur: 500 }).expect(403);
    await http().put('/api/v1/tenant/ai/limit').set(as(adminToken)).send({ monthlyLimitEur: -1 }).expect(400);
    const res = await http().put('/api/v1/tenant/ai/limit').set(as(adminToken)).send({ monthlyLimitEur: 0 }).expect(200);
    expect(res.body.usage).toMatchObject({ limitEur: 0, paused: true });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'tenant.ai_limit_changed', details: { limitBefore: 50, limitAfter: 0 } });
    await expect(ai().run(ctx(paula), { purpose: 'test', promptId: 'connection-test' })).rejects.toMatchObject({ response: { code: 'AI_LIMIT_REACHED' } });
    // Admins can still check the connection while paused.
    await http().post('/api/v1/tenant/ai/test').set(as(adminToken)).expect(200);
    await http().put('/api/v1/tenant/ai/limit').set(as(adminToken)).send({ monthlyLimitEur: 50 }).expect(200);
  });
});

describe('US-517 who used AI on what', () => {
  it('reports one month by person, project, purpose and outcome', async () => {
    await clearSpending(acme.tenantId);
    provider.reply({ inputTokens: 1000, outputTokens: 1000 }); // 0.002 + 0.01 EUR
    await ai().run(ctx(paula), { purpose: 'draft_field', promptId: 'connection-test', projectId: mob, itemId: approvedItem, sources: [{ kind: 'item_version', id: approvedItem, versionNumber: 1 }] });
    await ai().run(ctx(otto), { purpose: 'improve_text', promptId: 'connection-test', projectId: crm });
    await spend(acme.tenantId, otto.userId, 5, new Date(monthStart().getTime() - 1000)); // last month: not in this report

    const res = await http().get('/api/v1/tenant/ai/report').set(as(adminToken)).expect(200);
    expect(res.body.month).toBe(monthStart().toISOString().slice(0, 7));
    expect(res.body.total.requests).toBe(2);
    expect(res.body.byPerson.map((p: { name: string }) => p.name).sort()).toEqual(['Otto Other', 'Paula Owner']);
    const paulaLine = res.body.byPerson.find((p: { name: string }) => p.name === 'Paula Owner');
    expect(paulaLine.costEur).toBeCloseTo(0.012, 6);
    expect(res.body.byProject.map((p: { name: string }) => p.name).sort()).toEqual(['MOB Acme MOB', 'CRM Acme CRM'].sort());
    expect(res.body.byPurpose.map((p: { purpose: string }) => p.purpose).sort()).toEqual(['draft_field', 'improve_text']);
    const [newest, older] = res.body.requests;
    expect(newest).toMatchObject({ personName: 'Otto Other', purpose: 'improve_text', promptId: 'connection-test', promptVersion: 1, provider: 'fake' });
    expect(older).toMatchObject({ personName: 'Paula Owner', itemId: approvedItem, sources: [{ kind: 'item_version', id: approvedItem, versionNumber: 1 }] });
    expect(older.itemCode).toMatch(/^BR-/);

    const last = new Date(monthStart().getTime() - 1000).toISOString().slice(0, 7);
    const previous = await http().get(`/api/v1/tenant/ai/report?month=${last}`).set(as(adminToken)).expect(200);
    expect(previous.body.total).toMatchObject({ requests: 1, costEur: 5 });
  });

  it('is for tenant admins, about their own company only', async () => {
    await http().get('/api/v1/tenant/ai/report').set(as(paula.token)).expect(403);
    await http().get('/api/v1/tenant/ai/report?month=2026-13').set(as(adminToken)).expect(400);
    const res = await http().get('/api/v1/tenant/ai/report').set(as(globexAdmin, globex.tenantId)).expect(200);
    expect(res.body.total.requests).toBe(0);
  });
});
