/**
 * Release 3, F11.2 Tasks on the Azure DevOps board: an approved development
 * plan's tasks become Tasks under the story's work item, one job per plan
 * version and never a duplicate (US-1105); state, assignee name and
 * remaining work come back (US-1106); a task a newer plan drops is marked
 * removed, never deleted (US-1107).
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
import { ToolReadBackService } from '../src/integrations/project-tools/read-back.service.js';
import { REMOVED_TAG } from '../src/integrations/project-tools/connector.js';
import { planTasks, taskTag } from '../src/integrations/project-tools/tasks.js';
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
let adminToken: string;
type Person = { userId: string; token: string };
let paula: Person;
let tom: Person;
let mob: string;
let story: { id: string; code: string };
let techSpec: { id: string; code: string };
let plan: { id: string; code: string };

const http = () => request(app.getHttpServer());
const as = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': acme.tenantId });
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    return fn(tx);
  });
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

async function createItem(who: Person, stage: string, title: string, parentId?: string) {
  const res = await http().post(`/api/v1/projects/${mob}/items`).set(as(who.token)).send({ stage, title, ...(parentId ? { parentId } : {}) });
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

/** The approval goes through the real decision, as the last approver's would. */
async function approve(id: string, data: Record<string, unknown>) {
  await inReview(id, data);
  const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
  await app.get(TenantDb).withTenant(ctx, async (tx) => {
    const loaded = await app.get(ItemsService).load(tx, mob, id);
    await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, 'approve');
  });
}

/** Approved without the decision: nothing is sent. */
const approvedEarlier = async (id: string, data: Record<string, unknown>) => {
  await inReview(id, data);
  await asOwner(async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status = 'in_review'`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });
};

/** A new version of an approved plan, approved again (Reopen, edit, approve). */
async function approveAgain(id: string, data: Record<string, unknown>) {
  await asOwner(async (tx) => {
    const last = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' } });
    await tx.itemVersion.create({
      data: {
        tenantId: acme.tenantId,
        itemId: id,
        number: last.number + 1,
        formKey: last.formKey,
        formVersion: last.formVersion,
        contentLanguage: last.contentLanguage,
        data: { ...(last.data as object), ...data } as object,
        updatedById: last.updatedById,
      },
    });
    await tx.$executeRaw`UPDATE items SET status = 'draft' WHERE id = ${id}::uuid`;
  });
  await approve(id, {});
}

const taskJobs = () => asOwner((tx) => tx.syncJob.findMany({ where: { itemId: plan.id, kind: 'push_tasks' }, orderBy: { createdAt: 'asc' } }));
const rows = () => asOwner((tx) => tx.toolTask.findMany({ where: { planId: plan.id }, orderBy: { taskKey: 'asc' } }));
const tasksOnBoard = () => [...ado.workItems.values()].filter((w) => w.type === 'Task' && String(w.fields['System.Tags']).includes(`dp-${plan.id}`));
const storyRef = () => asOwner((tx) => tx.externalReference.findFirstOrThrow({ where: { itemId: story.id } }));

const TASKS = [
  { id: 'TSK-01', task: 'Upload screen', kind: 'development', component: 'TS-0001/CMP-01', estimate: 12 },
  { id: 'TSK-02', task: 'Store the result', kind: 'development', component: 'TS-0001/CMP-02', estimate: 8 },
  { id: 'TSK-03', task: 'API tests', kind: 'test', component: 'TS-0001/CMP-01', estimate: 6 },
];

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

  await http().put('/api/v1/tenant/azure-devops').set(as(adminToken)).send({ organizationUrl: ORG, authMethod: 'pat', secret: 'acme-token-value' }).expect(200);
  const mapped = await http().put(`/api/v1/projects/${mob}/project-tool/mapping`).set(as(adminToken)).send({ externalProjectId: AGILE_PROJECT, area: 'Mobile Banking\\Onboarding' }).expect(200);
  expect(mapped.body.mapping.taskType).toBe('Task');

  // Approved before: nothing of the chain is on the board yet.
  const br = await createItem(paula, 'business_request', 'Open accounts online');
  await approvedEarlier(br.id, {});
  const epic = await createItem(paula, 'epic', 'Digital onboarding', br.id);
  await approvedEarlier(epic.id, { objective: 'Onboard online.' });
  const feature = await createItem(paula, 'feature', 'Identity check', epic.id);
  await approvedEarlier(feature.id, {});
  story = await createItem(paula, 'user_story', 'Upload my ID card', feature.id);
  await approvedEarlier(story.id, { persona: 'new customer', need: 'upload my ID card', benefit: 'I open an account' });
  techSpec = await createItem(tom, 'technical_spec', 'ID check service', feature.id);
  await approvedEarlier(techSpec.id, { components: [{ id: 'CMP-01', component: 'Upload screen' }, { id: 'CMP-02', component: 'Result store' }] });
  plan = await createItem(tom, 'development_preparation', 'Plan for the ID upload', story.id);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-1105 tasks go to the board when the plan is approved', () => {
  it('reads only numbered tasks from the plan', () => {
    expect(planTasks({ tasks: [{ id: 'TSK-01', task: ' Screen ', estimate: 4 }, { task: 'no number yet' }, null] })).toEqual([
      { key: 'TSK-01', task: 'Screen', kind: null, component: null, estimate: 4 },
    ]);
  });

  it('queues one job per plan version; the story is sent first, then each task under it', async () => {
    await approve(plan.id, { tasks: TASKS });
    const queued = await taskJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ status: 'queued', dedupeKey: `tasks:${plan.id}:v1` });

    // The story is not on the board: it goes first (and its Feature and Epic before it).
    await jobs.runDue();
    expect((await taskJobs())[0]).toMatchObject({ status: 'queued', errorCode: 'PARENT_NOT_SENT' });
    for (let i = 2; i <= 12 && (await taskJobs())[0]!.status !== 'succeeded'; i += 2) await jobs.runDue(later(i * 5));
    expect((await taskJobs())[0]).toMatchObject({ status: 'succeeded' });

    const parent = Number((await storyRef()).externalId);
    const board = tasksOnBoard().sort((a, b) => a.id - b.id);
    expect(board).toHaveLength(3);
    const first = board[0]!;
    expect(first.fields).toMatchObject({
      'System.Title': 'TSK-01 Upload screen',
      'System.AreaPath': 'Mobile Banking\\Onboarding',
      'Microsoft.VSTS.Scheduling.OriginalEstimate': 12,
      'Microsoft.VSTS.Scheduling.RemainingWork': 12,
      'Microsoft.VSTS.Common.Activity': 'Development',
      'System.Tags': `${taskTag(plan.id, 'TSK-01')}; ${plan.code}`,
    });
    expect(String(first.fields['System.Description'])).toContain('TS-0001/CMP-01');
    expect(String(first.fields['System.Description'])).toContain(`${plan.code}, approved version 1`);
    expect(board[2]!.fields['Microsoft.VSTS.Common.Activity']).toBe('Testing');
    for (const w of board) expect(w.relations).toEqual([{ rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${ORG}/_apis/wit/workItems/${parent}` }]);
    expect((await rows()).map((r) => [r.taskKey, r.sentVersion, r.removedAt])).toEqual([
      ['TSK-01', 1, null],
      ['TSK-02', 1, null],
      ['TSK-03', 1, null],
    ]);
    const audit = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'plan.tasks_sent_to_tool');
    expect(audit?.details).toMatchObject({ code: plan.code, version: 1, created: 3, updated: 0, removed: 0 });
  });

  it('never makes a second work item: not on a run again, nor after a stop before the platform recorded it', async () => {
    const two = (await rows()).find((r) => r.taskKey === 'TSK-02')!;
    // A stop after creating TSK-02's work item but before it was recorded (only the owner role can delete).
    await asOwner((tx) => tx.$executeRaw`DELETE FROM tool_tasks WHERE id = ${two.id}::uuid`);
    await asOwner((tx) => tx.$executeRaw`UPDATE sync_jobs SET status = 'queued', next_run_at = now() WHERE item_id = ${plan.id}::uuid AND kind = 'push_tasks'`);
    await jobs.runDue();
    expect(tasksOnBoard()).toHaveLength(3);
    // The tag found the work item again.
    expect((await rows()).find((r) => r.taskKey === 'TSK-02')!.ticketId).toBe(two.ticketId);
  });

  it('retries when Azure DevOps is busy, without duplicates', async () => {
    await approveAgain(plan.id, { tasks: TASKS.map((t) => (t.id === 'TSK-01' ? { ...t, task: 'Upload screen (camera)' } : t)) });
    ado.failNext.push(new AdoError('ADO_UNREACHABLE', 'Azure DevOps could not be reached.'));
    await jobs.runDue();
    const second = (await taskJobs()).at(-1)!;
    expect(second).toMatchObject({ dedupeKey: `tasks:${plan.id}:v2`, status: 'queued', errorCode: 'ADO_UNREACHABLE' });
    await jobs.runDue(later(5));
    expect((await taskJobs()).at(-1)).toMatchObject({ status: 'succeeded' });
    expect(tasksOnBoard()).toHaveLength(3);
    const first = tasksOnBoard().find((w) => w.fields['System.Title'] === 'TSK-01 Upload screen (camera)');
    expect(first).toBeTruthy();
    // The platform does not reset what Azure DevOps is in charge of.
    expect(first!.fields['Microsoft.VSTS.Scheduling.RemainingWork']).toBe(12);
  });
});

describe('US-1106 the board read back', () => {
  it('shows each task’s state, assignee name and remaining work on the plan', async () => {
    const [t1] = await rows();
    ado.edit(ORG, Number(t1!.ticketId), { 'System.State': 'Active', 'System.AssignedTo': { displayName: 'Dana Developer', uniqueName: 'dana@example.com' }, 'Microsoft.VSTS.Scheduling.RemainingWork': 5 });
    await app.get(ToolReadBackService).schedule();
    await jobs.runDue(later(30));
    const res = await http().get(`/api/v1/projects/${mob}/items/${plan.id}/ticket`).set(as(tom.token)).expect(200);
    expect(res.body.tasks[0]).toMatchObject({ taskKey: 'TSK-01', title: 'Upload screen (camera)', boardState: 'Active', boardAssignee: 'Dana Developer', boardRemainingWork: 5, removedAt: null });
    expect(res.body.lastTasksSend).toMatchObject({ status: 'succeeded' });
    // Display names only: the email is never kept.
    expect(JSON.stringify(await rows())).not.toContain('dana@example.com');
    // Other items carry no task list.
    expect((await http().get(`/api/v1/projects/${mob}/items/${story.id}/ticket`).set(as(tom.token)).expect(200)).body.tasks).toBeNull();
  });
});

describe('US-1107 a dropped task is marked removed, never deleted', () => {
  it('moves it to Removed when the process has that state, and audits it', async () => {
    await approveAgain(plan.id, { tasks: TASKS.filter((t) => t.id !== 'TSK-02') });
    await jobs.runDue(later(60));
    const two = (await rows()).find((r) => r.taskKey === 'TSK-02')!;
    expect(two).toMatchObject({ removedHow: 'state' });
    expect(two.removedAt).not.toBeNull();
    expect(ado.workItems.get(`${ORG}#${two.ticketId}`)!.fields['System.State']).toBe('Removed');
    expect(tasksOnBoard()).toHaveLength(3);
    const audit = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'task_ticket.removed');
    expect(audit?.details).toMatchObject({ code: plan.code, task: 'TSK-02', ticketId: two.ticketId, how: 'state' });
  });

  it('puts a task back on the board when a later plan has it again', async () => {
    await approveAgain(plan.id, { tasks: TASKS });
    await jobs.runDue(later(90));
    const two = (await rows()).find((r) => r.taskKey === 'TSK-02')!;
    expect(two).toMatchObject({ removedAt: null, removedHow: null, sentVersion: 4 });
    expect(ado.workItems.get(`${ORG}#${two.ticketId}`)!.fields['System.State']).toBe('New');
    expect(tasksOnBoard()).toHaveLength(3);
  });

  it('tags it instead when the process has no Removed state', async () => {
    const saved = ado.states.Task!;
    ado.states.Task = ['To Do', 'Doing', 'Done'];
    try {
      await approveAgain(plan.id, { tasks: TASKS.filter((t) => t.id !== 'TSK-03') });
      await jobs.runDue(later(120));
      const three = (await rows()).find((r) => r.taskKey === 'TSK-03')!;
      expect(three).toMatchObject({ removedHow: 'tag' });
      const wi = ado.workItems.get(`${ORG}#${three.ticketId}`)!;
      expect(String(wi.fields['System.Tags']).split('; ')).toContain(REMOVED_TAG);
      expect(wi.fields['System.State']).not.toBe('Removed');
    } finally {
      ado.states.Task = saved;
    }
  });
});

describe('the mapping names the task type (US-1105)', () => {
  it('refuses a type the project does not have and can switch tasks off', async () => {
    const bad = await http().put(`/api/v1/projects/${mob}/project-tool/mapping`).set(as(adminToken)).send({ externalProjectId: AGILE_PROJECT, area: 'Mobile Banking', taskType: 'Chore' }).expect(400);
    expect(bad.body).toMatchObject({ code: 'MAPPING_INVALID', errors: [{ stage: 'task', field: null, code: 'TYPE_NOT_FOUND' }] });
    const off = await http().put(`/api/v1/projects/${mob}/project-tool/mapping`).set(as(adminToken)).send({ externalProjectId: AGILE_PROJECT, area: 'Mobile Banking', taskType: null }).expect(200);
    expect(off.body.mapping.taskType).toBeNull();
    // No task type: an approved plan queues nothing.
    const before = (await taskJobs()).length;
    await approveAgain(plan.id, { tasks: TASKS });
    expect(await taskJobs()).toHaveLength(before);
  });
});
