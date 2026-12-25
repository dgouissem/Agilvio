/** F20.1: approving the permissions for GitHub Issues (US-2001) and mapping a project to a repository and a board (US-2002). */
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { labelOf } from '../src/integrations/github/connector.js';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const github = new FakeGitHubClient();
const ID = randomInt(100_000, 900_000);
const [DOCS, APP, SITE] = [ID + 1, ID + 2, ID + 3];
const PUBLISHING = { metadata: 'read', contents: 'write', pull_requests: 'write', checks: 'read' };
const repo = (id: number, fullName: string) => ({ id, fullName, defaultBranch: 'main', private: true });
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let admin: Record<string, string>;
let pam: Record<string, string>; // project admin
let bea: Record<string, string>; // member

const http = () => request(app.getHttpServer());
const url = (path: string) => `/api/v1${path}`;
const issues = url('/tenant/github/issues');
const project = (path = '', n = 0) => url(`/projects/${acme.projectIds[n]}/project-tool${path}`);
const installation = () => github.installations.get(ID)!;
const toolState = async () => (await http().get(url('/tenant/project-tools')).set(admin).expect(200)).body.tools.find((t: { tool: string }) => t.tool === 'github_issues');
const connect = async (installationId: number) => {
  const { body } = await http().post(url('/tenant/github/authorize')).set(admin).send({ installationId }).expect(200);
  const res = await http().get(url('/github/callback')).query({ state: new URL(body.url).searchParams.get('state')!, code: `code-${installationId}` });
  expect(res.headers.location).toContain('github=installed');
};
const allow = (repositoryIds: number[]) => http().put(url('/tenant/github/repositories')).set(admin).send({ repositoryIds });
const save = (body: object) => http().put(project('/mapping')).set(pam).send({ tool: 'github_issues', ...body });

beforeAll(async () => {
  github.installations.set(ID, {
    id: ID,
    account: { login: 'acme-bank', type: 'Organization' },
    repositorySelection: 'selected',
    permissions: { ...PUBLISHING },
    repos: [repo(DOCS, 'acme-bank/delivery-docs'), repo(APP, 'acme-bank/mobile-app'), repo(SITE, 'acme-bank/website')],
    issueTypes: [{ id: 1, name: 'Task' }, { id: 2, name: 'Bug' }, { id: 3, name: 'Feature' }],
    boards: [{ number: 7, title: 'Mobile delivery' }],
  });
  github.installations.set(ID + 50, { id: ID + 50, account: { login: 'acme-labs', type: 'Organization' }, repositorySelection: 'all', repos: [repo(ID + 51, 'acme-labs/lab')] });
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), undefined, { github });
  acme = await createCompany(owner, 'Acme', ['MOB', 'WEB']);
  const headers = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': acme.tenantId });
  admin = headers(await issuer.token({ sub: randomUUID(), email: acme.adminEmail }));
  const [p, b] = [await createPerson(owner, issuer, acme.tenantId, 'Pam Admin'), await createPerson(owner, issuer, acme.tenantId, 'Bea Analyst')];
  await addToProjects(owner, acme.tenantId, p.userId, acme.projectIds, ['scrum_master'], true);
  await addToProjects(owner, acme.tenantId, b.userId, acme.projectIds, ['business_analyst']);
  [pam, bea] = [headers(p.token), headers(b.token)];
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-2001 the extra permissions', () => {
  it('are for tenant admins, on the GitHub connection the company has', async () => {
    for (const who of [pam, bea]) {
      await http().get(issues).set(who).expect(403);
      await http().post(issues).set(who).expect(403);
      await http().delete(issues).set(who).expect(403);
    }
    expect((await http().get(issues).set(admin).expect(200)).body).toEqual({ on: false, approved: null, boards: null, approveUrl: null });
    expect((await http().post(issues).set(admin).expect(409)).body.code).toBe('GITHUB_NOT_CONNECTED');
  });

  it('while they are not approved, publishing documents works as before and nothing is turned on', async () => {
    await connect(ID);
    await allow([DOCS, APP]).expect(200);
    expect((await http().post(issues).set(admin).expect(200)).body).toEqual({
      on: false,
      approved: false,
      boards: null,
      approveUrl: `https://github.com/organizations/acme-bank/settings/installations/${ID}`,
    });
    expect(await toolState()).toMatchObject({ available: true, state: 'not_connected' });
    expect((await http().put(project()).set(pam).send({ tool: 'github_issues' }).expect(409)).body.code).toBe('TOOL_NOT_CONNECTED');
    expect((await http().get(project('/projects')).query({ tool: 'github_issues' }).set(pam).expect(409)).body.code).toBe('NOT_CONNECTED');
    const saved = await http().put(url(`/projects/${acme.projectIds[0]}/github`)).set(pam).send({ repositoryId: DOCS }).expect(200);
    expect(saved.body.mapping.repositoryFullName).toBe('acme-bank/delivery-docs');
    expect((await http().post(url('/tenant/github/test')).set(admin).expect(200)).body.ok).toBe(true);
    // Reading issues is not enough to create them.
    installation().permissions = { ...PUBLISHING, issues: 'read' };
    expect((await http().post(issues).set(admin).expect(200)).body).toMatchObject({ on: false, approved: false });
  });

  it('once approved it is a connected tool; a permission taken back asks for attention', async () => {
    installation().permissions = { ...PUBLISHING, issues: 'write' };
    expect((await http().post(issues).set(admin).expect(200)).body).toMatchObject({ on: true, approved: true, boards: false });
    installation().permissions = { ...PUBLISHING, issues: 'write', organization_projects: 'write' };
    expect((await http().post(issues).set(admin).expect(200)).body).toMatchObject({ on: true, approved: true, boards: true });
    expect(await toolState()).toMatchObject({ state: 'connected', sends: false });
    installation().permissions = { ...PUBLISHING };
    expect((await http().post(issues).set(admin).expect(200)).body).toMatchObject({ on: true, approved: false, boards: false });
    expect(await toolState()).toMatchObject({ state: 'needs_attention' });
    installation().permissions = { ...PUBLISHING, issues: 'write', organization_projects: 'write' };
    await http().post(issues).set(admin).expect(200);
    expect(await toolState()).toMatchObject({ state: 'connected' });
    const events = (await auditEvents(owner, acme.tenantId)).filter((e) => (e.details as { kind?: string } | null)?.kind === 'github_issues');
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(['integration.connected', 'integration.tested']));
  });
});

describe('US-2002 a repository and a board', () => {
  const details = async (id: number) => (await http().get(project(`/projects/${id}`)).query({ tool: 'github_issues' }).set(pam)).body;

  it('offers only the repositories allowed in Company settings', async () => {
    await http().get(project('/projects')).query({ tool: 'github_issues' }).set(bea).expect(403);
    expect((await http().get(project('/projects')).query({ tool: 'github_issues' }).set(pam).expect(200)).body).toEqual([
      { id: String(DOCS), name: 'acme-bank/delivery-docs' },
      { id: String(APP), name: 'acme-bank/mobile-app' },
    ]);
    expect((await details(SITE)).code).toBe('TOOL_PROJECT_NOT_FOUND');
    expect((await save({ externalProjectId: String(SITE) }).expect(404)).body.code).toBe('TOOL_PROJECT_NOT_FOUND');
  });

  it("suggests the organisation's issue types, and labels where it has none", async () => {
    const d = await details(APP);
    const types = (x: { suggested: Record<string, { type: string }> }) => [x.suggested.epic!.type, x.suggested.feature!.type, x.suggested.user_story!.type];
    expect(types(d)).toEqual(['epic (label)', 'Feature', 'user story (label)']);
    expect([d.suggestedTaskType, d.suggestedBugType]).toEqual(['Task', 'Bug']);
    expect(d.check.errors).toEqual([]);
    expect(d.boards).toEqual([{ id: '7', name: 'Mobile delivery' }]);
    expect([labelOf('user story (label)'), labelOf('Feature')]).toEqual(['user story', null]);
    const org = installation();
    const before = org.issueTypes;
    org.issueTypes = undefined;
    const plain = await details(APP);
    expect([...types(plain), plain.suggestedTaskType, plain.suggestedBugType]).toEqual(['epic (label)', 'feature (label)', 'user story (label)', 'task (label)', 'bug (label)']);
    org.issueTypes = before;
  });

  it('refuses a repository without issues, or out of reach', async () => {
    installation().noIssues = ['acme-bank/mobile-app'];
    expect((await details(APP)).code).toBe('GITHUB_ISSUES_OFF');
    installation().noIssues = [];
    const all = installation().repos;
    installation().repos = all.filter((r) => r.id !== APP);
    expect((await details(APP)).code).toBe('GITHUB_REPOSITORY_MISSING');
    installation().repos = all;
  });

  it('saves with a board of the organisation, or without one', async () => {
    const bad = await save({ externalProjectId: String(APP), board: '99' }).expect(400);
    expect(bad.body).toMatchObject({ code: 'MAPPING_INVALID', errors: [{ stage: 'board', field: null, code: 'BOARD_NOT_FOUND' }] });
    const saved = await save({ externalProjectId: String(APP), board: '7' }).expect(200);
    expect(saved.body).toMatchObject({ tool: 'github_issues', site: 'https://github.com/acme-bank', mapping: { externalProjectName: 'acme-bank/mobile-app', board: '7', boardName: 'Mobile delivery' } });
    expect((await http().get(project()).set(pam).expect(200)).body.tool).toBe('github_issues');
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'project.tool_mapped')).toMatchObject({ details: { tool: 'github_issues', board: 'Mobile delivery' } });
    // The boards are not approved: the repository is still enough.
    installation().permissions = { ...PUBLISHING, issues: 'write' };
    expect((await details(APP)).boards).toBeNull();
    const without = await save({ externalProjectId: String(APP), board: null }).expect(200);
    expect(without.body.mapping).toMatchObject({ board: null, boardName: null });
  });

  it('keeps an allowed repository while a project sends its issues there', async () => {
    const res = await allow([DOCS]).expect(409);
    expect(res.body).toMatchObject({ code: 'GITHUB_REPOSITORY_IN_USE', projects: [{ key: 'MOB', repository: 'acme-bank/mobile-app' }] });
  });

  it('turns off alone, or with the GitHub connection, and keeps the mapping', async () => {
    expect((await http().delete(issues).set(admin).expect(200)).body).toMatchObject({ on: false });
    await http().delete(issues).set(admin).expect(404);
    expect((await http().get(url('/tenant/github')).set(admin).expect(200)).body.connection.status).toBe('active');
    expect((await http().post(issues).set(admin).expect(200)).body.on).toBe(true);
    await http().delete(url('/tenant/github')).set(admin).expect(200);
    expect(await toolState()).toMatchObject({ state: 'not_connected' });
    // The approval of one installation says nothing about another.
    await connect(ID);
    await http().post(issues).set(admin).expect(200);
    await connect(ID + 50);
    expect(await toolState()).toMatchObject({ state: 'not_connected' });
    expect((await http().get(project('/mapping')).set(pam).expect(200)).body).toMatchObject({ connected: false, mapping: { externalProjectName: 'acme-bank/mobile-app' } });
  });
});
