/**
 * Epic 6, F6.3 Reading back from Azure DevOps: board state, sprint and
 * assignee (US-608), an edit there to approved content becoming a proposal
 * for the owner (US-609, decision Q1), and linking an existing work item
 * (US-610).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { AdoReadBackService } from '../src/integrations/azure-devops/read-back.service.js';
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
let readBack: AdoReadBackService;
let sam: Person;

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
const workItem = (id: number) => ado.workItems.get(`${ORG}#${id}`)!;
const tagged = (itemId: string) => [...ado.workItems.values()].filter((w) => String(w.fields['System.Tags']).includes(`dp-${itemId}`));

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { secrets: new FakeSecretStore(), ado });
  jobs = app.get(SyncJobsService);
  readBack = app.get(AdoReadBackService);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  [mob, crm] = acme.projectIds;
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula Owner');
  await addToProjects(owner, acme.tenantId, paula.userId, [mob, crm], ['product_owner', 'requester', 'sponsor']);
  bea = await createPerson(owner, issuer, acme.tenantId, 'Bea Analyst');
  await addToProjects(owner, acme.tenantId, bea.userId, [mob], ['business_analyst']);
  sam = await createPerson(owner, issuer, acme.tenantId, 'Sam Admin');
  await addToProjects(owner, acme.tenantId, sam.userId, [mob], ['product_owner'], true);

  await http().put('/api/v1/tenant/azure-devops').set(as(adminToken)).send({ organizationUrl: ORG, authMethod: 'pat', secret: 'acme-token-value' }).expect(200);
  await http().put(`/api/v1/projects/${mob}/azure-devops`).set(as(adminToken)).send({ adoProjectId: AGILE_PROJECT, areaPath: 'Mobile Banking\\Onboarding' }).expect(200);

  const br = await createItem(mob, 'business_request', 'Open accounts online');
  await approvedEarlier(br.id, {});
  epic = await createItem(mob, 'epic', 'Digital onboarding', br.id);
  feature = await createItem(mob, 'feature', 'Identity check', epic.id);
  await approve(mob, epic.id, { objective: 'Open accounts online.', priority: '2', value_score: 60 });
  await approve(mob, feature.id, { description: 'Prove who you are.', priority: '1', acceptance_conditions: ['Card read in 5 seconds'] });
  await jobs.runDue();
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});


const wiOf = async (itemId: string) => Number((await refOf(itemId))!.externalId);
const pull = async () => {
  await readBack.schedule();
  await jobs.runDue();
};
const adoOf = (projectId: string, itemId: string, token = paula.token) => http().get(`${itemUrl(projectId, itemId)}/azure-devops`).set(as(token)).expect(200).then((r) => r.body);
const decide = (itemId: string, proposalId: string, token: string, decision: string) =>
  http().post(`${itemUrl(mob, itemId)}/azure-devops/proposals/${proposalId}`).set(as(token)).send({ decision });
const notificationsOf = (userId: string) => asOwner((tx) => tx.notification.findMany({ where: { userId, kind: 'ado_edit' } }));

describe('US-608 board state, sprint and assignee read back', () => {
  it('one read-back per mapped project at a time, none for a project without work items', async () => {
    // Other test files' companies may be scheduled too: count this company's jobs.
    const pulls = (projectId: string) => asOwner((tx) => tx.syncJob.count({ where: { projectId, kind: 'pull_changes' } }));
    await readBack.schedule();
    await readBack.schedule();
    expect(await pulls(mob)).toBe(1);
    await jobs.runDue();
    expect(await asOwner((tx) => tx.syncJob.findFirstOrThrow({ where: { projectId: mob, kind: 'pull_changes' } }))).toMatchObject({ status: 'succeeded', result: { read: 2, missing: 0, edits: 0 } });
    expect(await asOwner((tx) => tx.syncJob.count({ where: { projectId: crm } }))).toBe(0);
  });

  it('shows Azure DevOps fields apart from the platform status, with the name of the assignee only', async () => {
    ado.edit(ORG, await wiOf(feature.id), {
      'System.State': 'Active',
      'System.IterationPath': 'Mobile Banking\\Sprint 3',
      'System.AssignedTo': { displayName: 'Dana Developer', uniqueName: 'dana@example.com' },
      'Microsoft.VSTS.Scheduling.Effort': 8,
    });
    await pull();
    const res = await adoOf(mob, feature.id, bea.token);
    expect(res.reference).toMatchObject({ adoState: 'Active', adoSprint: 'Mobile Banking\\Sprint 3', adoAssignee: 'Dana Developer', adoEffort: 8, missing: false });
    expect(res.reference.readAt).toBeTruthy();
    expect(res.proposal).toBeNull();
    expect(JSON.stringify(await refOf(feature.id))).not.toContain('dana@example.com');
    expect((await asOwner((tx) => tx.item.findUniqueOrThrow({ where: { id: feature.id } }))).status).toBe('approved');
    const dash = (await http().get(`/api/v1/projects/${mob}/dashboard`).set(as(paula.token)).expect(200)).body;
    expect(dash.boardStates).toMatchObject({ Active: 1, New: 1 });
    // US-801: the dashboard shows where the work is and that the sync is healthy.
    expect(dash.connections.azureDevOps).toMatchObject({ connected: true, items: 2 });
    expect(dash.connections.azureDevOps.lastReadAt).toBeTruthy();
    expect(dash.connections.sync).toMatchObject({ failed: 0 });
    // US-802: a read-back that changed the board is in the audit log, with counts only.
    const read = await asOwner((tx) => tx.auditEvent.findFirstOrThrow({ where: { action: 'project.read_from_ado', recordId: mob }, orderBy: { createdAt: 'desc' } }));
    expect(read).toMatchObject({ actorUserId: null, details: { boardChanges: 1, proposals: 0, missing: 0 } });
    expect(JSON.stringify(read.details)).not.toContain('Dana');
  });

  it("the platform's own changes are not taken for a person's edit", async () => {
    await pull();
    expect((await adoOf(mob, epic.id)).proposal).toBeNull();
    expect(await notificationsOf(paula.userId)).toEqual([]);
  });

  it('a deleted work item is flagged', async () => {
    const story = await createItem(mob, 'user_story', 'Deleted in Azure DevOps', feature.id);
    await approve(mob, story.id, { persona: 'Customer', need: 'x', benefit: 'y', priority: '3' });
    await jobs.runDue();
    ado.remove(ORG, await wiOf(story.id));
    await pull();
    expect((await refOf(story.id))!.missing).toBe(true);
  });
});

describe('US-609 an edit in Azure DevOps to approved content', () => {
  let proposalId: string;

  it('becomes a proposal for the owner, who is told; approved content does not change', async () => {
    const id = await wiOf(feature.id);
    ado.edit(ORG, id, { 'System.Title': 'Identity check (v2)', 'Microsoft.VSTS.Common.Priority': 3 });
    await pull();
    const res = await adoOf(mob, feature.id);
    expect(res.proposal).toMatchObject({ workItemId: String(id), changedBy: 'Dana Developer', approvedVersion: 1, fields: { title: { sent: 'Identity check', now: 'Identity check (v2)' }, priority: { sent: 1, now: 3 } } });
    proposalId = res.proposal.id;
    expect(await notificationsOf(paula.userId)).toHaveLength(1);
    const item = await asOwner((tx) => tx.item.findUniqueOrThrow({ where: { id: feature.id } }));
    expect(item).toMatchObject({ title: 'Identity check', status: 'approved' });
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'ado_proposal.opened')).toMatchObject({ recordId: feature.id, details: { fields: ['title', 'priority'] } });
  });

  it('a further edit refreshes the same proposal without telling the owner again', async () => {
    ado.edit(ORG, await wiOf(feature.id), { 'System.Description': '<div>Prove who you are, quickly.</div>' });
    await pull();
    const res = await adoOf(mob, feature.id);
    expect(res.proposal.id).toBe(proposalId);
    expect(res.proposal.fields.description.now).toContain('Prove who you are, quickly.');
    expect(await notificationsOf(paula.userId)).toHaveLength(1);
  });

  it('only the owner decides, on a new draft', async () => {
    expect((await decide(feature.id, proposalId, bea.token, 'apply')).status).toBe(403);
    expect((await decide(feature.id, proposalId, globexAdmin, 'apply').set(as(globexAdmin, globex.tenantId))).status).toBe(404);
    expect((await decide(feature.id, proposalId, paula.token, 'apply')).body.code).toBe('NOT_A_DRAFT');
    await http().post(`${itemUrl(mob, feature.id)}/reopen`).set(as(paula.token)).send({}).expect(201);
    const res = await decide(feature.id, proposalId, paula.token, 'apply').expect(200);
    expect(res.body).toMatchObject({ status: 'applied', newVersion: 2, decidedById: paula.userId });
    const v2 = await asOwner((tx) => tx.itemVersion.findFirstOrThrow({ where: { itemId: feature.id, number: 2 } }));
    expect(v2).toMatchObject({ status: 'draft', data: { priority: '3' } });
    expect((await asOwner((tx) => tx.item.findUniqueOrThrow({ where: { id: feature.id } }))).title).toBe('Identity check (v2)');
    // Version 1 stays approved and in Azure DevOps until version 2 is approved.
    expect(await asOwner((tx) => tx.itemVersion.findFirstOrThrow({ where: { itemId: feature.id, number: 1 } }))).toMatchObject({ status: 'approved' });
    expect((await decide(feature.id, proposalId, paula.token, 'apply')).body.code).toBe('PROPOSAL_CLOSED');
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'ado_proposal.applied', details: { version: 2 } });
  });

  it('keeping the approved text puts it back in Azure DevOps; both texts stay on record', async () => {
    const id = await wiOf(epic.id);
    ado.edit(ORG, id, { 'System.Title': 'Renamed on the board' });
    await pull();
    const proposal = (await adoOf(mob, epic.id)).proposal;
    await decide(epic.id, proposal.id, paula.token, 'keep_approved').expect(200);
    await jobs.runDue();
    expect(workItem(id).fields['System.Title']).toBe('Digital onboarding');
    const kept = await asOwner((tx) => tx.toolProposal.findUniqueOrThrow({ where: { id: proposal.id } }));
    expect(kept).toMatchObject({ status: 'kept_approved', fields: { title: { sent: 'Digital onboarding', now: 'Renamed on the board' } } });
    await pull();
    expect((await adoOf(mob, epic.id)).proposal).toBeNull();
  });

  it('a newer approved version replaces an open proposal', async () => {
    const id = await wiOf(epic.id);
    ado.edit(ORG, id, { 'Microsoft.VSTS.Common.Priority': 4 });
    await pull();
    const open = (await adoOf(mob, epic.id)).proposal;
    expect(open).toBeTruthy();
    await http().post(`${itemUrl(mob, epic.id)}/reopen`).set(as(paula.token)).send({}).expect(201);
    await approve(mob, epic.id, { objective: 'Open accounts online, phase 1.' });
    await jobs.runDue();
    expect((await asOwner((tx) => tx.toolProposal.findUniqueOrThrow({ where: { id: open.id } }))).status).toBe('superseded');
    expect(workItem(id).fields['Microsoft.VSTS.Common.Priority']).toBe(2);
  });
});

describe('US-610 link an existing work item', () => {
  it('links by ID, then the approved content goes to that work item: no second one', async () => {
    const id = ado.seed(ORG, AGILE_PROJECT, 'Feature', { 'System.Title': 'Address check (made by the team)', 'System.State': 'Active' });
    const f = await createItem(mob, 'feature', 'Address check', epic.id);
    await approvedEarlier(f.id, { description: 'Check the address.', priority: '2' });
    const url = `${itemUrl(mob, f.id)}/azure-devops/link`;
    expect((await http().post(url).set(as(bea.token)).send({ workItemId: id })).status).toBe(403);
    const res = await http().post(url).set(as(sam.token)).send({ workItemId: id }).expect(200);
    expect(res.body.reference).toMatchObject({ externalId: String(id), adoState: 'Active', sentVersion: null });
    await jobs.runDue();
    expect(workItem(id).fields['System.Title']).toBe('Address check');
    expect(tagged(f.id).map((w) => w.id)).toEqual([id]);
    expect((await refOf(f.id))!.sentVersion).toBe(1);
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'item.linked_to_ado')).toMatchObject({ recordId: f.id, details: { workItemId: id, willSend: 1 } });
    expect((await http().post(url).set(as(sam.token)).send({ workItemId: id })).body.code).toBe('ALREADY_LINKED');
  });

  it('refuses a work item that is taken, missing, of the wrong type or in another project', async () => {
    const f = await createItem(mob, 'feature', 'Another feature', epic.id);
    const url = `${itemUrl(mob, f.id)}/azure-devops/link`;
    const link = (workItemId: number) => http().post(url).set(as(sam.token)).send({ workItemId });
    expect((await link(await wiOf(feature.id))).body.code).toBe('WORK_ITEM_LINKED');
    expect((await link(999999)).body.code).toBe('WORK_ITEM_NOT_FOUND');
    expect((await link(ado.seed(ORG, AGILE_PROJECT, 'User Story', { 'System.Title': 'A story' }))).body.code).toBe('WORK_ITEM_WRONG_TYPE');
    expect((await link(ado.seed(ORG, '22222222-2222-4222-8222-222222222222', 'Feature', { 'System.Title': 'Elsewhere' }))).body.code).toBe('WORK_ITEM_OTHER_PROJECT');
    expect((await http().post(url).set(as(sam.token)).send({ workItemId: 'abc' })).status).toBe(400);
    expect(await refOf(f.id)).toBeNull();
  });
});
