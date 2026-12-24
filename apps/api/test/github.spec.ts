/**
 * Epic 7, F7.1 GitHub connection: a company installs the platform's GitHub
 * App and chooses the repositories the platform may use (US-701); a project
 * gets one repository and folder (US-702). One company never reaches
 * another's installation.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';

const owner = ownerPrisma();
const github = new FakeGitHubClient();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let acmeAdmin: string;
let globexAdmin: string;
let pam: { userId: string; token: string }; // project admin of MOB and WEB
let bea: { userId: string; token: string }; // member of MOB, not an admin
let mob: string;
let web: string;
const ACME = randomInt(100_000, 900_000);
const repo = (id: number, fullName: string, defaultBranch = 'main') => ({ id, fullName, defaultBranch, private: true });

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });

async function stateFor(token: string, installationId: number, tenantId = acme.tenantId) {
  const res = await http().post('/api/v1/tenant/github/authorize').set(as(token, tenantId)).send({ installationId }).expect(200);
  return new URL(res.body.url).searchParams.get('state')!;
}

/** GitHub's way back: no platform sign-in, only the code and the state. Answers where the browser goes next. */
async function back(state: string, code: string) {
  const res = await http().get('/api/v1/github/callback').query({ state, code });
  expect(res.status).toBe(302);
  return res.headers.location as string;
}

async function connect(token: string, installationId: number, tenantId = acme.tenantId) {
  return back(await stateFor(token, installationId, tenantId), `code-${installationId}`);
}

const SETTINGS = 'http://localhost:4200/settings';
const failed = (code: string) => `${SETTINGS}?github_error=${code}`;

beforeAll(async () => {
  github.installations.set(ACME, {
    id: ACME,
    account: { login: 'acme-bank', type: 'Organization' },
    repositorySelection: 'selected',
    repos: [repo(ACME + 1, 'acme-bank/delivery-docs'), repo(ACME + 2, 'acme-bank/mobile-app'), repo(ACME + 3, 'acme-bank/website', 'develop')],
  });
  github.installations.set(ACME + 50, { id: ACME + 50, account: { login: 'globex', type: 'Organization' }, repositorySelection: 'all', repos: [repo(ACME + 51, 'globex/specs')] });
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { github });
  acme = await createCompany(owner, 'Acme', ['MOB', 'WEB']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  [mob, web] = acme.projectIds;
  acmeAdmin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  pam = await createPerson(owner, issuer, acme.tenantId, 'Pam Admin');
  await addToProjects(owner, acme.tenantId, pam.userId, [mob, web], ['scrum_master'], true);
  bea = await createPerson(owner, issuer, acme.tenantId, 'Bea Analyst');
  await addToProjects(owner, acme.tenantId, bea.userId, [mob], ['business_analyst']);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-701 installing the GitHub App', () => {
  it('is for tenant admins, and starts with a state that only works for this person in this company', async () => {
    expect((await http().post('/api/v1/tenant/github/install').set(as(pam.token))).status).toBe(403);
    expect((await http().post('/api/v1/tenant/github/authorize').set(as(pam.token)).send({ installationId: ACME })).status).toBe(403);
    expect((await http().get('/api/v1/tenant/github').set(as(acmeAdmin)).expect(200)).body).toEqual({ configured: true, connection: null });
    expect((await http().post('/api/v1/tenant/github/install').set(as(acmeAdmin)).expect(200)).body.url).toContain('/settings/github/installed?installation_id=');
    const url = new URL((await http().post('/api/v1/tenant/github/authorize').set(as(acmeAdmin)).send({ installationId: ACME }).expect(200)).body.url);
    // GitHub comes back to the API, never to a page of the platform with its own sign-in.
    expect(`${url.origin}${url.pathname}`).toBe('http://localhost:3000/api/v1/github/callback');
    expect((await http().post('/api/v1/tenant/github/authorize').set(as(acmeAdmin)).send({ installationId: 'x' })).status).toBe(400);

    expect(await back('forged.state-value', `code-${ACME}`)).toBe(failed('GITHUB_STATE_INVALID'));
    // A changed state (another installation or company) breaks its signature.
    const state = await stateFor(acmeAdmin, ACME);
    const [body, mac] = state.split('.');
    const claims = JSON.parse(Buffer.from(body!, 'base64url').toString());
    for (const change of [{ i: ACME + 50 }, { t: globex.tenantId }]) {
      expect(await back(`${Buffer.from(JSON.stringify({ ...claims, ...change })).toString('base64url')}.${mac}`, `code-${ACME + 50}`)).toBe(failed('GITHUB_STATE_INVALID'));
    }
    expect(await back(state, '')).toBe(failed('GITHUB_SIGN_IN_FAILED'));
    const refused = await http().get('/api/v1/github/callback').query({ state, error: 'access_denied' });
    expect(refused.headers.location).toBe(failed('GITHUB_SIGN_IN_FAILED'));
    expect((await http().get('/api/v1/tenant/github').set(as(acmeAdmin)).expect(200)).body.connection).toBeNull();
  });

  it('only accepts an installation the person who installed it can reach on GitHub', async () => {
    expect(await back(await stateFor(acmeAdmin, ACME), `code-${ACME + 50}`)).toBe(failed('GITHUB_INSTALLATION_NOT_YOURS'));
    expect(await back(await stateFor(acmeAdmin, ACME), 'nonsense')).toBe(failed('GITHUB_SIGN_IN_FAILED'));
  });

  it('refuses a state whose person is no longer a tenant admin', async () => {
    const state = await stateFor(acmeAdmin, ACME);
    const setAdmin = (tenantAdmin: boolean) =>
      owner.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
        await tx.tenantMembership.updateMany({ where: { user: { email: acme.adminEmail } }, data: { tenantAdmin } });
      });
    await setAdmin(false);
    try {
      expect(await back(state, `code-${ACME}`)).toBe(failed('FORBIDDEN'));
    } finally {
      await setAdmin(true);
    }
  });

  it('connects with no repository chosen yet and keeps no secret for the company', async () => {
    expect(await connect(acmeAdmin, ACME)).toBe(`${SETTINGS}?github=installed`);
    const res = await http().get('/api/v1/tenant/github').set(as(acmeAdmin)).expect(200);
    expect(res.body.connection).toMatchObject({ status: 'active', installationId: ACME, account: 'acme-bank', repositorySelection: 'selected', repositories: [] });
    expect(res.body.connection.manageUrl).toBe(`https://github.com/organizations/acme-bank/settings/installations/${ACME}`);
    const row = await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return tx.integrationConnection.findFirstOrThrow({ where: { kind: 'github' } });
    });
    expect(row.secretRef).toBeNull();
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'integration.connected', recordType: 'IntegrationConnection', details: { kind: 'github', installationId: ACME, account: 'acme-bank' } });
  });

  it('never lets a second company use the same installation', async () => {
    // Globex's admin also reaches it on GitHub here (the code proves it).
    expect(await connect(globexAdmin, ACME, globex.tenantId)).toBe(failed('GITHUB_INSTALLATION_IN_USE'));
    expect((await http().get('/api/v1/tenant/github').set(as(globexAdmin, globex.tenantId)).expect(200)).body.connection).toBeNull();
    // Globex's own installation is fine, and it sees only its own repositories.
    expect(await connect(globexAdmin, ACME + 50, globex.tenantId)).toBe(`${SETTINGS}?github=installed`);
    const list = await http().get('/api/v1/tenant/github/repositories').set(as(globexAdmin, globex.tenantId)).expect(200);
    expect(list.body.repositories.map((r: { fullName: string }) => r.fullName)).toEqual(['globex/specs']);
  });

  it('lets the admin choose the repositories the platform may use, from those the App reaches', async () => {
    const list = await http().get('/api/v1/tenant/github/repositories').set(as(acmeAdmin)).expect(200);
    expect(list.body.repositories).toHaveLength(3);
    expect(list.body.repositories.every((r: { chosen: boolean }) => !r.chosen)).toBe(true);

    const bad = await http().put('/api/v1/tenant/github/repositories').set(as(acmeAdmin)).send({ repositoryIds: [ACME + 1, ACME + 51] });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'GITHUB_REPOSITORY_NOT_VISIBLE', repositoryIds: [ACME + 51] });
    expect((await http().put('/api/v1/tenant/github/repositories').set(as(pam.token)).send({ repositoryIds: [ACME + 1] })).status).toBe(403);

    const res = await http().put('/api/v1/tenant/github/repositories').set(as(acmeAdmin)).send({ repositoryIds: [ACME + 1, ACME + 2] }).expect(200);
    expect(res.body.repositories.map((r: { fullName: string }) => r.fullName)).toEqual(['acme-bank/delivery-docs', 'acme-bank/mobile-app']);
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'integration.repositories_chosen', details: { added: ['acme-bank/delivery-docs', 'acme-bank/mobile-app'], removed: [], count: 2 } });
  });

  it('tests the connection and names chosen repositories the App can no longer reach', async () => {
    let res = await http().post('/api/v1/tenant/github/test').set(as(acmeAdmin)).expect(200);
    expect(res.body).toMatchObject({ ok: true, visible: 3, chosen: 2, missing: [] });
    const installation = github.installations.get(ACME)!;
    const saved = installation.repos;
    installation.repos = saved.filter((r) => r.id !== ACME + 2);
    try {
      res = await http().post('/api/v1/tenant/github/test').set(as(acmeAdmin)).expect(200);
      expect(res.body).toMatchObject({ ok: false, code: 'GITHUB_REPOSITORY_MISSING', missing: ['acme-bank/mobile-app'] });
      const list = await http().get('/api/v1/tenant/github/repositories').set(as(acmeAdmin)).expect(200);
      expect(list.body.missing.map((r: { fullName: string }) => r.fullName)).toEqual(['acme-bank/mobile-app']);
    } finally {
      installation.repos = saved;
    }
    const connection = (await http().get('/api/v1/tenant/github').set(as(acmeAdmin)).expect(200)).body.connection;
    expect(connection).toMatchObject({ lastTestOk: false });
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'integration.tested', details: { kind: 'github', ok: false } });
  });
});

describe('US-702 a project home on GitHub', () => {
  const url = (projectId: string) => `/api/v1/projects/${projectId}/github`;

  it('is for project admins and suggests docs/projects/<project key> with a folder per stage', async () => {
    expect((await http().get(url(mob)).set(as(bea.token))).status).toBe(403);
    const res = await http().get(url(mob)).set(as(pam.token)).expect(200);
    expect(res.body).toMatchObject({ connected: true, account: 'acme-bank', suggestedFolder: 'docs/projects/mob', mapping: null });
    expect(res.body.repositories).toHaveLength(2);
    expect(res.body.stageFolders).toEqual({
      business_request: '01-business-request',
      epic: '02-epics',
      feature: '03-features',
      functional_spec: '04-functional-specs',
      user_story: '05-user-stories',
      ux_ui_design: '06-ux-ui-design',
      technical_spec: '07-technical-specs',
      development_preparation: '08-development-plans',
      test_strategy: '09-test-strategy',
      implementation: '10-implementation',
      qa_validation: '11-qa-validation',
      acceptance_release: '12-releases',
    });
  });

  it('only maps to a repository the company chose', async () => {
    const res = await http().put(url(mob)).set(as(pam.token)).send({ repositoryId: ACME + 3 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('GITHUB_REPOSITORY_NOT_ALLOWED');
  });

  it('saves the default folder and branch, with each stage path', async () => {
    const res = await http().put(url(mob)).set(as(pam.token)).send({ repositoryId: ACME + 1 }).expect(200);
    expect(res.body.mapping).toMatchObject({
      repositoryFullName: 'acme-bank/delivery-docs',
      branch: 'main',
      folder: 'docs/projects/mob',
      url: 'https://github.com/acme-bank/delivery-docs/tree/main/docs/projects/mob',
    });
    expect(res.body.mapping.stagePaths.business_request).toBe('docs/projects/mob/01-business-request/');
    expect(res.body.mapping.stagePaths.user_story).toBe('docs/projects/mob/05-user-stories/');
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'project.github_mapped', recordType: 'Project', recordId: mob, details: { repository: 'acme-bank/delivery-docs', folder: 'docs/projects/mob', before: null } });
  });

  it('refuses folders outside the repository and tidies slashes', async () => {
    for (const folder of ['../secrets', 'docs/../../x', 'docs//x', 'docs/a b', 'docs/./x']) {
      expect((await http().put(url(web)).set(as(pam.token)).send({ repositoryId: ACME + 1, folder })).status, folder).toBe(400);
    }
    expect((await http().put(url(web)).set(as(pam.token)).send({ repositoryId: ACME + 1, branch: '../main' })).status).toBe(400);
    const res = await http().put(url(web)).set(as(pam.token)).send({ repositoryId: ACME + 1, folder: '/docs/web/', branch: 'release/1.0' }).expect(200);
    expect(res.body.mapping).toMatchObject({ folder: 'docs/web', branch: 'release/1.0', url: 'https://github.com/acme-bank/delivery-docs/tree/release/1.0/docs/web' });
  });

  it('never lets two projects share or nest folders in one repository', async () => {
    for (const folder of ['docs/projects/mob', 'docs/projects/mob/web', 'docs/projects']) {
      const res = await http().put(url(web)).set(as(pam.token)).send({ repositoryId: ACME + 1, folder });
      expect(res.status, folder).toBe(409);
      expect(res.body).toMatchObject({ code: 'GITHUB_FOLDER_IN_USE', project: 'MOB' });
    }
    // The same folder in another repository is fine.
    expect((await http().put(url(web)).set(as(pam.token)).send({ repositoryId: ACME + 2, folder: 'docs/projects/mob' })).status).toBe(200);
  });

  it('keeps a repository chosen while a project still uses it', async () => {
    const res = await http().put('/api/v1/tenant/github/repositories').set(as(acmeAdmin)).send({ repositoryIds: [ACME + 1] });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'GITHUB_REPOSITORY_IN_USE', projects: [{ key: 'WEB', repository: 'acme-bank/mobile-app' }] });
  });

  it('removes a mapping with an audit entry', async () => {
    await http().delete(url(web)).set(as(pam.token)).expect(204);
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'project.github_unmapped', recordId: web, details: { repository: 'acme-bank/mobile-app' } });
    expect((await http().delete(url(web)).set(as(pam.token))).status).toBe(404);
    expect((await http().get(url(web)).set(as(pam.token)).expect(200)).body.mapping).toBeNull();
  });

  it('is never visible to another company', async () => {
    expect((await http().get(url(mob)).set(as(globexAdmin, globex.tenantId))).status).toBe(404);
    const rows = await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${globex.tenantId}, true)`;
      return tx.gitHubProjectMapping.findMany();
    });
    expect(rows).toEqual([]);
  });
});

describe('US-701 disconnecting', () => {
  it('switches the connection off, keeps project homes, and a reconnect keeps the chosen repositories', async () => {
    const res = await http().delete('/api/v1/tenant/github').set(as(acmeAdmin)).expect(200);
    expect(res.body.status).toBe('disconnected');
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'integration.disconnected', details: { kind: 'github', installationId: ACME } });
    const mapping = await http().get(`/api/v1/projects/${mob}/github`).set(as(pam.token)).expect(200);
    expect(mapping.body).toMatchObject({ connected: false, mapping: { folder: 'docs/projects/mob' } });
    expect((await http().put(`/api/v1/projects/${mob}/github`).set(as(pam.token)).send({ repositoryId: ACME + 1 })).body.code).toBe('GITHUB_NOT_CONNECTED');
    expect((await http().post('/api/v1/tenant/github/test').set(as(acmeAdmin))).status).toBe(409);
    expect((await http().delete('/api/v1/tenant/github').set(as(acmeAdmin))).status).toBe(404);

    expect(await connect(acmeAdmin, ACME)).toBe(`${SETTINGS}?github=installed`);
    expect((await http().get('/api/v1/tenant/github').set(as(acmeAdmin)).expect(200)).body.connection.repositories).toHaveLength(2);
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'integration.updated' });
  });
});
