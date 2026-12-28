/**
 * Epic 7, F7.2 Publishing approved documents to GitHub: each approved
 * version as Markdown through a pull request or a direct commit (US-703),
 * approved versions only, one file per item, nothing written twice
 * (US-704), the AI files (US-705), and status with retry on the item
 * (US-706). Against the stand-in GitHub, which keeps commits in memory.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import { GitHubError } from '../src/integrations/github/github-client.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const github = new FakeGitHubClient();
const INSTALLATION = randomInt(100_000, 900_000);
const REPO = 'acme-bank/delivery-docs';
let app: INestApplication;
let jobs: SyncJobsService;
let acme: Company;
let globex: Company;
let adminToken: string;
let globexAdmin: string;
type Person = { userId: string; token: string };
let paula: Person;
let bea: Person;
let tina: Person;
let mob: string;
let crm: string;
let br: { id: string; code: string };

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    return fn(tx);
  });
const itemUrl = (projectId: string, id: string) => `/api/v1/projects/${projectId}/items/${id}`;
const FOLDER = 'docs/projects/mob';
const brPath = () => `${FOLDER}/01-business-request/${br.code}.md`;

async function createItem(projectId: string, stage: string, title: string, parentId?: string) {
  const res = await http().post(`/api/v1/projects/${projectId}/items`).set(as(paula.token)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}

const inReview = (id: string, data: Record<string, unknown>) =>
  asOwner(async (tx) => {
    const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
    await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
    await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE id = ${v.id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
  });

/** The approval goes through the real decision, as the last approver's would. */
async function approve(projectId: string, id: string, data: Record<string, unknown>) {
  await inReview(id, data);
  const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
  await app.get(TenantDb).withTenant(ctx, async (tx) => {
    const loaded = await app.get(ItemsService).load(tx, projectId, id);
    await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, 'approve');
  });
}

const approvedEarlier = async (id: string, data: Record<string, unknown>) => {
  await inReview(id, data);
  await asOwner(async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status = 'in_review'`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });
};

const jobsOf = (itemId: string) => asOwner((tx) => tx.syncJob.findMany({ where: { itemId, kind: 'publish_github' }, orderBy: { createdAt: 'asc' } }));
const commitsOn = (branch: string) => {
  const r = github.repo(REPO);
  let sha = r.branches.get(branch) ?? null;
  const out: string[] = [];
  while (sha) {
    const c = r.commits.get(sha)!;
    out.push(c.message);
    sha = c.parent;
  }
  return out;
};
/** The file's text in each commit of the branch, newest first. */
const fileHistory = (branch: string, path: string) => {
  const r = github.repo(REPO);
  let sha = r.branches.get(branch) ?? null;
  const out: string[] = [];
  while (sha) {
    const c = r.commits.get(sha)!;
    const text = r.trees.get(c.tree)!.get(path);
    if (text) out.push(text);
    sha = c.parent;
  }
  return out;
};
const status = async (projectId: string, itemId: string, token = paula.token) => (await http().get(`${itemUrl(projectId, itemId)}/github`).set(as(token)).expect(200)).body;

async function connect() {
  const res = await http().post('/api/v1/tenant/github/authorize').set(as(adminToken)).send({ installationId: INSTALLATION }).expect(200);
  const state = new URL(res.body.url).searchParams.get('state')!;
  const back = await http().get('/api/v1/github/callback').query({ state, code: `code-${INSTALLATION}` });
  expect(back.headers.location).toContain('github=installed');
}

beforeAll(async () => {
  github.installations.set(INSTALLATION, {
    id: INSTALLATION,
    account: { login: 'acme-bank', type: 'Organization' },
    repositorySelection: 'selected',
    repos: [{ id: INSTALLATION + 1, fullName: REPO, defaultBranch: 'main', private: true }],
  });
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { github });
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
  tina = await createPerson(owner, issuer, acme.tenantId, 'Tina Lead');
  await addToProjects(owner, acme.tenantId, tina.userId, [mob], ['tech_lead']);

  await connect();
  await http().put('/api/v1/tenant/github/repositories').set(as(adminToken)).send({ repositoryIds: [INSTALLATION + 1] }).expect(200);
  await http().put(`/api/v1/projects/${mob}/github`).set(as(adminToken)).send({ repositoryId: INSTALLATION + 1 }).expect(200);
  br = await createItem(mob, 'business_request', 'Open accounts online');
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('decision Q4: the company chooses how files arrive', () => {
  it('is a pull request by default; tenant admins may switch to a direct commit', async () => {
    expect((await http().get('/api/v1/tenant/github').set(as(adminToken)).expect(200)).body.connection.publishMethod).toBe('pull_request');
    expect((await http().put('/api/v1/tenant/github/publishing').set(as(paula.token)).send({ method: 'direct' })).status).toBe(403);
    expect((await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'push' })).status).toBe(400);
    const res = await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'direct' }).expect(200);
    expect(res.body.connection.publishMethod).toBe('direct');
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'integration.publish_method_changed', details: { before: 'pull_request', after: 'direct' } });
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'pull_request' }).expect(200);
  });
});

describe('US-703 / US-704 publishing on approval', () => {
  it('nothing is published while the item is a draft', async () => {
    expect(await jobsOf(br.id)).toEqual([]);
    expect(await status(mob, br.id)).toMatchObject({ mapped: true, repository: REPO, approvedVersion: null, published: null, job: null });
  });

  it('an approval opens a pull request with the approved version as Markdown, in the release 1 layout', async () => {
    await approve(mob, br.id, { problem: 'Customers must visit a branch to open an account.' });
    const [job] = await jobsOf(br.id);
    expect(job).toMatchObject({ status: 'queued', dedupeKey: `gh:${br.id}:v1` });
    await jobs.runDue();

    const branch = `delivery-platform/${br.code.toLowerCase()}`;
    const file = github.files(REPO, branch).get(brPath())!;
    expect(file.startsWith(`# ${br.code} Open accounts online`)).toBe(true);
    expect(file).toMatch(/\| Version \| 1 \|/);
    expect(file).toMatch(/\| Approval status \| Approved · Decided \d{4}-\d{2}-\d{2} \|/);
    expect(file).toMatch(/\| Written in \| English \(UK\) \|/);
    expect(file).toContain('Customers must visit a branch to open an account.');
    // Not on the main branch until a person merges it.
    expect(github.files(REPO, 'main').has(brPath())).toBe(false);
    const [pull] = github.repo(REPO).pulls;
    expect(pull).toMatchObject({ number: 1, branch, base: 'main', state: 'open', title: `${br.code} v1: Open accounts online` });
    expect(pull!.body).toContain(`/projects/${mob}/items/${br.id}`);

    const s = await status(mob, br.id);
    expect(s).toMatchObject({
      approvedVersion: 1,
      published: { version: 1, path: brPath(), method: 'pull_request', url: `https://github.com/${REPO}/blob/main/${brPath()}`, pull: { number: 1, url: `https://github.com/${REPO}/pull/1`, state: 'open' } },
      job: { status: 'succeeded' },
    });
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'item.published_to_github')).toMatchObject({ recordId: br.id, details: { version: 1, path: brPath(), pull: 1 } });
  });

  it('publishing the same version again changes nothing', async () => {
    const before = commitsOn(`delivery-platform/${br.code.toLowerCase()}`);
    const [job] = await jobsOf(br.id);
    const { GitHubPublishService } = await import('../src/integrations/github/publish.service.js');
    const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: 'again' };
    const result = await app.get(GitHubPublishService).publish({ id: job!.id, tenantId: acme.tenantId, projectId: mob, itemId: br.id, kind: 'publish_github', payload: { version: 1 }, attempt: 2, ctx });
    expect(result).toMatchObject({ changed: false, version: 1 });
    expect(commitsOn(`delivery-platform/${br.code.toLowerCase()}`)).toEqual(before);
    expect(github.repo(REPO).pulls).toHaveLength(1);
  });

  it('a new approval updates the same file; the older version stays in Git history', async () => {
    github.merge(REPO, 1);
    expect(github.files(REPO, 'main').get(brPath())).toMatch(/\| Version \| 1 \|/);
    await http().post(`${itemUrl(mob, br.id)}/reopen`).set(as(paula.token)).send({}).expect(201);
    // A reopened item is a draft: the approved file stays as it is.
    expect(github.files(REPO, 'main').get(brPath())).toMatch(/\| Version \| 1 \|/);
    await approve(mob, br.id, { problem: 'Customers must visit a branch; most give up.' });
    await jobs.runDue();

    const pulls = github.repo(REPO).pulls;
    expect(pulls).toHaveLength(2);
    expect(pulls[1]).toMatchObject({ state: 'open', title: `${br.code} v2: Open accounts online` });
    github.merge(REPO, 2);
    const main = github.files(REPO, 'main');
    expect(main.get(brPath())).toMatch(/\| Version \| 2 \|/);
    expect(main.get(brPath())).toContain('most give up');
    // Same path, both versions in the history of main.
    expect([...main.keys()].filter((p) => p.includes(br.code))).toEqual([brPath()]);
    const history = fileHistory('main', brPath()).map((c) => /\| Version \| (\d+) \|/.exec(c)?.[1]);
    expect([...new Set(history)]).toEqual(['2', '1']);
    expect(await status(mob, br.id)).toMatchObject({ published: { version: 2, pull: { number: 2 } } });
  });

  it('with direct commits, an approval writes straight to the branch, once', async () => {
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'direct' }).expect(200);
    const epic = await createItem(mob, 'epic', 'Digital onboarding', br.id);
    await approve(mob, epic.id, { objective: 'Open an account without a branch visit.' });
    await jobs.runDue();
    const path = `${FOLDER}/02-epics/${epic.code}.md`;
    expect(github.files(REPO, 'main').get(path)).toContain('Open an account without a branch visit.');
    expect(github.repo(REPO).pulls).toHaveLength(2);
    expect(await status(mob, epic.id)).toMatchObject({ published: { version: 1, method: 'direct', pull: null } });
    const count = commitsOn('main').length;
    await http().post(`/api/v1/projects/${mob}/github/publish`).set(as(adminToken)).expect(200);
    await jobs.runDue();
    expect(commitsOn('main')).toHaveLength(count);
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'pull_request' }).expect(200);
  });

  it('items approved before the project had a home are published on request, never drafts', async () => {
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'direct' }).expect(200);
    const old = await createItem(crm, 'business_request', 'Customer 360 view');
    await approvedEarlier(old.id, {});
    const draft = await createItem(crm, 'business_request', 'Still a draft');
    expect((await http().post(`/api/v1/projects/${crm}/github/publish`).set(as(adminToken))).body.code).toBe('GITHUB_NOT_MAPPED');
    await http().put(`/api/v1/projects/${crm}/github`).set(as(adminToken)).send({ repositoryId: INSTALLATION + 1 }).expect(200);
    expect((await http().post(`/api/v1/projects/${crm}/github/publish`).set(as(paula.token))).status).toBe(403);
    const res = await http().post(`/api/v1/projects/${crm}/github/publish`).set(as(adminToken)).expect(200);
    expect(res.body).toEqual({ queued: 1, upToDate: 0 });
    await jobs.runDue();
    const main = github.files(REPO, 'main');
    expect(main.has(`docs/projects/crm/01-business-request/${old.code}.md`)).toBe(true);
    expect(main.has(`docs/projects/crm/01-business-request/${draft.code}.md`)).toBe(false);
    expect((await http().post(`/api/v1/projects/${crm}/github/publish`).set(as(adminToken)).expect(200)).body).toEqual({ queued: 0, upToDate: 1 });
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'pull_request' }).expect(200);
  });
});

describe('US-706 status and retry on the item', () => {
  it('GitHub out of reach is tried again on its own', async () => {
    const story = await createItem(mob, 'epic', 'Account opening in branch');
    github.failGit = { error: new GitHubError('GITHUB_UNREACHABLE', 'GitHub could not be reached.'), times: 1 };
    await approve(mob, story.id, {});
    await jobs.runDue();
    const [job] = await jobsOf(story.id);
    expect(job).toMatchObject({ status: 'queued', errorCode: 'GITHUB_UNREACHABLE', attempts: 1 });
  });

  it('a refusal stops with a plain reason, and the item shows a retry to project admins only', async () => {
    const item = await createItem(mob, 'epic', 'Paperless signature');
    github.failGit = { error: new GitHubError('GITHUB_NO_ACCESS', 'The app has no access to this.', 403), times: 1 };
    await approve(mob, item.id, {});
    await jobs.runDue();
    const s = await status(mob, item.id, adminToken);
    expect(s).toMatchObject({ published: null, job: { status: 'failed', errorCode: 'GITHUB_NO_ACCESS' }, canRetry: true });
    expect((await status(mob, item.id, bea.token)).canRetry).toBe(false);

    await http().post(`/api/v1/projects/${mob}/sync-jobs/${s.job.id}/retry`).set(as(adminToken)).expect(200);
    await jobs.runDue();
    expect(await status(mob, item.id)).toMatchObject({ job: { status: 'succeeded' }, published: { version: 1 } });
  });

  it('is never visible to another company', async () => {
    expect((await http().get(`${itemUrl(mob, br.id)}/github`).set(as(globexAdmin, globex.tenantId))).status).toBe(404);
  });
});

describe('US-705 the AI files', () => {
  it('are published when the project asks for them, from the master copy', async () => {
    expect((await http().post(`/api/v1/projects/${mob}/github/prompts`).set(as(adminToken))).body.code).toBe('GITHUB_PROMPTS_OFF');
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'direct' }).expect(200);
    const res = await http().put(`/api/v1/projects/${mob}/github`).set(as(adminToken)).send({ repositoryId: INSTALLATION + 1, publishPrompts: true }).expect(200);
    expect(res.body.mapping.publishPrompts).toBe(true);
    await jobs.runDue();
    const main = github.files(REPO, 'main');
    expect(main.get('.github/copilot-instructions.md')).toContain('Generated from prompts/house-rules/v1.md');
    expect(main.get(`${FOLDER}/ai-prompts/house-rules.md`)).toMatch(/^---\nid: house-rules\n/);
    expect((await http().get(`/api/v1/projects/${mob}/github`).set(as(adminToken)).expect(200)).body.mapping.promptsPublishedAt).not.toBeNull();
    expect((await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'project.prompts_published_to_github')).toMatchObject({ recordId: mob });

    // Again: the same files, no new commit.
    const count = commitsOn('main').length;
    await http().post(`/api/v1/projects/${mob}/github/prompts`).set(as(adminToken)).expect(200);
    await jobs.runDue();
    expect(commitsOn('main')).toHaveLength(count);
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'pull_request' }).expect(200);
  });
});

describe('decision Q6: hand-off prepare puts the package on a new branch', () => {
  it('is ready once the project has a home, and only adds a branch', async () => {
    const url = `${itemUrl(mob, br.id)}/handoff`;
    expect((await http().get(url).set(as(tina.token)).expect(200)).body).toMatchObject({ modes: { prepare: true }, prepareReady: true });
    const pulls = github.repo(REPO).pulls.length;
    const res = await http().post(url).set(as(tina.token)).send({ mode: 'prepare' });
    expect(res.status).toBe(201);
    const target = res.body.target;
    expect(target).toMatchObject({ repository: REPO, path: `${FOLDER}/handoff/${br.code}-v2-handoff-en.md` });
    expect(target.branch).toMatch(new RegExp(`^agent-handoff/${br.code.toLowerCase()}-v2-[0-9a-f]{6}$`));
    expect(target.url).toBe(`https://github.com/${REPO}/tree/${target.branch}`);
    expect(github.files(REPO, target.branch).get(target.path)).toBe(res.body.content);
    expect(github.files(REPO, 'main').has(target.path)).toBe(false);
    expect(github.repo(REPO).pulls).toHaveLength(pulls);
    expect((await auditEvents(owner, acme.tenantId))[0]).toMatchObject({ action: 'agent_handoff.created', details: { mode: 'prepare', target: { branch: target.branch } } });
  });
});
