/** F19.1: connecting a Jira Cloud site (US-1901), keeping it connected (US-1902) and mapping a project (US-1903). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DEMO_SITE, FakeJiraClient } from '../src/integrations/jira/fake-jira-client.js';
import { JiraError } from '../src/integrations/jira/jira-client.js';
import { JiraService } from '../src/integrations/jira/jira.service.js';
import { checkMapping, type ProjectTypes } from '../src/integrations/project-tools/mapping.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { enqueueSyncJob, SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { EmailDispatcherService } from '../src/notifications/email-dispatcher.service.js';
import { createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, FakeSecretStore, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const jira = new FakeJiraClient();
const secrets = new FakeSecretStore();
const mailer = new FakeMailer();
const OTHER_SITE = { id: '22222222-aaaa-4bbb-8ccc-000000000002', name: 'acme-labs', url: 'https://acme-labs.atlassian.net' };
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let app: INestApplication;
let acme: Company;
let globex: Company;
let admin: Record<string, string>;
let globexAdmin: Record<string, string>;
let member: Record<string, string>;
let sends = 0;

const http = () => request(app.getHttpServer());
const url = (path: string) => `/api/v1${path}`;
const project = (path = '') => url(`/projects/${acme.projectIds[0]}/project-tool${path}`);
const headersOf = async (c: Company) => ({ Authorization: `Bearer ${await issuer.token({ sub: randomUUID(), email: c.adminEmail })}`, 'X-Tenant-Id': c.tenantId });
const inAcme = <T>(fn: (tx: Parameters<Parameters<TenantDb['withTenant']>[1]>[0]) => Promise<T>) => app.get(TenantDb).withTenant({ tenantId: acme.tenantId }, fn) as Promise<T>;

/** Approves on Atlassian's page and comes back, up to the last step. */
async function approve(headers: Record<string, string>, code = 'fake-code') {
  const { body } = await http().post(url('/tenant/jira/authorize')).set(headers).expect(200);
  const back = new URL(body.url);
  const res = await http().get(back.pathname).query({ code, state: back.searchParams.get('state') }).expect(302);
  const page = new URL(res.headers.location!);
  expect(page.pathname).toBe('/settings');
  // The web app's sign-in library removes "code=…" and "state=…" from the address, also at the end of a longer name.
  expect(page.search).not.toMatch(/(code|state)=/);
  return { code: page.searchParams.get('jira_grant')!, state: page.searchParams.get('jira_proof')! };
}
const connect = async (headers: Record<string, string>, code?: string) => http().post(url('/tenant/jira/finish')).set(headers).send(await approve(headers, code));
const toolState = async () => (await http().get(url('/tenant/project-tools')).set(admin).expect(200)).body.tools.find((t: { tool: string }) => t.tool === 'jira');

beforeAll(async () => {
  issuer = await createIssuer();
  jira.approvals.set('both', [DEMO_SITE, OTHER_SITE]);
  jira.approvals.set('other', [OTHER_SITE]);
  jira.approvals.set('none', []);
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), mailer, undefined, {
    secrets,
    jira,
    // Stands for the sends of F19.2: any call to the company's site.
    syncHandlers: {
      push_item: async (job) => {
        await app.get(JiraService).use(job.ctx, (client, target) => client.projects(target));
        sends++;
      },
    },
  });
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  admin = await headersOf(acme);
  globexAdmin = await headersOf(globex);
  const person = await createPerson(owner, issuer, acme.tenantId, 'Mia');
  member = { Authorization: `Bearer ${person.token}`, 'X-Tenant-Id': acme.tenantId };
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-1901 connect a Jira site', () => {
  it('is for company admins only', async () => {
    await http().get(url('/tenant/jira')).set(member).expect(403);
    await http().post(url('/tenant/jira/authorize')).set(member).expect(403);
    await http().post(url('/tenant/jira/finish')).set(member).send({ code: 'fake-code', state: 'x' }).expect(403);
  });

  it('says so when the platform has no Jira app', async () => {
    jira.isConfigured = false;
    expect((await http().get(url('/tenant/jira')).set(admin).expect(200)).body).toEqual({ configured: false, connection: null });
    expect((await http().post(url('/tenant/jira/authorize')).set(admin)).body.code).toBe('JIRA_NOT_CONFIGURED');
    jira.isConfigured = true;
  });

  it('connects by approval, and keeps the keys out of the database and the answers', async () => {
    const res = await connect(admin);
    expect(res.status).toBe(200);
    expect(res.body.connection).toMatchObject({ status: 'active', site: DEMO_SITE, approvalNeeded: false, lastTestOk: true });
    expect(JSON.stringify(res.body)).not.toContain('fake-refresh');
    expect(secrets.values.get(`t-${acme.tenantId}-jira`)).toMatch(/^fake-refresh-/);
    expect(JSON.stringify(await inAcme((tx) => tx.integrationConnection.findMany()))).not.toContain('fake-refresh');
    expect(JSON.stringify(await inAcme((tx) => tx.auditEvent.findMany()))).not.toMatch(/fake-(refresh|access|code)/);
    expect(await toolState()).toEqual({ tool: 'jira', available: true, sends: false, state: 'connected' });
  });

  it('is finished only by the person who started it, in the same company, in time', async () => {
    const mine = await approve(admin);
    const finish = (headers: Record<string, string>, body: object) => http().post(url('/tenant/jira/finish')).set(headers).send(body);
    expect((await finish(globexAdmin, mine)).body.code).toBe('JIRA_STATE_INVALID');
    expect((await finish(admin, { ...mine, state: `${mine.state}x` })).body.code).toBe('JIRA_STATE_INVALID');
    expect((await finish(admin, { ...mine, state: 'nonsense' })).body.code).toBe('JIRA_STATE_INVALID');
    const real = Date.now;
    Date.now = () => real() - 31 * 60_000;
    const old = app.get(JiraService).authorize({ tenantId: acme.tenantId, userId: acme.adminUserId } as never).url;
    Date.now = real;
    expect((await finish(admin, { code: 'fake-code', state: new URL(old).searchParams.get('state') })).body.code).toBe('JIRA_STATE_EXPIRED');
    expect((await http().get(url('/tenant/jira')).set(globexAdmin)).body.connection).toBeNull();
  });

  it('explains a refused approval, a used code and an approval without a Jira site', async () => {
    const res = await http().get(url('/jira/callback')).query({ error: 'access_denied', state: 'x' }).expect(302);
    expect(new URL(res.headers.location!).searchParams.get('jira_error')).toBe('JIRA_APPROVAL_REFUSED');
    expect((await connect(globexAdmin, 'used')).body.code).toBe('JIRA_SIGN_IN_FAILED');
    expect((await connect(globexAdmin, 'none')).body.code).toBe('JIRA_NO_SITE');
  });

  it('asks which site when the approval covers several', async () => {
    const res = await connect(globexAdmin, 'both');
    expect(res.body.connection).toMatchObject({ site: null, sites: [DEMO_SITE, OTHER_SITE] });
    expect((await http().post(url('/tenant/jira/test')).set(globexAdmin).expect(200)).body).toMatchObject({ ok: false, code: 'JIRA_CHOOSE_SITE' });
    await http().put(url('/tenant/jira/site')).set(globexAdmin).send({ siteId: 'someone-elses' }).expect(400);
    const chosen = await http().put(url('/tenant/jira/site')).set(globexAdmin).send({ siteId: OTHER_SITE.id }).expect(200);
    expect(chosen.body.connection.site).toEqual(OTHER_SITE);
  });

  it('can be tested and removed, with its keys', async () => {
    expect((await http().post(url('/tenant/jira/test')).set(globexAdmin).expect(200)).body).toMatchObject({ ok: true, projects: 2 });
    jira.failNext = new JiraError('JIRA_UNREACHABLE', 'Jira could not be reached.');
    expect((await http().post(url('/tenant/jira/test')).set(globexAdmin).expect(200)).body).toMatchObject({ ok: false, code: 'JIRA_UNREACHABLE' });
    const res = await http().delete(url('/tenant/jira')).set(globexAdmin).expect(200);
    expect(res.body.connection.status).toBe('disconnected');
    expect(secrets.values.has(`t-${globex.tenantId}-jira`)).toBe(false);
    expect((await http().post(url('/tenant/jira/test')).set(globexAdmin)).body.code).toBe('NOT_CONNECTED');
    expect(secrets.values.has(`t-${acme.tenantId}-jira`)).toBe(true);
  });
});

describe('US-1903 map a project to a Jira project', () => {
  const describeProject = async (id: string) => (await http().get(project(`/projects/${id}`)).query({ tool: 'jira' }).set(admin).expect(200)).body;
  const save = (body: object) => http().put(project('/mapping')).set(admin).send({ tool: 'jira', ...body });

  it('lists the projects, and suggests the Epic for a Feature', async () => {
    expect((await http().get(project('/projects')).query({ tool: 'jira' }).set(admin).expect(200)).body).toEqual([
      { id: '10000', name: 'Mobile Banking (MOB)' },
      { id: '10100', name: 'Payments (PAY)' },
    ]);
    const mob = await describeProject('10000');
    // No level above Epic here: the platform's Epic is a label.
    expect(mob.suggested.epic.type).toBeNull();
    expect(mob.labelStages).toEqual(['epic']);
    expect(mob.suggested.feature.type).toBe('Epic');
    expect(mob.suggested.user_story).toMatchObject({ type: 'Story', fields: { title: 'summary', sprint: 'customfield_10020', effort: 'customfield_10016' } });
    expect(mob).toMatchObject({ suggestedTaskType: 'Sub-task', suggestedBugType: 'Bug', suggestedPriorities: { 1: '1', 4: '4' }, readyMade: true });
    expect(mob.check.errors).toEqual([]);
    expect(mob.check.warnings.map((w: { field: string }) => w.field)).not.toContain('acceptance_criteria');
    await http().get(project('/projects/abc')).query({ tool: 'jira' }).set(admin).expect(400);
    await http().get(project('/projects/99')).query({ tool: 'jira' }).set(admin).expect(404);
  });

  it('uses the level above Epic when there is one, and names the required fields nobody fills in', async () => {
    const pay = await describeProject('10100');
    expect(pay.suggested.epic.type).toBe('Initiative');
    expect(pay.check.errors).toEqual([{ stage: 'feature', field: null, code: 'FIELDS_UNFILLED', names: 'Business unit' }]);
    const res = await save({ externalProjectId: '10100' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MAPPING_INVALID');
    // The label is only for a project without such a level.
    const types = structuredClone(pay.suggested) as ProjectTypes;
    types.epic.type = null;
    expect(checkMapping({ area: null, types, priorities: pay.suggestedPriorities, taskType: null, bugType: null }, pay).errors).toContainEqual({ stage: 'epic', field: null, code: 'TYPE_NOT_FOUND' });
  });

  it('refuses types Jira would not put under each other', async () => {
    const mob = await describeProject('10000');
    const types = structuredClone(mob.suggested) as ProjectTypes;
    types.feature.type = 'Task';
    const res = await save({ externalProjectId: '10000', types, taskType: 'Bug', bugType: 'Sub-task' });
    expect(res.body.errors).toEqual(['user_story', 'task', 'bug'].map((stage) => ({ stage, field: null, code: 'WRONG_LEVEL' })));
  });

  it('saves the mapping; fields that are no choice stay as Jira has them', async () => {
    const mob = await describeProject('10000');
    const types = structuredClone(mob.suggested) as ProjectTypes;
    types.feature.fields.title = 'description';
    types.user_story.fields.effort = null;
    const res = await save({ externalProjectId: '10000', types });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ tool: 'jira', connected: true, site: DEMO_SITE.url, mapping: { externalProjectName: 'Mobile Banking (MOB)' } });
    expect(res.body.mapping.types.feature.fields.title).toBe('summary');
    expect(res.body.mapping.types.user_story.fields.effort).toBeNull();
    expect((await http().get(project()).set(admin)).body.tool).toBe('jira');
    // Sending comes with F19.2: nothing is queued that would only fail.
    expect((await http().get(project('/backfill')).set(admin)).body.code).toBe('TOOL_NOT_SENDING');
  });

  it('does not move to another site while projects are mapped to this one', async () => {
    expect((await connect(admin, 'other')).body).toMatchObject({ code: 'JIRA_SITE_IN_USE', site: 'acme-bank' });
    // The keys of the site in use still work, and approving both keeps it.
    expect((await http().post(url('/tenant/jira/test')).set(admin)).body.ok).toBe(true);
    expect((await connect(admin, 'both')).body.connection.site).toEqual(DEMO_SITE);
    expect((await http().put(url('/tenant/jira/site')).set(admin).send({ siteId: OTHER_SITE.id })).body.code).toBe('JIRA_SITE_IN_USE');
  });
});

describe('US-1902 stay connected', () => {
  const queue = (key: string) =>
    inAcme((tx) => enqueueSyncJob(tx, acme.tenantId, { projectId: acme.projectIds[0]!, kind: 'push_item', dedupeKey: key, createdById: acme.adminUserId }));
  const jobs = () => inAcme((tx) => tx.syncJob.findMany({ orderBy: { createdAt: 'asc' }, select: { dedupeKey: true, status: true, errorCode: true, attempts: true } }));
  const notes = () => inAcme((tx) => tx.notification.findMany({ where: { kind: 'tool_approval_needed' } }));

  it('renews the keys without anyone', async () => {
    const before = secrets.values.get(`t-${acme.tenantId}-jira`);
    jira.expireAccess();
    await app.get(JiraService).checkKeys();
    expect(secrets.values.get(`t-${acme.tenantId}-jira`)).not.toBe(before);
    expect(await notes()).toEqual([]);
  });

  it('a busy Jira is tried again and alarms nobody', async () => {
    jira.failNext = new JiraError('JIRA_BUSY', 'Jira asked to wait.', 429, 30);
    await queue('busy');
    await app.get(SyncJobsService).runDue();
    expect(await jobs()).toMatchObject([{ status: 'queued', errorCode: 'JIRA_BUSY' }]);
    expect(await notes()).toEqual([]);
    await app.get(SyncJobsService).runDue(new Date(Date.now() + 5 * 60_000));
    expect(await jobs()).toMatchObject([{ status: 'succeeded' }]);
  });

  it('tells each company admin once when Jira needs a new approval, and keeps what waits', async () => {
    jira.withdraw();
    sends = 0;
    await queue('first');
    await queue('second');
    await app.get(SyncJobsService).runDue();
    expect((await jobs()).slice(1)).toMatchObject([
      { status: 'failed', errorCode: 'JIRA_APPROVAL_NEEDED', attempts: 1 },
      { status: 'failed', errorCode: 'JIRA_APPROVAL_NEEDED', attempts: 1 },
    ]);
    await app.get(JiraService).checkKeys();
    const told = await notes();
    expect(told.map((n) => n.userId)).toEqual([acme.adminUserId]);
    expect((await toolState()).state).toBe('needs_attention');
    expect((await http().get(url('/tenant/jira')).set(admin)).body.connection).toMatchObject({ status: 'active', approvalNeeded: true, lastTestOk: false });
    const list = await http().get(url('/notifications')).set(admin).expect(200);
    expect(list.body.notifications[0]).toMatchObject({ kind: 'tool_approval_needed', tool: 'jira', item: null });
    await app.get(EmailDispatcherService).run();
    const mail = mailer.sent.find((m) => m.to === acme.adminEmail && m.subject.includes('Jira'))!;
    expect(mail.subject).toContain('The Jira connection needs a new approval');
    expect(mail.text).toMatch(/\/settings$/m);
  });

  it('after the new approval, what waited is sent by itself, once', async () => {
    const jiraNow = await connect(admin);
    expect(jiraNow.body.connection).toMatchObject({ approvalNeeded: false, site: DEMO_SITE });
    expect((await toolState()).state).toBe('connected');
    await app.get(SyncJobsService).runDue();
    expect(sends).toBe(2);
    expect((await jobs()).every((j) => j.status === 'succeeded')).toBe(true);
  });

  it('a disconnected company keeps its mapping and its waiting sends too', async () => {
    await queue('third');
    await http().delete(url('/tenant/jira')).set(admin).expect(200);
    await app.get(SyncJobsService).runDue();
    expect((await jobs()).at(-1)).toMatchObject({ status: 'failed', errorCode: 'NOT_CONNECTED' });
    await connect(admin);
    await app.get(SyncJobsService).runDue();
    expect((await jobs()).at(-1)).toMatchObject({ status: 'succeeded' });
    expect((await http().get(project('/mapping')).set(admin)).body.mapping.externalProjectId).toBe('10000');
  });
});
