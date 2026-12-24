/**
 * Release 5, F18.1: the company's project tools (US-1801) and the one each
 * project sends to (US-1802).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
import { AdoReadBackService } from '../src/integrations/azure-devops/read-back.service.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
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
const ORG = 'https://dev.azure.com/acme-bank';
const AGILE_PROJECT = '11111111-1111-4111-8111-111111111111';
const ado = new FakeAdoClient();
let app: INestApplication;
let jobs: SyncJobsService;
let acme: Company;
let globex: Company;
let adminToken: string;
let globexAdmin: string;
type Person = { userId: string; token: string };
let paula: Person;
let bea: Person;
let mob: string;
let crm: string;
let epic: { id: string; code: string };
let feature: { id: string; code: string };

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    return fn(tx);
  });
const itemUrl = (projectId: string, id: string) => `/api/v1/projects/${projectId}/items/${id}`;
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

async function createItem(projectId: string, stage: string, title: string, parentId?: string) {
  const res = await http().post(`/api/v1/projects/${projectId}/items`).set(as(paula.token)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}

/** Fills the latest version and puts it in review (a stand-in for writing and submitting). */
const inReview = (id: string, data: Record<string, unknown>) =>
  asOwner(async (tx) => {
    const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
    await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
    await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE id = ${v.id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
  });

/** The approval itself goes through the real decision, as the last approver's would. */
async function approve(projectId: string, id: string, data: Record<string, unknown>) {
  await inReview(id, data);
  const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
  await app.get(TenantDb).withTenant(ctx, async (tx) => {
    const loaded = await app.get(ItemsService).load(tx, projectId, id);
    await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, 'approve');
  });
}

/** Approved without the decision (as items approved before the project was mapped). */
const approvedEarlier = async (id: string, data: Record<string, unknown>) => {
  await inReview(id, data);
  await asOwner(async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status = 'in_review'`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });
};

const jobsOf = (itemId: string) => asOwner((tx) => tx.syncJob.findMany({ where: { itemId }, orderBy: { createdAt: 'asc' } }));
const refOf = (itemId: string) => asOwner((tx) => tx.externalReference.findFirst({ where: { itemId } }));

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { secrets: new FakeSecretStore(), ado });
  jobs = app.get(SyncJobsService);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  [mob, crm] = acme.projectIds;
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula Owner');
  await addToProjects(owner, acme.tenantId, paula.userId, [mob, crm], ['product_owner', 'requester', 'sponsor']);
  bea = await createPerson(owner, issuer, acme.tenantId, 'Bea Analyst');
  await addToProjects(owner, acme.tenantId, bea.userId, [mob], ['business_analyst']);

  const br = await createItem(mob, 'business_request', 'Open accounts online');
  await approvedEarlier(br.id, {});
  epic = await createItem(mob, 'epic', 'Digital onboarding', br.id);
  feature = await createItem(mob, 'feature', 'Identity check', epic.id);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

const toolUrl = () => `/api/v1/projects/${mob}/project-tool`;
const choose = (body: object, token = adminToken) => http().put(toolUrl()).set(as(token)).send(body);
const companyTools = async () => (await http().get('/api/v1/tenant/project-tools').set(as(adminToken)).expect(200)).body.tools;
const mapping = () => http().put(`/api/v1/projects/${mob}/azure-devops`).set(as(adminToken)).send({ adoProjectId: AGILE_PROJECT, areaPath: 'Mobile Banking' });
const inTool = (tool: string | null) => asOwner((tx) => tx.project.update({ where: { id: mob }, data: { projectTool: tool } }));

describe('US-1801 the company sees its tools', () => {
  it('lists every tool, and which ones can be connected today', async () => {
    expect(await companyTools()).toEqual([
      { tool: 'azure_devops', available: true, state: 'not_connected' },
      { tool: 'jira', available: false, state: 'not_connected' },
      { tool: 'github_issues', available: false, state: 'not_connected' },
    ]);
  });

  it('follows the connection: connected, needs attention, not connected', async () => {
    const connect = (secret: string) => http().put('/api/v1/tenant/azure-devops').set(as(adminToken)).send({ organizationUrl: ORG, authMethod: 'pat', secret }).expect(200);
    const test = () => http().post('/api/v1/tenant/azure-devops/test').set(as(adminToken)).expect(200);
    await connect('bad-token-value');
    await test();
    expect((await companyTools())[0].state).toBe('needs_attention');
    await connect('acme-token-value');
    await test();
    expect((await companyTools())[0].state).toBe('connected');
    await http().delete('/api/v1/tenant/azure-devops').set(as(adminToken)).expect(200);
    expect((await companyTools())[0].state).toBe('not_connected');
  });

  it('is for tenant admins, and shows nothing of another company', async () => {
    await http().get('/api/v1/tenant/project-tools').set(as(paula.token)).expect(403);
    await http().put('/api/v1/tenant/azure-devops').set(as(adminToken)).send({ organizationUrl: ORG, authMethod: 'pat', secret: 'acme-token-value' }).expect(200);
    const other = await http().get('/api/v1/tenant/project-tools').set(as(globexAdmin, globex.tenantId)).expect(200);
    expect(other.body.tools[0].state).toBe('not_connected');
  });
});

describe('US-1802 a project sends to one tool', () => {
  it('chooses only a tool that is available and connected', async () => {
    expect((await choose({ tool: 'jira' })).body.code).toBe('TOOL_NOT_AVAILABLE');
    expect((await choose({ tool: 'trello' })).status).toBe(400);
    expect((await http().put(`/api/v1/projects/${globex.projectIds[0]}/project-tool`).set(as(globexAdmin, globex.tenantId)).send({ tool: 'azure_devops' })).body.code).toBe('TOOL_NOT_CONNECTED');
    await http().put(toolUrl()).set(as(bea.token)).send({ tool: null }).expect(403);
    await http().put(toolUrl()).set(as(globexAdmin, globex.tenantId)).send({ tool: null }).expect(404);
  });

  it('saving the first mapping makes Azure DevOps the tool of the project', async () => {
    await mapping().expect(200);
    const res = await http().get(toolUrl()).set(as(adminToken)).expect(200);
    expect(res.body.tool).toBe('azure_devops');
    expect(res.body.tools[0]).toMatchObject({ tool: 'azure_devops', mapped: true, tickets: 0 });
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'project.tool_chosen')).toMatchObject({ recordId: mob, details: { from: null, to: 'azure_devops' } });
  });

  it('asks before leaving a tool that has tickets, and changes nothing until then', async () => {
    await approve(mob, epic.id, { objective: 'Open an account online.' });
    await jobs.runDue();
    expect((await refOf(epic.id))!.system).toBe('azure_devops');
    const res = await choose({ tool: null });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFIRM_TOOL_CHANGE', tool: 'azure_devops', tickets: 1 });
    expect((await http().get(toolUrl()).set(as(adminToken))).body.tool).toBe('azure_devops');
  });

  it('after leaving: waiting sends stop, nothing new is sent, and the old link stays', async () => {
    await approve(mob, feature.id, { description: 'Prove who you are.' });
    expect((await jobsOf(feature.id))[0]!.status).toBe('queued');
    const before = ado.workItems.size;
    const res = await choose({ tool: null, confirmed: true });
    expect(res.status).toBe(200);
    expect(res.body.tool).toBeNull();
    expect((await jobsOf(feature.id))[0]).toMatchObject({ status: 'resolved', resolutionNote: 'TOOL_CHANGED' });

    const story = await createItem(mob, 'user_story', 'Scan my ID', feature.id);
    await approve(mob, story.id, { persona: 'Customer', need: 'to scan', benefit: 'it is quick' });
    expect(await jobsOf(story.id)).toEqual([]);
    await app.get(AdoReadBackService).schedule();
    expect(await asOwner((tx) => tx.syncJob.count({ where: { projectId: mob, kind: 'pull_changes', status: 'queued' } }))).toBe(0);
    await jobs.runDue(later(5));
    expect(ado.workItems.size).toBe(before);

    const panel = await http().get(`${itemUrl(mob, epic.id)}/azure-devops`).set(as(adminToken)).expect(200);
    expect(panel.body.mapped).toBe(false);
    expect(panel.body.reference.url).toContain('_workitems/edit/');
  });

  it('keeping the approved text does not write to the tool the project left', async () => {
    const proposal = await asOwner((tx) =>
      tx.toolProposal.create({ data: { tenantId: acme.tenantId, projectId: mob, itemId: epic.id, system: 'azure_devops', workItemId: '1', adoRev: 2, approvedVersion: 1, fields: { title: { sent: 'a', now: 'b' } } } }),
    );
    const jobsBefore = (await jobsOf(epic.id)).length;
    await http().post(`${itemUrl(mob, epic.id)}/azure-devops/proposals/${proposal.id}`).set(as(paula.token)).send({ decision: 'keep_approved' }).expect(200);
    expect(await jobsOf(epic.id)).toHaveLength(jobsBefore);
  });

  it('coming back finds the mapping and the links again', async () => {
    const res = await choose({ tool: 'azure_devops' });
    expect(res.body).toMatchObject({ tool: 'azure_devops', tools: [{ tool: 'azure_devops', mapped: true, tickets: 1 }, {}, {}] });
    const plan = await http().get(`/api/v1/projects/${mob}/azure-devops/backfill`).set(as(adminToken)).expect(200);
    expect(plan.body.counts).toMatchObject({ up_to_date: 1, create: 2 });
  });

  it('a mapping cannot be saved, or a send start, while the project uses another tool', async () => {
    await inTool('jira');
    expect((await mapping()).body).toMatchObject({ code: 'OTHER_TOOL_CHOSEN', tool: 'jira' });
    expect((await http().post(`/api/v1/projects/${mob}/azure-devops/backfill`).set(as(adminToken))).body.code).toBe('MAPPING_REQUIRED');
    await inTool('azure_devops');
  });

  it('keeps one link per tool for the same item', async () => {
    // Jira is not a known system of external_references until Epic 19; tasks already allow it.
    const row = (system: string) => ({ tenantId: acme.tenantId, projectId: mob, planId: epic.id, taskKey: 'TSK-01', system, title: 'T', workItemId: 7, url: 'https://x.example/7', externalProject: 'p', sentVersion: 1, sentAt: new Date() });
    await asOwner((tx) => tx.toolTask.createMany({ data: [row('azure_devops'), row('jira')] }));
    await expect(asOwner((tx) => tx.toolTask.create({ data: row('jira') }))).rejects.toThrow();
  });
});
