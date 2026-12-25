/**
 * Release 4, F15.2 Defects on the Azure DevOps board: a defect saved in a
 * QA validation becomes a Bug under the story of its case, never twice
 * (US-1505); its state and assignee name come back and a Bug closed on the
 * board counts as fixed (US-1506); open defects show per Feature and per
 * story on the dashboard and the trace, critical first (US-1507).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import { closedOnBoard, defectTag, runDefects } from '../src/integrations/project-tools/defects.js';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
import { ToolReadBackService } from '../src/integrations/project-tools/read-back.service.js';
import { REMOVED_TAG } from '../src/integrations/project-tools/connector.js';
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
const ORG = 'https://dev.azure.com/acme-bank';
const AGILE_PROJECT = '11111111-1111-4111-8111-111111111111';
const ado = new FakeAdoClient();
let app: INestApplication;
let jobs: SyncJobsService;
let acme: Company;
let adminToken: string;
type Person = { userId: string; token: string };
let paula: Person;
let tom: Person;
let quinn: Person;
let mob: string;
let feature: { id: string; code: string };
let story: { id: string; code: string };
let strategy: { id: string; code: string };
let run: { id: string; code: string };

const http = () => request(app.getHttpServer());
const as = (who: Person | string) => ({ Authorization: `Bearer ${typeof who === 'string' ? who : who.token}`, 'X-Tenant-Id': acme.tenantId });
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    return fn(tx);
  });
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

async function createItem(who: Person, stage: string, title: string, parentId?: string) {
  const res = await http().post(`/api/v1/projects/${mob}/items`).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}

/** Approved without the decision: nothing is sent at approval. */
const approved = (id: string, data: Record<string, unknown>) =>
  asOwner(async (tx) => {
    const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
    await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', submitted_at = now(), decided_at = now() WHERE id = ${v.id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });

async function save(data: Record<string, unknown>) {
  const detail = (await http().get(`/api/v1/projects/${mob}/items/${run.id}`).set(as(quinn)).expect(200)).body;
  const res = await http()
    .put(`/api/v1/projects/${mob}/items/${run.id}/draft`)
    .set(as(quinn))
    .send({ revision: detail.version.revision, title: detail.item.title, ownerId: detail.item.ownerId, contentLanguage: 'en', data: { ...detail.version.data, ...data } });
  expect(res.status).toBe(200);
  return res.body.data as Record<string, unknown>;
}

const defectJobs = () => asOwner((tx) => tx.syncJob.findMany({ where: { itemId: run.id, kind: 'push_defects' }, orderBy: { createdAt: 'asc' } }));
const rows = () => asOwner((tx) => tx.toolDefect.findMany({ where: { runId: run.id }, orderBy: { defectKey: 'asc' } }));
const bugs = () => [...ado.workItems.values()].filter((w) => w.type === 'Bug').sort((a, b) => a.id - b.id);
const workItemOf = (itemId: string) => asOwner(async (tx) => Number((await tx.externalReference.findFirstOrThrow({ where: { itemId } })).externalId));
async function runUntilDone() {
  for (let i = 0; i <= 14; i += 2) {
    await jobs.runDue(later(i * 5));
    const last = (await defectJobs()).at(-1);
    if (last && last.status !== 'queued' && last.status !== 'running') break;
  }
}

const DEF_EXPIRED = { title: 'Expired card is accepted', severity: 'major', case: 'TC-02', status: 'open' };

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { secrets: new FakeSecretStore(), ado });
  jobs = app.get(SyncJobsService);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  [mob] = acme.projectIds;
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula Owner');
  await addToProjects(owner, acme.tenantId, paula.userId, [mob], ['product_owner', 'requester', 'sponsor', 'business_analyst']);
  tom = await createPerson(owner, issuer, acme.tenantId, 'Tom Lead');
  await addToProjects(owner, acme.tenantId, tom.userId, [mob], ['tech_lead']);
  quinn = await createPerson(owner, issuer, acme.tenantId, 'Quinn QA');
  await addToProjects(owner, acme.tenantId, quinn.userId, [mob], ['qa_engineer']);

  await http().put('/api/v1/tenant/azure-devops').set(as(adminToken)).send({ organizationUrl: ORG, authMethod: 'pat', secret: 'acme-token-value' }).expect(200);
  const mapped = await http().put(`/api/v1/projects/${mob}/project-tool/mapping`).set(as(adminToken)).send({ externalProjectId: AGILE_PROJECT, area: 'Mobile Banking\\Onboarding' }).expect(200);
  // US-1505: the mapping page suggests the process's Bug type.
  expect(mapped.body.mapping.bugType).toBe('Bug');

  const br = await createItem(paula, 'business_request', 'Open accounts online');
  await approved(br.id, {});
  const epic = await createItem(paula, 'epic', 'Digital onboarding', br.id);
  await approved(epic.id, { objective: 'Onboard online.' });
  feature = await createItem(paula, 'feature', 'Identity check', epic.id);
  await approved(feature.id, {});
  story = await createItem(paula, 'user_story', 'Upload my ID card', feature.id);
  await approved(story.id, { persona: 'new customer', need: 'upload my ID card', benefit: 'I open an account' });
  const plan = await createItem(tom, 'development_preparation', 'Plan', story.id);
  await approved(plan.id, {});
  const record = await createItem(tom, 'implementation', 'Built', plan.id);
  await approved(record.id, {});
  strategy = await createItem(quinn, 'test_strategy', 'ID check tests', feature.id);
  await approved(strategy.id, {
    test_cases: [
      { id: 'TC-01', title: 'Valid card', story: story.code },
      { id: 'TC-02', title: 'Expired card', story: story.code },
    ],
  });
  run = await createItem(quinn, 'qa_validation', 'Test run 1', strategy.id);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-1505 a saved defect becomes a Bug', () => {
  it('reads only numbered defects with a title', () => {
    expect(runDefects({ defects: [{ id: 'DEF-01', title: ' Crash ', severity: 'critical', case: 'TC-01' }, { id: 'DEF-02' }, { title: 'no number' }, null] })).toEqual([
      { key: 'DEF-01', title: 'Crash', severity: 'critical', caseKey: 'TC-01' },
    ]);
    expect(['Closed', 'resolved', 'Done'].every((boardState) => closedOnBoard({ boardState, boardDone: null }))).toBe(true);
    expect(closedOnBoard({ boardState: 'Active', boardDone: null })).toBe(false);
    // US-1909: a tool that says itself what is finished is believed, whatever the state is called.
    expect(closedOnBoard({ boardState: 'Livré', boardDone: true })).toBe(true);
    expect(closedOnBoard({ boardState: 'Done', boardDone: false })).toBe(false);
  });

  it('queues nothing while no defect has a title, then one job that sends the story first and the Bug under it', async () => {
    await save({ environment: 'test', build: '2.4.0-rc.2', results: [{ case: 'TC-02', result: 'failed' }] });
    expect(await defectJobs()).toHaveLength(0);
    const data = await save({ defects: [DEF_EXPIRED] });
    expect((data.defects as { id: string }[])[0]!.id).toBe('DEF-01');
    expect(await defectJobs()).toHaveLength(1);
    // The same defects saved again queue nothing new.
    await save({ summary: 'Typing the summary.' });
    expect(await defectJobs()).toHaveLength(1);

    await runUntilDone();
    expect((await defectJobs())[0]).toMatchObject({ status: 'succeeded' });
    const parent = await workItemOf(story.id);
    expect(bugs()).toHaveLength(1);
    const bug = bugs()[0]!;
    expect(bug.fields).toMatchObject({
      'System.Title': 'DEF-01 Expired card is accepted',
      'System.AreaPath': 'Mobile Banking\\Onboarding',
      'Microsoft.VSTS.Common.Severity': '2 - High',
      'System.Tags': `${defectTag(run.id, 'DEF-01')}; ${run.code}`,
    });
    const repro = String(bug.fields['Microsoft.VSTS.TCM.ReproSteps']);
    expect(repro).toContain('TC-02');
    expect(repro).toContain('2.4.0-rc.2');
    expect(repro).toContain(`From QA validation ${run.code}`);
    expect(bug.relations).toEqual([{ rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${ORG}/_apis/wit/workItems/${parent}` }]);
    expect((await rows()).map((r) => [r.defectKey, r.ticketId, r.storyId, r.severity])).toEqual([['DEF-01', String(bug.id), story.id, 'major']]);
    const audit = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'qa_validation.defects_sent_to_tool');
    expect(audit?.details).toMatchObject({ code: run.code, created: 1, updated: 0, removed: 0 });
  });

  it('updates the same Bug when the defect changes, puts a defect without a case under the Feature, and never makes a second Bug after a stop', async () => {
    await save({ defects: [{ ...DEF_EXPIRED, id: 'DEF-01', title: 'Expired ID card is accepted', severity: 'critical' }, { title: 'Typo on the result page', severity: 'minor', status: 'open' }] });
    // A stop after creating DEF-01's Bug but before it was recorded (only the owner role can delete).
    await asOwner((tx) => tx.$executeRaw`DELETE FROM tool_defects WHERE run_id = ${run.id}::uuid AND defect_key = 'DEF-01'`);
    await runUntilDone();
    expect(bugs()).toHaveLength(2);
    const [first, second] = bugs();
    expect(first!.fields).toMatchObject({ 'System.Title': 'DEF-01 Expired ID card is accepted', 'Microsoft.VSTS.Common.Severity': '1 - Critical' });
    expect(second!.fields['System.Title']).toBe('DEF-02 Typo on the result page');
    expect(second!.relations[0]!.url).toBe(`${ORG}/_apis/wit/workItems/${await workItemOf(feature.id)}`);
    expect((await rows()).map((r) => [r.defectKey, r.ticketId])).toEqual([
      ['DEF-01', String(first!.id)],
      ['DEF-02', String(second!.id)],
    ]);
  });

  it('tags the Bug of a defect taken out of the run, and never deletes it', async () => {
    const detail = (await http().get(`/api/v1/projects/${mob}/items/${run.id}`).set(as(quinn)).expect(200)).body;
    await save({ defects: (detail.version.data.defects as { id: string }[]).filter((d) => d.id !== 'DEF-02') });
    await runUntilDone();
    expect(bugs()).toHaveLength(2);
    expect(String(bugs()[1]!.fields['System.Tags'])).toContain(REMOVED_TAG);
    expect((await rows()).find((r) => r.defectKey === 'DEF-02')!.removedAt).not.toBeNull();
  });

  it('sends nothing when the project sends no defects', async () => {
    await asOwner((tx) => tx.toolMapping.updateMany({ data: { bugType: null } }));
    const before = (await defectJobs()).length;
    await save({ defects: [{ ...DEF_EXPIRED, id: 'DEF-01', title: 'Expired ID card is accepted again' }] });
    expect(await defectJobs()).toHaveLength(before);
    await asOwner((tx) => tx.toolMapping.updateMany({ data: { bugType: 'Bug' } }));
    await save({ defects: [{ ...DEF_EXPIRED, id: 'DEF-01', title: 'Expired ID card is accepted', severity: 'critical' }] });
    await runUntilDone();
  });
});

describe('US-1506 and US-1507 the board read back, and open defects', () => {
  it('counts open defects per Feature and on the trace of the Feature and the story, critical first', async () => {
    const dash = (await http().get(`/api/v1/projects/${mob}/dashboard`).set(as(paula)).expect(200)).body;
    expect(dash.totals.openDefects).toEqual({ total: 1, critical: 1, major: 0, minor: 0 });
    expect(dash.openDefects).toEqual([expect.objectContaining({ feature: expect.objectContaining({ id: feature.id }), total: 1, critical: 1 })]);
    const trace = (await http().get(`/api/v1/projects/${mob}/items/${story.id}/trace`).set(as(paula)).expect(200)).body;
    expect(trace.openDefects.counts).toEqual({ total: 1, critical: 1, major: 0, minor: 0 });
    expect(trace.openDefects.list[0]).toMatchObject({ run: { id: run.id, code: run.code }, key: 'DEF-01', severity: 'critical', caseKey: 'TC-02' });
    expect((await http().get(`/api/v1/projects/${mob}/items/${feature.id}/trace`).set(as(paula)).expect(200)).body.openDefects.counts.total).toBe(1);
  });

  it('shows each Bug’s state and assignee name; a Bug closed on the board counts as fixed everywhere', async () => {
    await save({ recommendation: 'ready' });
    expect((await http().post(`/api/v1/projects/${mob}/items/${run.id}/check`).set(as(quinn)).expect(201)).body.errors).toContainEqual({ check: 'ready_with_open_defect', field: 'recommendation' });

    const bug = bugs()[0]!;
    ado.edit(ORG, bug.id, { 'System.State': 'Closed', 'System.AssignedTo': { displayName: 'Dana Developer', uniqueName: 'dana@example.com' } });
    await app.get(ToolReadBackService).schedule();
    await jobs.runDue(later(120));
    const res = await http().get(`/api/v1/projects/${mob}/items/${run.id}/ticket`).set(as(quinn)).expect(200);
    expect(res.body.defects[0]).toMatchObject({ defectKey: 'DEF-01', ticketId: String(bug.id), boardState: 'Closed', boardAssignee: 'Dana Developer', fixedOnBoard: true });
    expect(JSON.stringify(res.body)).not.toContain('dana@example.com');

    expect((await http().post(`/api/v1/projects/${mob}/items/${run.id}/check`).set(as(quinn)).expect(201)).body.errors).not.toContainEqual({ check: 'ready_with_open_defect', field: 'recommendation' });
    const dash = (await http().get(`/api/v1/projects/${mob}/dashboard`).set(as(paula)).expect(200)).body;
    expect(dash.totals.openDefects.total).toBe(0);
    expect(dash.openDefects).toEqual([]);
  });
});
