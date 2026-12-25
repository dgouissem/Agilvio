/**
 * Epic 7, F7.3 Links to code: an item's code (US-0012) in a branch name or
 * pull request title links them to the item, a person can link one by its
 * address (US-707), and the pull request's state (open, merged, closed)
 * shows on the item and in traceability (US-708). Against the stand-in
 * GitHub.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import { CodeLinksService, itemCodes } from '../src/integrations/github/code-links.service.js';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const github = new FakeGitHubClient();
const INSTALLATION = randomInt(100_000, 900_000);
const DOCS = 'acme-bank/delivery-docs';
const CODE = 'acme-bank/mobile-app';
const OTHER = 'acme-bank/website';
let app: INestApplication;
let acme: Company;
let globex: Company;
let adminToken: string;
let globexAdmin: string;
type Person = { userId: string; token: string };
let paula: Person;
let bea: Person;
let dev: Person;
let mob: string;
let crm: string;
let br: { id: string; code: string };
let br2: { id: string; code: string };

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const itemUrl = (projectId: string, id: string) => `/api/v1/projects/${projectId}/items/${id}`;
const links = async (id: string, token = paula.token, projectId = mob) => (await http().get(`${itemUrl(projectId, id)}/code-links`).set(as(token)).expect(200)).body;
const scan = async (token = paula.token) => (await http().post(`/api/v1/projects/${mob}/github/scan`).set(as(token)).expect(200)).body;
const lower = (code: string) => code.toLowerCase();
const short = (code: string) => code.replace(/-0+/, '-');

async function createItem(projectId: string, title: string) {
  const res = await http().post(`/api/v1/projects/${projectId}/items`).set(as(paula.token)).send({ stage: 'business_request', title });
  expect(res.status).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}

beforeAll(async () => {
  github.installations.set(INSTALLATION, {
    id: INSTALLATION,
    account: { login: 'acme-bank', type: 'Organization' },
    repositorySelection: 'selected',
    repos: [
      { id: INSTALLATION + 1, fullName: DOCS, defaultBranch: 'main', private: true },
      { id: INSTALLATION + 2, fullName: CODE, defaultBranch: 'main', private: true },
      { id: INSTALLATION + 3, fullName: OTHER, defaultBranch: 'main', private: false },
    ],
  });
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { github });
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  [mob, crm] = acme.projectIds;
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula Owner');
  await addToProjects(owner, acme.tenantId, paula.userId, [mob, crm], ['product_owner', 'requester']);
  bea = await createPerson(owner, issuer, acme.tenantId, 'Bea Analyst');
  await addToProjects(owner, acme.tenantId, bea.userId, [mob], ['business_analyst']);
  dev = await createPerson(owner, issuer, acme.tenantId, 'Dan Developer');
  await addToProjects(owner, acme.tenantId, dev.userId, [mob], ['developer']);

  const res = await http().post('/api/v1/tenant/github/authorize').set(as(adminToken)).send({ installationId: INSTALLATION }).expect(200);
  const state = new URL(res.body.url).searchParams.get('state')!;
  await http().get('/api/v1/github/callback').query({ state, code: `code-${INSTALLATION}` });
  await http().put('/api/v1/tenant/github/repositories').set(as(adminToken)).send({ repositoryIds: [INSTALLATION + 1, INSTALLATION + 2] }).expect(200);
  await http().put(`/api/v1/projects/${mob}/github`).set(as(adminToken)).send({ repositoryId: INSTALLATION + 1 }).expect(200);
  br = await createItem(mob, 'Open accounts online');
  br2 = await createItem(mob, 'Card controls');
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('finding item codes', () => {
  it('reads codes in branch names and titles, in any case, with or without leading zeros', () => {
    expect(itemCodes('feature/us-0012-login')).toEqual(['US-0012']);
    expect(itemCodes('FE-7: card limits (fixes BR_0003, fe-0007)')).toEqual(['FE-0007', 'BR-0003']);
    expect(itemCodes('bugfix/ep-12345-x')).toEqual(['EP-12345']);
    expect(itemCodes('focus-12 house-1 US12 BR-0 abr-0001 US-0001a2')).toEqual(['US-0001']);
    expect(itemCodes('release/2026-12')).toEqual([]);
  });
});

describe('US-707 the project\u2019s code repositories', () => {
  it('a project admin chooses them among the company\u2019s repositories', async () => {
    const url = `/api/v1/projects/${mob}/github/code-repositories`;
    expect((await http().put(url).set(as(paula.token)).send({ repositoryIds: [INSTALLATION + 2] })).status).toBe(403);
    expect((await http().put(url).set(as(adminToken)).send({ repositoryIds: [INSTALLATION + 3] })).body.code).toBe('GITHUB_REPOSITORY_NOT_ALLOWED');
    const res = await http().put(url).set(as(adminToken)).send({ repositoryIds: [INSTALLATION + 2] }).expect(200);
    expect(res.body.codeRepositories).toEqual([{ id: INSTALLATION + 2, fullName: CODE }]);
    expect((await http().get(`/api/v1/projects/${mob}/github`).set(as(adminToken)).expect(200)).body.mapping.codeRepositories).toEqual([{ id: INSTALLATION + 2, fullName: CODE }]);
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'project.code_repositories_changed', details: { before: [], after: [CODE] } });
  });
});

describe('US-707 / US-708 links found by the item code', () => {
  let pr: number;
  let other: number;

  it('links pull requests and branches that name the item, but not the platform\u2019s own', async () => {
    pr = github.addPull(CODE, { title: `${short(br.code)}: sign-up form`, branch: 'feature/sign-up' });
    other = github.addPull(CODE, { title: 'Tidy styles', branch: `chore/${lower(br2.code)}-styles` });
    github.addBranch(CODE, `feature/${lower(br.code)}-identity-check`);
    github.addBranch(CODE, 'feature/nothing-here');
    github.addPull(DOCS, { title: `${br.code} v1: Open accounts online`, branch: `delivery-platform/${lower(br.code)}` });
    github.addPull(OTHER, { title: `${br.code} in a repository the company did not choose`, branch: 'x' });

    expect(await links(br.id)).toMatchObject({ mapped: true, code: br.code, repositories: [DOCS, CODE], scannedAt: null, links: [], canLink: true });
    const result = await scan();
    expect(result).toMatchObject({ repositories: [DOCS, CODE], linked: 4, updated: 0 });

    const mine = await links(br.id);
    expect(mine.scannedAt).not.toBeNull();
    expect(mine.links.map((l: { kind: string; state: string; source: string; repository: string; number: number | null; branch: string }) => [l.kind, l.state, l.source, l.repository, l.number, l.branch])).toEqual([
      ['pull', 'open', 'auto', CODE, pr, 'feature/sign-up'],
      ['branch', 'active', 'auto', CODE, null, `feature/${lower(br.code)}-identity-check`],
    ]);
    expect(mine.links.find((l: { kind: string }) => l.kind === 'pull')).toMatchObject({ title: `${short(br.code)}: sign-up form`, url: `https://github.com/${CODE}/pull/${pr}` });
    expect(mine.links.find((l: { kind: string }) => l.kind === 'branch').url).toBe(`https://github.com/${CODE}/tree/feature/${lower(br.code)}-identity-check`);
    expect((await links(br2.id)).links.map((l: { kind: string; number: number | null }) => [l.kind, l.number])).toEqual([
      ['pull', other],
      ['branch', null],
    ]);
    const audit = (await auditEvents(owner, acme.tenantId)).filter((e) => e.action === 'item.code_linked');
    expect(audit).toHaveLength(4);
    expect(audit[0]).toMatchObject({ actorUserId: null, details: { source: 'auto' } });
  });

  it('searching again adds nothing twice', async () => {
    expect(await scan(dev.token)).toMatchObject({ linked: 0, updated: 0 });
    expect((await links(br.id)).links).toHaveLength(2);
  });

  it('shows the pull request merged or closed, and a deleted branch', async () => {
    const before = (await links(br.id)).links.find((l: { kind: string }) => l.kind === 'pull');
    github.merge(CODE, pr);
    github.closePull(CODE, other);
    github.deleteBranch(CODE, `feature/${lower(br.code)}-identity-check`);
    expect(await scan()).toMatchObject({ linked: 0, updated: 3 });
    const after = (await links(br.id)).links;
    const pull = after.find((l: { kind: string }) => l.kind === 'pull');
    expect(pull.state).toBe('merged');
    expect(new Date(pull.stateChangedAt).getTime()).toBeGreaterThan(new Date(before.stateChangedAt).getTime());
    expect(after.find((l: { kind: string }) => l.kind === 'branch').state).toBe('deleted');
    expect((await links(br2.id)).links.find((l: { kind: string }) => l.kind === 'pull').state).toBe('closed');
  });

  it('traceability goes on to code', async () => {
    const trace = (await http().get(`${itemUrl(mob, br.id)}/trace`).set(as(bea.token)).expect(200)).body;
    expect(trace.code[br.id]).toEqual([
      expect.objectContaining({ kind: 'pull', repository: CODE, number: pr, state: 'merged' }),
      expect.objectContaining({ kind: 'branch', state: 'deleted' }),
    ]);
  });

  it('the dashboard shows the repository and the code (US-801)', async () => {
    const dash = (await http().get(`/api/v1/projects/${mob}/dashboard`).set(as(bea.token)).expect(200)).body;
    expect(dash.connections.gitHub).toMatchObject({
      connected: true,
      repository: DOCS,
      url: `https://github.com/${DOCS}/tree/main/docs/projects/mob`,
      published: 0,
      pulls: { open: 0, merged: 1, closed: 1 },
      // chore/br-0002-styles; feature/br-0001-identity-check was deleted.
      branches: 1,
    });
    expect(dash.connections.projectTool).toBeNull();
    expect(dash.connections.sync.failed).toBe(0);
  });

  it('runs every few minutes as a sync job for each project with a GitHub home', async () => {
    // The search queued when the code repositories were chosen runs first.
    await app.get(SyncJobsService).runDue();
    const n = github.addPull(CODE, { title: 'Late work', branch: `feature/${lower(br2.code)}-late` });
    expect(await app.get(CodeLinksService).schedule()).toBeGreaterThanOrEqual(1);
    const queued = await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return tx.syncJob.findMany({ where: { projectId: mob, kind: 'scan_code', status: 'queued' } });
    });
    expect(queued).toHaveLength(1);
    await app.get(SyncJobsService).runDue();
    expect((await links(br2.id)).links.some((l: { number: number | null }) => l.number === n)).toBe(true);
  });
});

describe('US-707 linking and removing by hand', () => {
  it('a developer links a pull request by its address', async () => {
    const n = github.addPull(CODE, { title: 'Refactor sign-up', branch: 'refactor/sign-up' });
    const url = `${itemUrl(mob, br.id)}/code-links`;
    const res = await http().post(url).set(as(dev.token)).send({ url: `https://github.com/${CODE}/pull/${n}` }).expect(201);
    expect(res.body).toMatchObject({ kind: 'pull', number: n, state: 'open', source: 'manual', title: 'Refactor sign-up' });
    expect((await http().post(url).set(as(dev.token)).send({ url: `https://github.com/${CODE}/pull/${n}` })).body.code).toBe('CODE_LINK_EXISTS');
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'item.code_linked', actorUserId: dev.userId, details: { source: 'manual', number: n } });
    // A later search keeps it, although its title does not name the item.
    await scan();
    expect((await links(br.id)).links.some((l: { number: number | null; source: string }) => l.number === n && l.source === 'manual')).toBe(true);
  });

  it('and a branch; the address must be a pull request or branch in a chosen repository', async () => {
    github.addBranch(CODE, 'spike/identity');
    const url = `${itemUrl(mob, br.id)}/code-links`;
    expect((await http().post(url).set(as(paula.token)).send({ url: `https://github.com/${CODE}/tree/spike/identity` }).expect(201)).body).toMatchObject({
      kind: 'branch',
      branch: 'spike/identity',
      state: 'active',
    });
    const fail = async (address: string) => (await http().post(url).set(as(paula.token)).send({ url: address })).body.code;
    expect(await fail('not a url')).toBe('CODE_LINK_URL_INVALID');
    expect(await fail(`http://github.com/${CODE}/pull/1`)).toBe('CODE_LINK_URL_INVALID');
    expect(await fail(`https://evil.example/${CODE}/pull/1`)).toBe('CODE_LINK_URL_INVALID');
    expect(await fail(`https://github.com/${CODE}/issues/1`)).toBe('CODE_LINK_URL_INVALID');
    expect(await fail(`https://github.com/${OTHER}/pull/1`)).toBe('GITHUB_REPOSITORY_NOT_ALLOWED');
    expect(await fail(`https://github.com/${CODE}/pull/999`)).toBe('CODE_LINK_NOT_FOUND');
    expect(await fail(`https://github.com/${CODE}/tree/no-such-branch`)).toBe('CODE_LINK_NOT_FOUND');
  });

  it('only developers, DevOps engineers, the item\u2019s writers and project admins may link', async () => {
    expect((await links(br.id, bea.token)).canLink).toBe(false);
    const res = await http().post(`${itemUrl(mob, br.id)}/code-links`).set(as(bea.token)).send({ url: `https://github.com/${CODE}/pull/1` });
    expect(res.status).toBe(403);
  });

  it('a removed link is not found again', async () => {
    const auto = (await links(br.id)).links.find((l: { kind: string; source: string }) => l.kind === 'pull' && l.source === 'auto');
    expect((await http().delete(`${itemUrl(mob, br.id)}/code-links/${auto.id}`).set(as(bea.token))).status).toBe(403);
    await http().delete(`${itemUrl(mob, br.id)}/code-links/${auto.id}`).set(as(dev.token)).expect(204);
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'item.code_unlinked', details: { linkId: auto.id, source: 'auto' } });
    await scan();
    expect((await links(br.id)).links.some((l: { id: string }) => l.id === auto.id)).toBe(false);
    // Linking it by hand brings it back.
    await http().post(`${itemUrl(mob, br.id)}/code-links`).set(as(dev.token)).send({ url: auto.url }).expect(201);
    expect((await links(br.id)).links.find((l: { id: string }) => l.id === auto.id)).toMatchObject({ source: 'manual', state: 'merged' });
  });
});

describe('projects without GitHub, and other companies', () => {
  it('an unmapped project shows nothing to link and cannot be searched', async () => {
    const item = await createItem(crm, 'Leads');
    expect(await links(item.id, paula.token, crm)).toMatchObject({ mapped: false, links: [], canLink: false });
    expect((await http().post(`/api/v1/projects/${crm}/github/scan`).set(as(paula.token))).body.code).toBe('GITHUB_NOT_MAPPED');
  });

  it('another company sees none of it', async () => {
    expect((await http().get(`${itemUrl(mob, br.id)}/code-links`).set(as(globexAdmin, acme.tenantId))).status).toBe(403);
    const rows = await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${globex.tenantId}, true)`;
      return tx.codeLink.count();
    });
    expect(rows).toBe(0);
  });
});

describe('US-1405 CI results of linked pull requests', () => {
  const branch = () => `feature/${lower(br2.code)}-ci`;
  let n: number;
  const ci = async () => (await links(br2.id)).links.find((l: { number: number | null }) => l.number === n)?.ci;
  const reads = () => github.calls.filter((c) => c.method === 'checks').length;

  it('reads the head commit’s checks, again while they run or after a new commit, and not otherwise', async () => {
    n = github.addPull(CODE, { title: `${br2.code}: limits API`, branch: branch() });
    github.push(CODE, branch());
    github.setCi(CODE, branch(), 'running');
    await scan();
    expect(await ci()).toBe('running');

    github.setCi(CODE, branch(), 'failed');
    await scan();
    expect(await ci()).toBe('failed');
    const before = reads();
    await scan();
    expect(reads()).toBe(before);

    github.push(CODE, branch());
    github.setCi(CODE, branch(), 'passed');
    await scan();
    expect(await ci()).toBe('passed');
    expect(reads()).toBe(before + 1);
    const trace = (await http().get(`${itemUrl(mob, br2.id)}/trace`).set(as(bea.token)).expect(200)).body;
    expect(trace.code[br2.id]).toContainEqual(expect.objectContaining({ number: n, ci: 'passed' }));
  });

  it('goes on without the App’s "Checks: read" permission, leaving the result as it was', async () => {
    github.checksDenied = true;
    github.push(CODE, branch());
    try {
      expect(await scan()).toMatchObject({ ci: 0 });
      expect(await ci()).toBe('passed');
    } finally {
      github.checksDenied = false;
    }
  });
});
