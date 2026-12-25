/** US-1808 and F19.2: Jira passes the common connector tests, and sends the way Jira needs it. */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { adfText } from '../src/integrations/jira/adf.js';
import { DEMO_SITE, FakeJiraClient, type } from '../src/integrations/jira/fake-jira-client.js';
import { JiraError } from '../src/integrations/jira/jira-client.js';
import { ToolConnectors } from '../src/integrations/project-tools/connectors.js';
import { ToolReadBackService } from '../src/integrations/project-tools/read-back.service.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { connectorContract } from './connector-contract.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const SITES = { one: DEMO_SITE, two: { id: '22222222-aaaa-4bbb-8ccc-000000000002', name: 'globex', url: 'https://globex.atlassian.net' } };

async function connect(app: INestApplication, headers: Record<string, string>, code: string) {
  const { body } = await request(app.getHttpServer()).post('/api/v1/tenant/jira/authorize').set(headers).expect(200);
  await request(app.getHttpServer()).post('/api/v1/tenant/jira/finish').set(headers).send({ code, state: new URL(body.url).searchParams.get('state') }).expect(200);
}

const jira = new FakeJiraClient();
for (const site of ['one', 'two'] as const) {
  jira.approvals.set(site, [SITES[site]]);
  jira.projectsOf.set(SITES[site].id, [{ id: '10000', key: 'KAN', name: 'Kanban', types: [type('1', 'Initiative', 2), type('2', 'Epic', 1), type('3', 'Story', 0), type('4', 'Bug', 0), type('5', 'Sub-task', -1)] }]);
}
connectorContract('Jira Cloud', {
  tool: 'jira',
  projectId: '10000',
  otherPriority: '5',
  start: (keys) => createTestApp(keys, undefined, undefined, undefined, undefined, { jira }),
  connect: (app, _company, headers, site) => connect(app, headers, site),
  tickets: (site) => jira.stored.filter((i) => i.siteId === SITES[site].id).map((i) => ({ id: i.key, title: i.summary, labels: i.labels, parentId: i.parentKey, priority: i.priorityId })),
  edit: (site, id, { title, state, assignee }) => jira.edit(SITES[site].id, id, { ...(title ? { summary: title } : {}), ...(state ? { status: state } : {}), ...(assignee ? { assignee } : {}) }),
  failNextWrite: (how) => {
    if (how === 'busy') jira.failWrites.push(new JiraError('JIRA_BUSY', 'Jira asked to wait.', 429, 60));
    // Refused again after the keys were renewed.
    if (how === 'refused_sign_in') jira.failWrites.push(...[1, 2].map(() => new JiraError('JIRA_SIGN_IN_FAILED', 'Jira did not accept the sign-in.', 401)));
    if (how === 'lost_answer') jira.failWrites.push('lost');
  },
});

describe('F19.2 what is particular to Jira', () => {
  const owner = ownerPrisma();
  const own = new FakeJiraClient();
  let app: INestApplication;
  let acme: Company;
  let admin: Record<string, string>;
  let jobs: SyncJobsService;
  const http = () => request(app.getHttpServer());
  const url = (path: string) => `/api/v1/projects/${acme.projectIds[0]}${path}`;
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const ctx = () => ({ tenantId: acme.tenantId, tenantAdmin: false, userId: acme.adminUserId, email: '', platformOperator: false, correlationId: randomUUID() });
  const issuesOf = (id: string) => own.stored.filter((i) => i.labels.includes(`dp-${id}`));
  const inAcme = <T>(fn: (tx: Parameters<Parameters<TenantDb['withTenant']>[1]>[0]) => Promise<T>) => app.get(TenantDb).withTenant(ctx(), fn) as Promise<T>;
  const asOwner = (fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<unknown>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      await fn(tx);
    });

  async function create(stage: string, title: string, parentId?: string) {
    const res = await http().post(url('/items')).set(admin).send({ stage, title, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return res.body as { id: string; code: string };
  }
  async function approve(id: string, data: Record<string, unknown> = {}) {
    await asOwner(async (tx) => {
      const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
      await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
      await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE id = ${v.id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
    });
    await inAcme(async (tx) => app.get(ItemMovesService).applyDecision(tx, ctx(), await app.get(ItemsService).load(tx, acme.projectIds[0]!, id), 'approve'));
  }
  let epic: { id: string; code: string };
  let feature: { id: string; code: string };

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys, undefined, undefined, undefined, undefined, { jira: own });
    jobs = app.get(SyncJobsService);
    acme = await createCompany(owner, 'Acme', ['MOB']);
    admin = { Authorization: `Bearer ${await issuer.token({ sub: randomUUID(), email: acme.adminEmail })}`, 'X-Tenant-Id': acme.tenantId };
    const helper = await createPerson(owner, issuer, acme.tenantId, 'Helper');
    await addToProjects(owner, acme.tenantId, helper.userId, acme.projectIds, ['requester', 'sponsor']);
    const br = await create('business_request', 'Open accounts online');
    await asOwner(async (tx) => {
      await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${br.id}::uuid`;
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${br.id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${br.id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${br.id}::uuid`;
    });
    // Approved before the project is mapped (US-1908).
    epic = await create('epic', 'Digital onboarding', br.id);
    await approve(epic.id, { objective: 'Open an account online.' });
    feature = await create('feature', 'Identity check', epic.id);
    await approve(feature.id, { description: 'Prove who you are.', priority: '2' });
    await connect(app, admin, 'fake-code');
    await http().put(url('/project-tool/mapping')).set(admin).send({ tool: 'jira', externalProjectId: '10000' }).expect(200);
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('US-1908 previews the items approved earlier; an Epic that is a label is not one of them', async () => {
    const { body } = await http().get(url('/project-tool/backfill')).set(admin).expect(200);
    expect(body).toMatchObject({ tool: 'jira', counts: { create: 1 }, items: [{ code: feature.code, action: 'create' }] });
    expect(own.stored).toEqual([]);
    await http().post(url('/project-tool/backfill')).set(admin).expect(200);
    await jobs.runDue(later(1));
  });

  it('US-1904 a Feature becomes a Jira Epic with the label of its platform Epic', async () => {
    const [issue, ...more] = issuesOf(feature.id);
    expect(more).toEqual([]);
    expect(issue).toMatchObject({ type: 'Epic', summary: 'Identity check', parentKey: null, priorityId: '2', labels: expect.arrayContaining([feature.code, epic.code]) });
    expect(adfText(issue!.description)).toContain('Prove who you are.');
    const { body } = await http().get(url(`/items/${feature.id}/ticket`)).set(admin).expect(200);
    expect(body.reference).toMatchObject({ externalId: issue!.key, url: `https://acme-bank.atlassian.net/browse/${issue!.key}` });
  });

  it('US-1904 after a lost answer nothing else sends the item until Jira can show the issue', async () => {
    const f = await create('feature', 'Address check', epic.id);
    own.failWrites.push('lost');
    await approve(f.id, { description: 'One.' });
    await jobs.runDue();
    const [made] = issuesOf(f.id);
    own.unseen.add(made!.key);
    const job = await inAcme((tx) => tx.syncJob.findFirstOrThrow({ where: { itemId: f.id } }));
    expect(job).toMatchObject({ status: 'queued', errorCode: 'JIRA_ANSWER_LOST', holdItem: true });
    expect(job.nextRunAt.getTime() - Date.now()).toBeGreaterThan(3 * 60_000);
    // A newer send of the same item, queued meanwhile, waits too.
    await inAcme((tx) => jobs.enqueue(tx, acme.tenantId, { projectId: acme.projectIds[0]!, itemId: f.id, kind: 'push_item', dedupeKey: `push:${f.id}:other`, createdById: acme.adminUserId }));
    await jobs.runDue(later(2));
    expect(issuesOf(f.id)).toHaveLength(1);
    own.unseen.clear();
    await jobs.runDue(later(5));
    expect(issuesOf(f.id)).toHaveLength(1);
    expect(await inAcme((tx) => tx.syncJob.count({ where: { itemId: f.id, status: 'succeeded', holdItem: false } }))).toBe(2);
  });

  it('US-1904 when no issue was made, the next try makes it', async () => {
    const f = await create('feature', 'Phone check', epic.id);
    own.failWrites.push(new JiraError('JIRA_ERROR', 'Jira answered 503.', 503));
    await approve(f.id, { description: 'Two.' });
    await jobs.runDue();
    expect(issuesOf(f.id)).toEqual([]);
    await jobs.runDue(later(5));
    expect(issuesOf(f.id)).toHaveLength(1);
  });

  it('US-1911 waits as long as Jira asks', async () => {
    const f = await create('feature', 'Mail check', epic.id);
    own.failWrites.push(new JiraError('JIRA_BUSY', 'Jira asked to wait.', 429, 1800));
    await approve(f.id, { description: 'Three.' });
    await jobs.runDue();
    await jobs.runDue(later(20));
    expect(issuesOf(f.id)).toEqual([]);
    await jobs.runDue(later(31));
    expect(issuesOf(f.id)).toHaveLength(1);
  });

  it('US-1906 and US-1907: a task goes under its story, a defect is linked to it once', async () => {
    const session = await app.get(ToolConnectors).get('jira').open(ctx(), { id: '10000', name: '', area: null });
    const target = await own.exchangeCode('fake-code').then((k) => ({ siteId: DEMO_SITE.id, accessToken: k.accessToken }));
    const story = await own.createIssue(target, '10000', '10002', { summary: 'Scan', description: { version: 1, type: 'doc', content: [] }, labels: [] });
    const part = { link: 'https://platform.example/i/1', language: 'fr' as const, parentId: story.key, ticketId: null };
    const task = await session.sendTask({ ...part, type: 'Sub-task', label: 'dp-p-TSK-01', task: { key: 'TSK-01', task: 'Build', kind: null, component: 'App', estimate: 5 }, plan: { code: 'DP-0001', version: 2 }, wasRemoved: false });
    expect(task.board.remainingWork).toBe(5);
    const stored = own.stored.find((i) => i.key === task.id)!;
    expect(stored.parentKey).toBe(story.key);
    expect(adfText(stored.description)).toBe('Composant: App\nEstimation: 5 heures\nIssu du plan de développement DP-0001, version approuvée 2');

    const defect = { ...part, type: 'Bug', label: 'dp-r-DEF-01', defect: { key: 'DEF-01', title: 'Expired card', severity: 'major', caseKey: 'TC-01' }, run: { code: 'QA-0001', build: null, environment: null } };
    const bug = await session.sendDefect(defect);
    await session.sendDefect({ ...defect, ticketId: bug.id });
    expect(own.stored.find((i) => i.key === bug.id)).toMatchObject({ parentKey: null, linkedTo: [story.key] });
    // Without a story it goes under its Feature, the Jira Epic.
    const other = await session.sendDefect({ ...defect, label: 'dp-r-DEF-02', parentId: issuesOf(feature.id)[0]!.key });
    expect(own.stored.find((i) => i.key === other.id)).toMatchObject({ parentKey: issuesOf(feature.id)[0]!.key, linkedTo: [] });
  });

  it('US-1908 links an existing issue by its key, and refuses one of another type', async () => {
    const target = await own.exchangeCode('fake-code').then((k) => ({ siteId: DEMO_SITE.id, accessToken: k.accessToken }));
    const empty = { description: { version: 1 as const, type: 'doc' as const, content: [] }, labels: ['team-label'] };
    const old = await own.createIssue(target, '10000', '10001', { ...empty, summary: 'Old epic' });
    const task = await own.createIssue(target, '10000', '10003', { ...empty, summary: 'Old task' });
    const f = await create('feature', 'Signature', epic.id);
    const link = (ticketId: string) => http().post(url(`/items/${f.id}/ticket/link`)).set(admin).send({ ticketId });
    expect((await link(task.key)).body.code).toBe('TICKET_WRONG_TYPE');
    expect((await link('MOB-999')).body.code).toBe('TICKET_NOT_FOUND');
    expect((await link(old.key.toLowerCase())).status).toBeLessThan(300);
    await approve(f.id, { description: 'Sign.' });
    await jobs.runDue(later(1));
    expect(own.stored.find((i) => i.key === old.key)).toMatchObject({ summary: 'Signature', labels: expect.arrayContaining(['team-label', f.code]) });
    // An Epic is only a label in this project: it has no issue to link, and its page says so.
    expect((await http().get(url(`/items/${epic.id}/ticket`)).set(admin).expect(200)).body).toMatchObject({ asLabel: true, reference: null });
    expect((await http().get(url(`/items/${f.id}/ticket`)).set(admin).expect(200)).body.asLabel).toBe(false);
    expect((await http().post(url(`/items/${epic.id}/ticket/link`)).set(admin).send({ ticketId: old.key })).body.code).toBe('STAGE_NOT_SYNCED');
  });

  // ----- F19.3 -----

  const readBack = async () => {
    await app.get(ToolReadBackService).schedule();
    await jobs.runDue(later(1));
    return inAcme((tx) => tx.syncJob.findFirstOrThrow({ where: { kind: 'pull_changes' }, orderBy: { createdAt: 'desc' } }));
  };
  const refOf = (itemId: string) => inAcme((tx) => tx.externalReference.findFirstOrThrow({ where: { itemId } }));

  it('US-1909 shows status, sprint, assignee and estimate, and knows a finished status by any name', async () => {
    const { body } = await http().get(url('/project-tool/projects/10000')).query({ tool: 'jira' }).set(admin).expect(200);
    const { sprint, effort } = body.suggested.feature.fields;
    const key = (await refOf(feature.id)).externalId;
    own.edit(DEMO_SITE.id, key, {
      status: 'Livré',
      statusCategory: 'done',
      assignee: 'Dana Developer',
      custom: { ...(sprint ? { [sprint]: [{ name: 'Sprint 1', state: 'closed' }, { name: 'Sprint 2', state: 'active' }] } : {}), ...(effort ? { [effort]: 5 } : {}) },
    });
    expect((await readBack()).result).toMatchObject({ all: true });
    expect(await refOf(feature.id)).toMatchObject({ boardState: 'Livré', boardDone: true, boardAssignee: 'Dana Developer', boardSprint: sprint ? 'Sprint 2' : null, boardEffort: effort ? 5 : null });
  });

  it('US-1911 then reads only what changed', async () => {
    own.readKeys.length = 0;
    const before = await refOf(feature.id);
    expect((await readBack()).result).toMatchObject({ all: false, read: 0 });
    expect(own.readKeys).toEqual([]);
    // Looked at, though not read.
    expect((await refOf(feature.id)).readAt!.getTime()).toBeGreaterThan(before.readAt!.getTime());
  });

  it('US-1910 an edit becomes one proposal, our own sends never do', async () => {
    const proposals = () => inAcme((tx) => tx.toolProposal.findMany({ where: { status: 'open' } }));
    expect(await proposals()).toEqual([]);
    const { externalId } = await refOf(feature.id);
    own.edit(DEMO_SITE.id, externalId, { summary: 'Identity check, edited' }, 'Sam Writer');
    own.readKeys.length = 0;
    await readBack();
    expect(own.readKeys).toEqual([externalId]);
    expect(await proposals()).toMatchObject([{ itemId: feature.id, changedBy: 'Sam Writer', fields: { title: { sent: 'Identity check', now: 'Identity check, edited' } } }]);
  });

  it('follows an issue whose key changed in Jira', async () => {
    const { externalId } = await refOf(feature.id);
    own.rename(DEMO_SITE.id, externalId, 'NEW-7');
    // Seen when everything is read, at the latest an hour later.
    await inAcme((tx) => tx.syncJob.updateMany({ where: { kind: 'pull_changes' }, data: { startedAt: new Date(Date.now() - 2 * 3_600_000) } }));
    await readBack();
    expect(await refOf(feature.id)).toMatchObject({ externalId: 'NEW-7', url: 'https://acme-bank.atlassian.net/browse/NEW-7', missing: false });
    // The old key is the same issue: it cannot go to a second item.
    const other = await create('feature', 'Second', epic.id);
    expect((await http().post(url(`/items/${other.id}/ticket/link`)).set(admin).send({ ticketId: externalId })).body.code).toBe('TICKET_LINKED');
  });

  it('US-1911 waits when Jira says so, without calling again, and the usage is shown', async () => {
    const f = await create('feature', 'Late check', epic.id);
    own.throttled = new JiraError('JIRA_BUSY', 'Jira asked to wait.', 429, 1);
    await approve(f.id, { description: 'Four.' });
    await inAcme((tx) => tx.syncJob.updateMany({ where: { itemId: f.id }, data: { attempts: 6 } }));
    await jobs.runDue(later(1));
    // Told to wait: not given up, however often it was tried.
    const job = await inAcme((tx) => tx.syncJob.findFirstOrThrow({ where: { itemId: f.id } }));
    expect(job).toMatchObject({ status: 'queued', errorCode: 'JIRA_BUSY' });
    own.throttled = null;
    // Still within the second Jira asked for: refused by the platform itself.
    expect((await http().get(url('/project-tool/projects')).query({ tool: 'jira' }).set(admin)).body.code).toBe('JIRA_BUSY');
    await new Promise((r) => setTimeout(r, 1100));
    await jobs.runDue(later(90));
    expect(issuesOf(f.id)).toHaveLength(1);
    const { body } = await http().get('/api/v1/tenant/jira').set(admin).expect(200);
    expect(body.usage.day.refused).toBe(1);
    expect(body.usage.day.points).toBeGreaterThan(body.usage.day.calls);
  });

  it('US-1911 leaves the rest of the allowance to sends', async () => {
    own.nearLimit = true;
    const f = await create('feature', 'Last check', epic.id);
    await approve(f.id, { description: 'Five.' });
    await jobs.runDue(later(1));
    expect(issuesOf(f.id)).toHaveLength(1);
    expect(await readBack()).toMatchObject({ status: 'queued', errorCode: 'JIRA_BUSY' });
  });
});
