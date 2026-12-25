/** US-1808 and F20.2: GitHub Issues passes the common connector tests, and sends the way GitHub needs it. */
import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { issueBody, issueText, marksOf, plain } from '../src/integrations/github/content.js';
import { CodeLinksService } from '../src/integrations/github/code-links.service.js';
import { FakeGitHubClient, type FakeIssue } from '../src/integrations/github/fake-github-client.js';
import { GitHubError, type GitHubIssueType, type GitHubPullInfo } from '../src/integrations/github/github-client.js';
import { ToolConnectors } from '../src/integrations/project-tools/connectors.js';
import { ToolReadBackService } from '../src/integrations/project-tools/read-back.service.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { connectorContract } from './connector-contract.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const PERMISSIONS = { metadata: 'read', contents: 'write', pull_requests: 'write', checks: 'read', issues: 'write', organization_projects: 'write' };
/** An organisation with the app installed, for issues too. */
function organisation(github: FakeGitHubClient, login: string, repositoryId: number, issueTypes: GitHubIssueType[] = []) {
  const id = randomInt(100_000, 900_000_000);
  const repo = (n: number, name: string) => ({ id: n, fullName: `${login}/${name}`, defaultBranch: 'main', private: true });
  github.installations.set(id, {
    id,
    account: { login, type: 'Organization' },
    repositorySelection: 'selected',
    permissions: PERMISSIONS,
    repos: [repo(repositoryId, 'app'), repo(repositoryId + 1, 'server'), repo(repositoryId + 2, 'private-notes')],
    issueTypes,
    boards: [{ number: 7, title: 'Delivery' }],
  });
  return id;
}
async function connect(app: INestApplication, headers: Record<string, string>, installationId: number, repositoryIds: number[]) {
  const http = request(app.getHttpServer());
  const { body } = await http.post('/api/v1/tenant/github/authorize').set(headers).send({ installationId }).expect(200);
  await http.get('/api/v1/github/callback').query({ state: new URL(body.url).searchParams.get('state')!, code: `code-${installationId}` });
  await http.put('/api/v1/tenant/github/repositories').set(headers).send({ repositoryIds }).expect(200);
  await http.post('/api/v1/tenant/github/issues').set(headers).expect(200);
}

const github = new FakeGitHubClient();
const SITES = { one: { id: organisation(github, 'acme', 500), repo: 'acme/app' }, two: { id: organisation(github, 'globex', 500), repo: 'globex/app' } };
const codeOf = (i: FakeIssue) => /Delivery Platform: ([A-Z]+-\d+)/.exec(i.body)?.[1];
connectorContract('GitHub Issues', {
  tool: 'github_issues',
  projectId: '500',
  otherPriority: null,
  mapping: { board: '7' },
  start: (keys) => createTestApp(keys, undefined, undefined, undefined, undefined, { github }),
  connect: (app, _company, headers, site) => connect(app, headers, SITES[site].id, [500]),
  tickets: (site) =>
    github.stored
      .filter((i) => i.repo === SITES[site].repo)
      .map((i) => ({ id: String(i.number), title: i.title, labels: [...i.labels, ...marksOf(i.body), codeOf(i) ?? ''], parentId: i.parent === null ? null : String(i.parent), priority: null })),
  edit: (site, id, { title, state, assignee }) => github.edit(SITES[site].repo, Number(id), { ...(title ? { title } : {}), ...(state ? { status: state } : {}), ...(assignee ? { assignees: [assignee] } : {}) }),
  failNextWrite: (how) => {
    if (how === 'busy') github.failWrites.push(new GitHubError('GITHUB_BUSY', 'GitHub asked to wait.', 429, 60));
    if (how === 'refused_sign_in') github.failWrites.push(new GitHubError('GITHUB_SIGN_IN_FAILED', 'GitHub did not accept the sign-in.', 401));
    if (how === 'lost_answer') github.failWrites.push('lost');
  },
});

describe('the text of an issue', () => {
  const item = { id: '1', projectId: '2', code: 'US-0007', stage: 'user_story' as const, version: 2, title: 'Scan', tags: [], covered: { requirements: [], use_cases: [] }, language: 'en' as const, data: {} as Record<string, unknown> };

  it('shows what people typed as they typed it, and writes to nobody', () => {
    const typed = '# 1 of <b>3</b>\n- *not* a_list | see https://a.example/x_y_z?a=1&b=2\n2) mail me@acme.com or @anna about #12 `x`';
    const md = plain(typed);
    expect(md).toContain('https://a.example/x_y_z?a=1&b=2');
    expect(md).not.toMatch(/@anna|#12|@acme/);
    expect(md).toContain('\\<b\\>');
    expect(md.split('\n').map((l) => l.slice(0, 2))).toEqual(['\\#', '\\-', '2\\']);
    expect(issueText(md)).toBe(typed);
  });

  it('has the story, criteria, priority and a link back; the hidden mark is not part of what is read', () => {
    const body = issueBody({ ...item, data: { persona: 'customer', need: 'to scan', benefit: 'I am quick', acceptance_criteria: [{ given: 'a card', when: 'it is scanned', then: 'it is read' }, { text: 'Works offline' }], priority: '1' } }, 'https://platform.example/i/1');
    expect(body).toContain('- **Given** a card **when** it is scanned **then** it is read');
    expect(body).toContain('- Works offline');
    expect(marksOf(body)).toEqual(['dp-1']);
    const text = issueText(body);
    expect(text).toContain('Priority: ');
    expect(text).toContain('US-0007 version 2');
    expect(text).not.toMatch(/dp-1|platform\.example|\*\*/);
  });

  it('reads the same with other line ends, bullets or empty lines', () => {
    expect(issueText('### Title\r\n\r\n* one\r\n* two  \r\n')).toBe(issueText('## Title\n- one\n\n- two'));
    expect(issueText('- one')).not.toBe(issueText('- One'));
  });

  it('stays within what GitHub takes, and keeps the mark', () => {
    const body = issueBody({ ...item, data: { description: 'a'.repeat(50_000), acceptance_criteria: [{ text: 'b'.repeat(20_000) }] } }, 'https://platform.example/i/1');
    expect(body.length).toBeLessThan(65_536);
    expect(body).toContain('The rest is on the platform.');
    expect(marksOf(body)).toEqual(['dp-1']);
  });
});

describe('F20.2 what is particular to GitHub', () => {
  const owner = ownerPrisma();
  const own = new FakeGitHubClient();
  const INSTALLATION = organisation(own, 'acme', 500, [{ id: 1, name: 'Task' }, { id: 2, name: 'Bug' }, { id: 3, name: 'Feature' }]);
  const REPO = 'acme/app';
  let app: INestApplication;
  let acme: Company;
  let admin: Record<string, string>;
  let jobs: SyncJobsService;
  const http = () => request(app.getHttpServer());
  const url = (path: string) => `/api/v1/projects/${acme.projectIds[0]}${path}`;
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const ctx = () => ({ tenantId: acme.tenantId, tenantAdmin: false, userId: acme.adminUserId, email: '', platformOperator: false, correlationId: randomUUID() });
  const issuesOf = (id: string) => own.stored.filter((i) => marksOf(i.body).includes(`dp-${id}`));
  const inAcme = <T>(fn: (tx: Parameters<Parameters<TenantDb['withTenant']>[1]>[0]) => Promise<T>) => app.get(TenantDb).withTenant(ctx(), fn) as Promise<T>;
  const asOwner = (fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<unknown>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      await fn(tx);
    });
  const refOf = (itemId: string) => inAcme((tx) => tx.externalReference.findFirstOrThrow({ where: { itemId } }));
  const open = (board: string | null = '7') => app.get(ToolConnectors).get('github_issues').open(ctx(), { id: '500', name: '', area: null, board });
  const readBack = async () => {
    await app.get(ToolReadBackService).schedule();
    await jobs.runDue(later(1));
  };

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
  let story: { id: string; code: string };

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys, undefined, undefined, undefined, undefined, { github: own });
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
    epic = await create('epic', 'Digital onboarding', br.id);
    await connect(app, admin, INSTALLATION, [500, 501]);
    await http().put(url('/project-tool/mapping')).set(admin).send({ tool: 'github_issues', externalProjectId: '500', board: '7' }).expect(200);
    await approve(epic.id, { objective: 'Open an account online.' });
    feature = await create('feature', 'Identity check', epic.id);
    await approve(feature.id, { description: 'Prove who you are.', priority: '2' });
    story = await create('user_story', 'Scan a card', feature.id);
    await approve(story.id);
    for (const minutes of [0, 5, 10]) await jobs.runDue(later(minutes));
  });
  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('US-2003 uses the organisation’s issue type where there is one and a label where not, linked as sub-issues', async () => {
    const [[e], [f], [s]] = [issuesOf(epic.id), issuesOf(feature.id), issuesOf(story.id)];
    expect(e).toMatchObject({ type: null, labels: expect.arrayContaining(['epic']), parent: null, title: 'Digital onboarding' });
    expect(f).toMatchObject({ type: 'Feature', parent: e!.number });
    expect(f!.labels).not.toContain('feature');
    expect(s).toMatchObject({ type: null, labels: expect.arrayContaining(['user story']), parent: f!.number });
    expect(own.stored).toHaveLength(3);
    const { body } = await http().get(url(`/items/${feature.id}/ticket`)).set(admin).expect(200);
    expect(body.reference).toMatchObject({ externalId: String(f!.number), url: `https://github.com/acme/app/issues/${f!.number}` });
  });

  it('US-2003 after a lost answer nothing sends the item until GitHub can show the issue', async () => {
    const f = await create('feature', 'Address check', epic.id);
    own.failWrites.push('lost');
    await approve(f.id, { description: 'One.' });
    await jobs.runDue();
    const job = await inAcme((tx) => tx.syncJob.findFirstOrThrow({ where: { itemId: f.id } }));
    expect(job).toMatchObject({ status: 'queued', errorCode: 'GITHUB_ANSWER_LOST', holdItem: true });
    expect(job.nextRunAt.getTime() - Date.now()).toBeGreaterThan(50_000);
    await jobs.runDue(later(5));
    expect(issuesOf(f.id)).toHaveLength(1);
  });

  it('US-2005 places issues on the board once, and shows the status there until the issue is closed', async () => {
    const { number } = issuesOf(feature.id)[0]!;
    expect(issuesOf(feature.id)[0]!.boards).toEqual([{ number: 7, status: 'Todo' }]);
    own.edit(REPO, number, { status: 'In progress', assignees: ['Dana Developer', 'sam'] });
    await readBack();
    expect(await refOf(feature.id)).toMatchObject({ boardState: 'In progress', boardDone: false, boardAssignee: 'Dana Developer, sam' });
    own.edit(REPO, number, { open: false });
    await readBack();
    expect(await refOf(feature.id)).toMatchObject({ boardState: 'Closed', boardDone: true });
    own.edit(REPO, number, { open: true });
    await readBack();
    expect(await refOf(feature.id)).toMatchObject({ boardState: 'In progress', boardDone: false });
    expect(issuesOf(feature.id)[0]!.boards).toHaveLength(1);
  });

  it('US-2005 works without a board, and when the board is gone', async () => {
    const at = { type: 'Task', parentId: String(issuesOf(story.id)[0]!.number), language: 'en' as const, link: 'https://platform.example/i/1', ticketId: null, wasRemoved: false, plan: { code: 'DP-0001', version: 1 }, task: { key: 'TSK-09', task: 'x', kind: null, component: null, estimate: null } };
    const none = await (await open(null)).sendTask({ ...at, label: 'dp-none-TSK-09' });
    expect(none.board).toMatchObject({ state: 'Open', done: false });
    const gone = await (await open('99')).sendTask({ ...at, label: 'dp-gone-TSK-09' });
    expect(gone.board.state).toBe('Open');
    own.stored.splice(own.stored.findIndex((i) => i.number === Number(none.id)), 1);
    own.stored.splice(own.stored.findIndex((i) => i.number === Number(gone.id)), 1);
  });

  it('US-2006 an edit made on GitHub becomes one proposal; our own sends and people’s labels do not', async () => {
    const proposals = () => inAcme((tx) => tx.toolProposal.findMany({ where: { status: 'open' } }));
    const [issue] = issuesOf(feature.id);
    own.edit(REPO, issue!.number, { labels: [...issue!.labels, 'team-blue'] });
    await readBack();
    expect(await proposals()).toEqual([]);
    own.edit(REPO, issue!.number, { body: issue!.body.replace('Prove who you are.', 'Prove it twice.') }, 'Sam Writer');
    await readBack();
    await readBack();
    const [proposal, ...more] = await proposals();
    expect(more).toEqual([]);
    expect(proposal).toMatchObject({ itemId: feature.id, changedBy: 'Sam Writer' });
    expect(Object.keys(proposal!.fields as object)).toEqual(['description']);
    await asOwner((tx) => tx.item.update({ where: { id: feature.id }, data: { ownerId: acme.adminUserId } }));
    await http().post(url(`/items/${feature.id}/ticket/proposals/${proposal!.id}`)).set(admin).send({ decision: 'keep_approved' }).expect(200);
    await jobs.runDue(later(1));
    expect(issuesOf(feature.id)[0]!.body).toContain('Prove who you are.');
    expect(issuesOf(feature.id)[0]!.labels).toContain('team-blue');
  });

  it('US-2004 closes a dropped task as not planned, and opens it again when it is back', async () => {
    const session = await open();
    const parentId = String(issuesOf(story.id)[0]!.number);
    const input = { type: 'Task', parentId, language: 'fr' as const, link: 'https://platform.example/i/1', label: 'dp-p-TSK-01', plan: { code: 'DP-0001', version: 2 }, task: { key: 'TSK-01', task: 'Build', kind: null, component: 'App', estimate: 5 } };
    const { id } = await session.sendTask({ ...input, ticketId: null, wasRemoved: false });
    const stored = () => own.stored.find((i) => i.number === Number(id))!;
    expect(stored()).toMatchObject({ type: 'Task', title: 'TSK-01 Build', parent: Number(parentId) });
    expect(issueText(stored().body)).toBe('Composant: App\nEstimation: 5 heures\nIssu du plan de développement DP-0001, version approuvée 2');
    expect(await session.markRemoved(id, 'Task', 'state_or_tag')).toBe('state');
    expect(stored().open).toBe(false);
    // Finished by the team: a new version of the plan does not open it.
    await session.sendTask({ ...input, ticketId: id, wasRemoved: false });
    expect(stored().open).toBe(false);
    await session.sendTask({ ...input, ticketId: id, wasRemoved: true });
    expect(stored().open).toBe(true);
  });

  it('links an issue nobody has marked, and refuses one of another kind', async () => {
    const free = await own.createIssue(INSTALLATION, REPO, { title: 'Old', body: '', labels: ['team'] });
    const task = await own.createIssue(INSTALLATION, REPO, { title: 'Old task', body: '', labels: [], type: 'Task' });
    const s = await create('user_story', 'Sign', feature.id);
    const link = (ticketId: string) => http().post(url(`/items/${s.id}/ticket/link`)).set(admin).send({ ticketId });
    expect((await link(String(task.number))).body.code).toBe('TICKET_WRONG_TYPE');
    expect((await link('9999')).body.code).toBe('TICKET_NOT_FOUND');
    expect((await link(`#${free.number}`)).status).toBeLessThan(300);
    await approve(s.id);
    await jobs.runDue(later(1));
    expect(own.stored.find((i) => i.number === free.number)).toMatchObject({ title: 'Sign', labels: expect.arrayContaining(['team', 'user story']), parent: issuesOf(feature.id)[0]!.number });
  });

  it('US-2007 shows the pull requests linked to a story’s issue, from allowed repositories only', async () => {
    const pull = (number: number, state: Partial<GitHubPullInfo> = {}) => ({ number, url: `https://github.com/x/pull/${number}`, state: 'open' as const, merged: false, title: `Pull ${number}`, branch: `work-${number}`, headSha: `sha${number}`, ...state });
    own.ci.set('sha1', 'passed');
    own.edit(REPO, issuesOf(story.id)[0]!.number, {
      pulls: [
        { repositoryId: 500, pull: pull(1) },
        { repositoryId: 501, pull: pull(2, { state: 'closed', merged: true }) },
        // Not allowed by the company: never shown.
        { repositoryId: 502, pull: pull(3) },
      ],
    });
    const panel = async () => (await http().get(url(`/items/${story.id}/code-links`)).set(admin).expect(200)).body;
    expect(await panel()).toMatchObject({ mapped: true, repositories: [REPO] });
    await app.get(CodeLinksService).schedule();
    await jobs.runDue(later(20));
    const { links, scannedAt } = await panel();
    expect(scannedAt).not.toBeNull();
    expect(links).toHaveLength(2);
    expect(links).toEqual(expect.arrayContaining([expect.objectContaining({ number: 1, source: 'issue', state: 'open', repository: REPO }), expect.objectContaining({ number: 2, source: 'issue', state: 'merged', repository: 'acme/server' })]));
  });
});
