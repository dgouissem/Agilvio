/**
 * Release 5, F22.1 readiness (US-2202): the connections to Jira and GitHub
 * Issues stay inside their company, through the API and in the database, are
 * for the right people only, and keep their secrets to themselves. See
 * docs/security-review-release5.md.
 */
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import { FakeJiraClient } from '../src/integrations/jira/fake-jira-client.js';
import { addToProjects, apiRoleClient, auditEvents, createCompany, createIssuer, createPerson, createTestApp, FakeSecretStore, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const github = new FakeGitHubClient();
const INSTALLATION = randomInt(100_000, 900_000_000);
let app: INestApplication;
let acme: Company;
let globex: Company;
let admin: Record<string, string>; // Acme's admin
let member: Record<string, string>; // Acme, no admin of anything
let gina: Record<string, string>; // Globex's admin, also of its project
let itemId: string;
const answers: string[] = [];

const http = () => request(app.getHttpServer());
const acmeProject = (path: string) => `/api/v1/projects/${acme.projectIds[0]}${path}`;
const asOwner = <T>(tenantId: string, fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });

beforeAll(async () => {
  github.installations.set(INSTALLATION, {
    id: INSTALLATION,
    account: { login: 'acme', type: 'Organization' },
    repositorySelection: 'selected',
    permissions: { metadata: 'read', issues: 'write', organization_projects: 'write' },
    repos: [
      { id: 500, fullName: 'acme/app', defaultBranch: 'main', private: true },
      { id: 501, fullName: 'acme/website', defaultBranch: 'main', private: false },
    ],
  });
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, undefined, undefined, undefined, undefined, { github, jira: new FakeJiraClient(), secrets: new FakeSecretStore() });
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  const headers = (token: string, c: Company) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': c.tenantId });
  admin = headers(await issuer.token({ sub: randomUUID(), email: acme.adminEmail }), acme);
  gina = headers(await issuer.token({ sub: randomUUID(), email: globex.adminEmail }), globex);
  const mo = await createPerson(owner, issuer, acme.tenantId, 'Mo Member');
  await addToProjects(owner, acme.tenantId, mo.userId, acme.projectIds, ['requester']);
  member = headers(mo.token, acme);

  const jira = (await http().post('/api/v1/tenant/jira/authorize').set(admin).expect(200)).body.url as string;
  await http().post('/api/v1/tenant/jira/finish').set(admin).send({ code: 'fake-code', state: new URL(jira).searchParams.get('state') }).expect(200);
  const { body } = await http().post('/api/v1/tenant/github/authorize').set(admin).send({ installationId: INSTALLATION }).expect(200);
  await http().get('/api/v1/github/callback').query({ state: new URL(body.url).searchParams.get('state')!, code: `code-${INSTALLATION}` });
  await http().put('/api/v1/tenant/github/repositories').set(admin).send({ repositoryIds: [500, 501] }).expect(200);
  await http().post('/api/v1/tenant/github/issues').set(admin).expect(200);
  await http().put(acmeProject('/project-tool/mapping')).set(admin).send({ tool: 'github_issues', externalProjectId: '500' }).expect(200);
  itemId = (await http().post(acmeProject('/items')).set(member).send({ stage: 'business_request', title: 'Secret plan' }).expect(201)).body.id;
  await asOwner(acme.tenantId, async (tx) => {
    const row = { tenantId: acme.tenantId, projectId: acme.projectIds[0]!, url: 'https://github.com/acme/app/issues/7', externalProject: '500', sentAt: new Date(), system: 'github_issues' };
    await tx.toolTask.create({ data: { ...row, planId: itemId, taskKey: 'TSK-01', title: 'Secret task', ticketId: '7', sentVersion: 1 } });
    await tx.toolDefect.create({ data: { ...row, runId: itemId, defectKey: 'DEF-01', title: 'Secret defect', ticketId: '8', sentHash: 'h' } });
    await tx.externalReference.create({ data: { ...row, sentAt: undefined, itemId, externalId: '6' } });
    await tx.toolUsage.create({ data: { tenantId: acme.tenantId, system: 'jira', hour: new Date('2020-01-01T00:00:00Z'), calls: 1, points: 1, refused: 0 } });
  });
});
afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

const COMPANY: ['get' | 'post' | 'put' | 'delete', string][] = [
  ['get', '/tenant/project-tools'], ['get', '/tenant/jira'], ['post', '/tenant/jira/authorize'], ['post', '/tenant/jira/finish'], ['put', '/tenant/jira/site'], ['post', '/tenant/jira/test'], ['delete', '/tenant/jira'],
  ['get', '/tenant/github/issues'], ['post', '/tenant/github/issues'], ['delete', '/tenant/github/issues'],
];
const PROJECT: ['get' | 'post' | 'put' | 'delete', string][] = [
  ['get', '/project-tool'], ['put', '/project-tool'], ['get', '/project-tool/mapping'], ['put', '/project-tool/mapping'], ['delete', '/project-tool/mapping'], ['post', '/project-tool/mapping/check'],
  ['get', '/project-tool/projects'], ['get', '/project-tool/projects/500'], ['get', '/project-tool/backfill'], ['post', '/project-tool/backfill'],
];

describe('US-2202 who may reach the connections', () => {
  it('connections are for company admins, a project’s tool for project admins', async () => {
    for (const [method, path] of COMPANY) expect((await http()[method](`/api/v1${path}`).set(member).send({})).status, `${method} ${path}`).toBe(403);
    for (const [method, path] of PROJECT) expect((await http()[method](acmeProject(path)).set(member).send({})).status, `${method} ${path}`).toBe(403);
    expect((await http().post(acmeProject(`/items/${itemId}/ticket/link`)).set(member).send({ ticketId: '7' })).status).toBe(403);
  });

  it('another company’s admin reaches nothing of it, and sees none of its connections', async () => {
    for (const [method, path] of PROJECT) expect((await http()[method](acmeProject(path)).set(gina).send({})).status, `${method} ${path}`).toBe(404);
    for (const path of [acmeProject(`/items/${itemId}/ticket`), acmeProject(`/items/${itemId}/code-links`), `/api/v1/projects/${globex.projectIds[0]}/items/${itemId}/ticket`]) await http().get(path).set(gina).expect(404);
    expect((await http().get('/api/v1/tenant/jira').set(gina).expect(200)).body).toMatchObject({ connection: null, usage: { day: { calls: 0 } } });
    expect((await http().get('/api/v1/tenant/github/issues').set(gina).expect(200)).body.on).toBe(false);
    expect((await http().get('/api/v1/tenant/project-tools').set(gina).expect(200)).body.tools.every((t: { state: string }) => t.state === 'not_connected')).toBe(true);
  });

  it('an approval started in one company cannot be finished in another', async () => {
    const { url } = (await http().post('/api/v1/tenant/jira/authorize').set(admin).expect(200)).body;
    const res = await http().post('/api/v1/tenant/jira/finish').set(gina).send({ code: 'fake-code', state: new URL(url).searchParams.get('state') });
    expect(res.body.code).toBe('JIRA_STATE_INVALID');
  });
});

describe('US-2202 in the database', () => {
  const TABLES = ['external_references', 'tool_project_mappings', 'tool_tasks', 'tool_defects', 'tool_usage', 'integration_connections'];

  it('the API’s role sees and changes the rows of one company only, and none without a company', async () => {
    const db = await apiRoleClient();
    const inside = async (tenantId: string, sql: string) => {
      await db.query('BEGIN');
      try {
        await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
        return await db.query(sql);
      } finally {
        await db.query('ROLLBACK');
      }
    };
    try {
      for (const table of TABLES) {
        expect((await inside(acme.tenantId, `SELECT 1 FROM ${table}`)).rowCount, table).toBeGreaterThan(0);
        expect((await inside(globex.tenantId, `SELECT 1 FROM ${table} WHERE tenant_id = '${acme.tenantId}'`)).rowCount, table).toBe(0);
        expect((await inside(globex.tenantId, `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = '${acme.tenantId}'`)).rowCount, table).toBe(0);
        await expect(db.query(`SELECT count(*) FROM ${table}`), table).rejects.toThrow();
      }
      for (const table of ['tool_tasks', 'tool_defects', 'tool_usage']) {
        expect((await db.query(`SELECT has_table_privilege(current_user, $1, 'DELETE') AS allowed`, [table])).rows[0].allowed, table).toBe(false);
      }
    } finally {
      await db.end();
    }
  });
});

describe('US-2202 secrets and public places', () => {
  it('no answer, audit event or row holds a key', async () => {
    for (const path of ['/tenant/jira', '/tenant/project-tools', '/tenant/github/issues']) answers.push(JSON.stringify((await http().get(`/api/v1${path}`).set(admin).expect(200)).body));
    answers.push(JSON.stringify(await auditEvents(owner, acme.tenantId)));
    answers.push(JSON.stringify(await asOwner(acme.tenantId, (tx) => tx.integrationConnection.findMany())));
    for (const text of answers) expect(text).not.toMatch(/refresh|accessToken|access_token|clientSecret/i);
    const rows = await asOwner(acme.tenantId, (tx) => tx.integrationConnection.findMany({ select: { kind: true, secretRef: true } }));
    expect(rows.find((r) => r.kind === 'jira')!.secretRef).toBe(`t-${acme.tenantId}-jira`);
    expect(rows.find((r) => r.kind === 'github_issues')!.secretRef).toBeNull();
  });

  it('says when a repository’s issues can be read by anyone', async () => {
    const details = async (id: number) => (await http().get(acmeProject(`/project-tool/projects/${id}`)).query({ tool: 'github_issues' }).set(admin).expect(200)).body;
    expect((await details(500)).public).toBe(false);
    expect((await details(501)).public).toBe(true);
  });
});
