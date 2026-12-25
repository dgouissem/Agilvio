/**
 * Epic 6, F6.2 Sending approved items to Azure DevOps: on approval
 * (US-604), with the work item id and link (US-605), the platform's fields
 * (US-606), and the already-approved items in one go (US-607).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { AdoError } from '../src/integrations/azure-devops/ado-client.js';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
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
const workItem = (id: number) => ado.workItems.get(`${ORG}#${id}`)!;
const tagged = (itemId: string) => [...ado.workItems.values()].filter((w) => String(w.fields['System.Tags']).includes(`dp-${itemId}`));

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

  await http().put('/api/v1/tenant/azure-devops').set(as(adminToken)).send({ organizationUrl: ORG, authMethod: 'pat', secret: 'acme-token-value' }).expect(200);
  await http().put(`/api/v1/projects/${mob}/project-tool/mapping`).set(as(adminToken)).send({ externalProjectId: AGILE_PROJECT, area: 'Mobile Banking\\Onboarding' }).expect(200);

  const br = await createItem(mob, 'business_request', 'Open accounts online');
  await approvedEarlier(br.id, {});
  epic = await createItem(mob, 'epic', 'Digital onboarding', br.id);
  feature = await createItem(mob, 'feature', 'Identity check', epic.id);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-604 / US-606 sent on approval', () => {
  it('an approved Epic becomes a work item with the approved content', async () => {
    await approve(mob, epic.id, {
      objective: 'Let new customers open an account <without> a branch visit.',
      business_outcome: 'More accounts opened.',
      in_scope: ['Mobile app', 'Web'],
      priority: '2',
      value_score: 80,
      start_date: '2027-01-04',
      target_date: '2027-06-30',
    });
    const [job] = await jobsOf(epic.id);
    expect(job).toMatchObject({ kind: 'push_item', status: 'queued', dedupeKey: `push:${epic.id}:v1` });
    await jobs.runDue();
    const done = (await jobsOf(epic.id))[0]!;
    expect(done).toMatchObject({ status: 'succeeded', result: { created: true, version: 1 } });
    const ref = (await refOf(epic.id))!;
    const wi = workItem(Number(ref.externalId));
    expect(wi.type).toBe('Epic');
    expect(wi.fields).toMatchObject({
      'System.Title': 'Digital onboarding',
      'System.AreaPath': 'Mobile Banking\\Onboarding',
      'Microsoft.VSTS.Common.Priority': 2,
      'Microsoft.VSTS.Common.BusinessValue': 80,
      'Microsoft.VSTS.Scheduling.StartDate': '2027-01-04T00:00:00Z',
      'Microsoft.VSTS.Scheduling.TargetDate': '2027-06-30T00:00:00Z',
      'System.State': 'New',
    });
    const description = String(wi.fields['System.Description']);
    expect(description).toContain('<h3>Objective</h3><p>Let new customers open an account &lt;without&gt; a branch visit.</p>');
    expect(description).toContain('<ul><li>Mobile app</li><li>Web</li></ul>');
    expect(description).toContain(`/projects/${mob}/items/${epic.id}`);
    expect(String(wi.fields['System.Tags']).split('; ')).toEqual(expect.arrayContaining([`dp-${epic.id}`, epic.code]));
    expect(ref).toMatchObject({ system: 'azure_devops', url: `${ORG}/${AGILE_PROJECT}/_workitems/edit/${wi.id}`, ticketType: 'Epic', sentVersion: 1 });
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'item.sent_to_tool')).toMatchObject({ recordId: epic.id, details: { ticketId: String(wi.id), version: 1 } });
  });

  it('a Feature is linked under its Epic, with its acceptance conditions', async () => {
    await approve(mob, feature.id, { description: 'Prove who you are.', priority: '1', acceptance_conditions: ['Card read in 5 seconds', 'Works offline'] });
    await jobs.runDue();
    const wi = workItem(Number((await refOf(feature.id))!.externalId));
    const parent = Number((await refOf(epic.id))!.externalId);
    expect(wi.relations).toEqual([{ rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${ORG}/_apis/wit/workItems/${parent}` }]);
    expect(wi.fields['Microsoft.VSTS.Common.AcceptanceCriteria']).toBe('<ul><li>Card read in 5 seconds</li><li>Works offline</li></ul>');
    expect(wi.fields['Microsoft.VSTS.Common.Priority']).toBe(1);
  });

  it('a story whose parent was never sent waits for the parent, which is sent first', async () => {
    const other = await createItem(mob, 'feature', 'Address check', epic.id);
    await approvedEarlier(other.id, { description: 'Check the address.', priority: '3' });
    const story = await createItem(mob, 'user_story', 'Scan my ID card', other.id);
    await approve(mob, story.id, {
      persona: 'New customer',
      need: 'to scan my ID card',
      benefit: 'I do not visit a branch',
      priority: '2',
      acceptance_criteria: [{ given: 'a readable card', when: 'I take a photo', then: 'the number is filled in' }],
    });
    await jobs.runDue();
    expect((await jobsOf(story.id))[0]).toMatchObject({ status: 'queued', errorCode: 'PARENT_NOT_SENT' });
    expect((await jobsOf(other.id))[0]).toMatchObject({ status: 'queued', payload: { forChild: story.id } });
    await jobs.runDue(later(2));
    expect((await jobsOf(other.id))[0]).toMatchObject({ status: 'succeeded' });
    const sj = (await jobsOf(story.id))[0]!;
    expect(sj, `${sj.errorCode} ${sj.errorMessage}`).toMatchObject({ status: 'succeeded', attempts: 2 });
    const wi = workItem(Number((await refOf(story.id))!.externalId));
    expect(wi.type).toBe('User Story');
    expect(wi.relations[0]!.url).toBe(`${ORG}/_apis/wit/workItems/${(await refOf(other.id))!.externalId}`);
    expect(String(wi.fields['System.Description'])).toContain('<p>As a New customer, I want to scan my ID card so that I do not visit a branch.</p>');
    expect(wi.fields['Microsoft.VSTS.Common.AcceptanceCriteria']).toBe('<ul><li><b>Given</b> a readable card <b>when</b> I take a photo <b>then</b> the number is filled in</li></ul>');
  });

  it('a new approved version updates the same work item and keeps tags added in Azure DevOps', async () => {
    const before = (await refOf(epic.id))!;
    ado.edit(ORG, Number(before.externalId), { 'System.Tags': `${workItem(Number(before.externalId)).fields['System.Tags']}; Team-A`, 'System.State': 'Active' });
    await http().post(`${itemUrl(mob, epic.id)}/reopen`).set(as(paula.token)).send({}).expect(201);
    await asOwner((tx) => tx.$executeRaw`UPDATE items SET title = 'Digital onboarding (phase 1)' WHERE id = ${epic.id}::uuid`);
    await approve(mob, epic.id, { objective: 'Phase 1 only.' });
    await jobs.runDue();
    const after = (await refOf(epic.id))!;
    expect(after).toMatchObject({ externalId: before.externalId, sentVersion: 2 });
    const wi = workItem(Number(after.externalId));
    expect(wi.fields).toMatchObject({ 'System.Title': 'Digital onboarding (phase 1)', 'System.State': 'Active' });
    expect(String(wi.fields['System.Tags']).split('; ')).toContain('Team-A');
    expect(tagged(epic.id)).toHaveLength(1);
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'item.updated_in_tool')).toMatchObject({ recordId: epic.id, details: { version: 2 } });
  });

  it('tries again when Azure DevOps is out of reach, and never creates a second work item', async () => {
    const story = await createItem(mob, 'user_story', 'Retry me', feature.id);
    ado.failNext = [new AdoError('ADO_UNREACHABLE', 'Azure DevOps could not be reached.')];
    await approve(mob, story.id, { persona: 'Customer', need: 'x', benefit: 'y', priority: '4' });
    await jobs.runDue();
    expect((await jobsOf(story.id))[0]).toMatchObject({ status: 'queued', errorCode: 'ADO_UNREACHABLE' });
    await jobs.runDue(later(2));
    expect((await jobsOf(story.id))[0]).toMatchObject({ status: 'succeeded' });
    // The platform loses its record (a stop between Azure DevOps and the database): the work item is found by its tag.
    await asOwner((tx) => tx.$executeRaw`DELETE FROM external_references WHERE item_id = ${story.id}::uuid`);
    await http().post(`/api/v1/projects/${mob}/project-tool/backfill`).set(as(adminToken)).expect(200);
    await jobs.runDue(later(4));
    expect(tagged(story.id)).toHaveLength(1);
    expect((await refOf(story.id))!.externalId).toBe(String(tagged(story.id)[0]!.id));
  });

  it('nothing is queued in a project that is not mapped, and the approval goes ahead', async () => {
    const br = await createItem(crm, 'business_request', 'CRM request');
    await approvedEarlier(br.id, {});
    const e = await createItem(crm, 'epic', 'CRM epic', br.id);
    await approve(crm, e.id, { objective: 'x' });
    expect(await jobsOf(e.id)).toEqual([]);
    expect((await asOwner((tx) => tx.item.findUniqueOrThrow({ where: { id: e.id } }))).status).toBe('approved');
  });
});

describe('US-605 ID and link on the item', () => {
  it('anyone who can see the item sees its work item', async () => {
    const res = await http().get(`${itemUrl(mob, feature.id)}/ticket`).set(as(bea.token)).expect(200);
    const ref = (await refOf(feature.id))!;
    expect(res.body).toMatchObject({ mapped: true, reference: { externalId: ref.externalId, url: ref.url, ticketType: 'Feature', sentVersion: 1 }, lastSend: { status: 'succeeded' } });
    expect((await http().get(`${itemUrl(mob, feature.id)}/ticket`).set(as(globexAdmin, globex.tenantId))).status).toBe(404);
  });

  it('the project dashboard shows it too', async () => {
    const res = await http().get(`/api/v1/projects/${mob}/dashboard`).set(as(paula.token)).expect(200);
    const rows = JSON.stringify(res.body);
    expect(rows).toContain((await refOf(feature.id))!.url);
  });
});

describe('US-607 send the already-approved items in one go', () => {
  it('previews, then sends only what is missing, parents first; running it twice adds nothing', async () => {
    const late = await createItem(mob, 'feature', 'Approved before mapping', epic.id);
    await approvedEarlier(late.id, { description: 'Old.', priority: '2' });
    expect((await http().get(`/api/v1/projects/${mob}/project-tool/backfill`).set(as(bea.token))).status).toBe(403);
    const preview = (await http().get(`/api/v1/projects/${mob}/project-tool/backfill`).set(as(adminToken)).expect(200)).body;
    expect(preview.externalProjectName).toBe('Mobile Banking');
    expect(preview.items.find((i: { id: string }) => i.id === late.id)).toMatchObject({ action: 'create', version: 1, stage: 'feature' });
    expect(preview.items.find((i: { id: string }) => i.id === epic.id)).toMatchObject({ action: 'up_to_date', version: 2 });
    expect(preview.items.map((i: { stage: string }) => i.stage)).toEqual([...preview.items.map((i: { stage: string }) => i.stage)].sort((a, b) => ['epic', 'feature', 'user_story'].indexOf(a) - ['epic', 'feature', 'user_story'].indexOf(b)));
    expect(preview.counts.create).toBe(1);

    const first = (await http().post(`/api/v1/projects/${mob}/project-tool/backfill`).set(as(adminToken)).expect(200)).body;
    expect(first.queued).toBe(1);
    const again = (await http().post(`/api/v1/projects/${mob}/project-tool/backfill`).set(as(adminToken)).expect(200)).body;
    expect(again).toMatchObject({ queued: 0, counts: { waiting: 1, create: 0 } });
    await jobs.runDue(later(10));
    expect(tagged(late.id)).toHaveLength(1);
    const after = (await http().get(`/api/v1/projects/${mob}/project-tool/backfill`).set(as(adminToken)).expect(200)).body;
    expect(after.counts).toMatchObject({ create: 0, update: 0, waiting: 0 });
    expect((await http().post(`/api/v1/projects/${mob}/project-tool/backfill`).set(as(adminToken)).expect(200)).body.queued).toBe(0);
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'project.tool_backfill', recordId: mob, details: { queued: 0 } });
  });

  it('needs a mapped project', async () => {
    expect((await http().get(`/api/v1/projects/${crm}/project-tool/backfill`).set(as(adminToken))).body.code).toBe('MAPPING_REQUIRED');
  });
});
