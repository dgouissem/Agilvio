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
    // An Epic is only a label in this project: it has no issue to link.
    expect((await http().post(url(`/items/${epic.id}/ticket/link`)).set(admin).send({ ticketId: old.key })).body.code).toBe('STAGE_NOT_SYNCED');
  });
});
