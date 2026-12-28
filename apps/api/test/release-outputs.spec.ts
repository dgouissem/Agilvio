/**
 * Release 4, F16.2: what an approved release leaves behind (US-1605 to
 * US-1607). Its ACCEPTANCE_AND_RELEASE.md and RELEASE_NOTES.md go to
 * <folder>/12-releases/<release name>/ in one commit, GitHub gets one draft
 * release (never two), each item it covers is marked "released in" it, and
 * their Azure DevOps work items get the release's tag.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { releaseSlug, renderReleaseNotes } from '../src/exports/release-notes.js';
import { LATEST_TEMPLATE } from '../src/exports/templates/index.js';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
import { releaseTag } from '../src/integrations/project-tools/release-tags.service.js';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import {
  addToProjects,
  apiRoleClient,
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

describe('release notes and slug (US-1605)', () => {
  it('names the folder and tag after the release, and writes the same notes for the same input', () => {
    expect(releaseSlug('Mobile onboarding 1.0', 'RL-0001')).toBe('mobile-onboarding-1.0');
    expect(releaseSlug('  ', 'RL-0001')).toBe('rl-0001');
    expect(releaseTag('Mobile onboarding 1.0', 'RL-0001')).toBe('released-mobile-onboarding-1.0');
    const input = {
      language: 'en' as const,
      labels: LATEST_TEMPLATE.labels.en,
      release: {
        code: 'RL-0001',
        version: 1,
        approvedAt: new Date('2027-01-12T10:00:00Z'),
        data: { version: 'Mobile onboarding 1.0', release_notes: 'Open an account from your phone.', planned_at: '2027-02-01', known_issues: [{ defect: 'QA-0001/DEF-02', workaround: 'None needed' }] },
      },
      features: [{ code: 'FE-0001', title: 'Identity check' }],
    };
    const notes = renderReleaseNotes(input);
    expect(notes).toBe(renderReleaseNotes(input));
    expect(notes).toContain('Mobile onboarding 1.0');
    expect(notes).toContain('Open an account from your phone.');
    expect(notes).toContain('FE-0001');
    expect(notes).toContain('QA-0001/DEF-02');
    expect(renderReleaseNotes({ ...input, language: 'fr', labels: LATEST_TEMPLATE.labels.fr })).toContain('Notes de version');
  });
});

describe('an approved release (US-1605 to US-1607)', () => {
  const owner = ownerPrisma();
  const github = new FakeGitHubClient();
  const ado = new FakeAdoClient();
  const INSTALLATION = randomInt(100_000, 900_000);
  const REPO = 'acme-bank/delivery-docs';
  const ORG = 'https://dev.azure.com/acme-bank';
  const AGILE_PROJECT = '11111111-1111-4111-8111-111111111111';
  const FOLDER = 'docs/projects/mob';
  const NAME = 'Mobile onboarding 1.0';
  const SLUG = 'mobile-onboarding-1.0';
  let app: INestApplication;
  let jobs: SyncJobsService;
  let acme: Company;
  let mob: string;
  let adminToken: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let tom: Person;
  let quinn: Person;
  let rita: Person;
  const ids: Record<string, string> = {};
  let featureCode: string;
  let otherFeature: string;
  let release: string;
  let releaseCode: string;

  const http = () => request(app.getHttpServer());
  const as = (who: Person | string) => ({ Authorization: `Bearer ${typeof who === 'string' ? who : who.token}`, 'X-Tenant-Id': acme.tenantId });
  const url = (path = '') => `/api/v1/projects/${mob}/items${path}`;
  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return fn(tx);
    });
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const create = async (who: Person, stage: string, title: string, parentId?: string) => {
    const res = await http().post(url()).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const inReview = (id: string, data: Record<string, unknown>) =>
    asOwner(async (tx) => {
      const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
      await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
      await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE id = ${v.id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
    });
  /** Approved through the real decision, as the last approver's would be. */
  const approve = async (id: string, data: Record<string, unknown> = {}) => {
    await inReview(id, data);
    const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
    await app.get(TenantDb).withTenant(ctx, async (tx) => {
      const loaded = await app.get(ItemsService).load(tx, mob, id);
      await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, 'approve');
    });
  };
  /** Approved without the decision: nothing is sent or published. */
  const approvedQuietly = (id: string, data: Record<string, unknown> = {}) =>
    asOwner(async (tx) => {
      await inReview(id, data);
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status = 'in_review'`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });
  const runAll = async () => {
    for (let i = 0; i < 6; i++) await jobs.runDue(later(i * 30));
  };
  const codeOf = async (id: string) => (await http().get(url(`/${id}`)).set(as(paula)).expect(200)).body.item.code as string;
  const files = () => github.files(REPO, 'main');
  const workItemOf = (itemId: string) => asOwner(async (tx) => Number((await tx.externalReference.findFirstOrThrow({ where: { itemId, system: 'azure_devops' } })).externalId));
  const tagsOf = (id: number) => String([...ado.workItems.values()].find((w) => w.id === id)?.fields['System.Tags'] ?? '');

  beforeAll(async () => {
    github.installations.set(INSTALLATION, {
      id: INSTALLATION,
      account: { login: 'acme-bank', type: 'Organization' },
      repositorySelection: 'selected',
      repos: [{ id: INSTALLATION + 1, fullName: REPO, defaultBranch: 'main', private: true }],
    });
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { secrets: new FakeSecretStore(), ado, github });
    jobs = app.get(SyncJobsService);
    acme = await createCompany(owner, 'Acme', ['MOB']);
    [mob] = acme.projectIds;
    adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
    const person = async (name: string, roles: string[]) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [mob], roles);
      return p;
    };
    paula = await person('Paula Owner', ['product_owner', 'requester', 'sponsor', 'business_analyst']);
    tom = await person('Tom Lead', ['tech_lead']);
    quinn = await person('Quinn QA', ['qa_engineer']);
    rita = await person('Rita Release', ['release_owner']);

    // GitHub: direct commits on main, so the files are on main at once.
    const res = await http().post('/api/v1/tenant/github/authorize').set(as(adminToken)).send({ installationId: INSTALLATION }).expect(200);
    const state = new URL(res.body.url).searchParams.get('state')!;
    await http().get('/api/v1/github/callback').query({ state, code: `code-${INSTALLATION}` });
    await http().put('/api/v1/tenant/github/repositories').set(as(adminToken)).send({ repositoryIds: [INSTALLATION + 1] }).expect(200);
    await http().put('/api/v1/tenant/github/publishing').set(as(adminToken)).send({ method: 'direct' }).expect(200);
    await http().put(`/api/v1/projects/${mob}/github`).set(as(adminToken)).send({ repositoryId: INSTALLATION + 1 }).expect(200);
    // Azure DevOps.
    await http().put('/api/v1/tenant/azure-devops').set(as(adminToken)).send({ organizationUrl: ORG, authMethod: 'pat', secret: 'acme-token-value' }).expect(200);
    await http().put(`/api/v1/projects/${mob}/project-tool/mapping`).set(as(adminToken)).send({ externalProjectId: AGILE_PROJECT, area: 'Mobile Banking\\Onboarding' }).expect(200);

    const br = await create(paula, 'business_request', 'Open accounts online');
    await approvedQuietly(br);
    ids.epic = await create(paula, 'epic', 'Digital onboarding', br);
    await approve(ids.epic, { objective: 'Onboard online.' });
    ids.feature = await create(paula, 'feature', 'Identity check', ids.epic);
    await approve(ids.feature);
    ids.story = await create(paula, 'user_story', 'Upload my ID card', ids.feature);
    await approve(ids.story, { persona: 'new customer', need: 'upload my ID card', benefit: 'I open an account' });
    ids.plan = await create(tom, 'development_preparation', 'Plan', ids.story);
    await approvedQuietly(ids.plan);
    ids.record = await create(tom, 'implementation', 'Built', ids.plan);
    await approvedQuietly(ids.record);
    ids.strategy = await create(quinn, 'test_strategy', 'ID check tests', ids.feature);
    await approvedQuietly(ids.strategy, { test_cases: [{ id: 'TC-01', title: 'Main path' }] });
    ids.run = await create(quinn, 'qa_validation', 'Run 1', ids.strategy);
    await approvedQuietly(ids.run);
    otherFeature = await create(paula, 'feature', 'Address check', ids.epic);
    await approvedQuietly(otherFeature);
    await runAll();
    featureCode = await codeOf(ids.feature);

    release = await create(rita, 'acceptance_release', 'Release 1');
    releaseCode = await codeOf(release);
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('publishes both files to 12-releases/<release name>/ in one commit and drafts one GitHub release (US-1605, US-1606)', async () => {
    await approve(release, {
      version: NAME,
      features: [featureCode],
      acceptance: [{ feature: featureCode, accepted: true }],
      release_notes: 'Open an account from your phone.',
      planned_at: '2030-01-15',
      environment: 'production',
    });
    await runAll();
    const all = files();
    const folder = `${FOLDER}/12-releases/${SLUG}`;
    expect(all.get(`${folder}/ACCEPTANCE_AND_RELEASE.md`)).toContain(releaseCode);
    const notes = all.get(`${folder}/RELEASE_NOTES.md`)!;
    expect(notes).toContain('Open an account from your phone.');
    expect(notes).toContain(`${featureCode} Identity check`);

    const releases = github.repo(REPO).releases;
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ tagName: SLUG, name: NAME, draft: true, body: notes, target: 'main' });

    const status = (await http().get(url(`/${release}/github`)).set(as(rita)).expect(200)).body;
    expect(status.published.path).toBe(`${folder}/ACCEPTANCE_AND_RELEASE.md`);
    expect(status.published.release).toEqual({ url: releases[0]!.url, tag: SLUG });
    const audit = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'release.github_draft_created');
    expect(audit?.details).toMatchObject({ repository: REPO, tag: SLUG, version: 1 });
  });

  it('never makes a second draft when the publishing runs again', async () => {
    await asOwner((tx) => tx.externalReference.updateMany({ where: { itemId: release, system: 'github' }, data: { ghReleaseId: null, ghReleaseUrl: null, ghReleaseTag: null } }));
    const publish = app.get((await import('../src/integrations/github/publish.service.js')).GitHubPublishService);
    const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
    await publish.publish({ ctx, projectId: mob, itemId: release, kind: 'publish_github', payload: { version: 1 }, attempt: 2 } as never);
    expect(github.repo(REPO).releases).toHaveLength(1);
    expect((await http().get(url(`/${release}/github`)).set(as(rita)).expect(200)).body.published.release.tag).toBe(SLUG);
    expect((await auditEvents(owner, acme.tenantId)).filter((e) => e.action === 'release.github_draft_created')).toHaveLength(1);
  });

  it('marks the Feature and the approved items under it "released in" the release, not other Features (US-1607)', async () => {
    for (const key of ['feature', 'story', 'plan', 'record', 'strategy', 'run']) {
      const detail = (await http().get(url(`/${ids[key]}`)).set(as(paula)).expect(200)).body;
      expect(detail.releasedIn, key).toEqual([{ id: release, code: releaseCode, name: NAME, version: 1, releasedAt: expect.any(String) }]);
    }
    expect((await http().get(url(`/${otherFeature}`)).set(as(paula)).expect(200)).body.releasedIn).toEqual([]);
    expect((await http().get(url(`/${ids.epic}`)).set(as(paula)).expect(200)).body.releasedIn).toEqual([]);
    const audit = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'release.items_marked');
    expect(audit?.details).toEqual({ code: releaseCode, version: 1, items: 6 });

    const trace = (await http().get(`/api/v1/projects/${mob}/items/${ids.story}/trace`).set(as(paula)).expect(200)).body;
    expect(trace.releasedIn.map((r: { code: string }) => r.code)).toEqual([releaseCode]);
    const dashboard = (await http().get(`/api/v1/projects/${mob}/dashboard`).set(as(paula)).expect(200)).body;
    expect(dashboard.releases).toEqual([{ release: expect.objectContaining({ id: release, code: releaseCode }), name: NAME, releasedAt: expect.any(String), items: 6 }]);
  });

  it('tags the released items’ work items in Azure DevOps and leaves their state alone (decision Q6)', async () => {
    const tag = `released-${SLUG}`;
    const feature = await workItemOf(ids.feature);
    const story = await workItemOf(ids.story);
    expect(tagsOf(feature).split('; ')).toContain(tag);
    expect(tagsOf(story).split('; ')).toContain(tag);
    expect(tagsOf(await workItemOf(ids.epic))).not.toContain(tag);
    const state = [...ado.workItems.values()].find((w) => w.id === feature)!.fields['System.State'];
    expect(state).toBe('New');
    const audit = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'release.tagged_in_tool');
    expect(audit?.details).toMatchObject({ code: releaseCode, tag, tagged: 2, upToDate: 0 });
  });

  it('keeps the rows: the API role can neither change nor remove them', async () => {
    const client = await apiRoleClient();
    try {
      await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [acme.tenantId]);
      await expect(client.query(`UPDATE item_releases SET release_name = 'x'`)).rejects.toThrow(/permission denied/);
      await expect(client.query(`DELETE FROM item_releases`)).rejects.toThrow(/permission denied/);
    } finally {
      await client.end();
    }
  });

  it('publishes approved implementation records and test runs to 10-implementation and 11-qa-validation (US-1706)', async () => {
    await http().post(`/api/v1/projects/${mob}/github/publish`).set(as(adminToken)).expect(200);
    await runAll();
    const all = files();
    expect(all.get(`${FOLDER}/10-implementation/${await codeOf(ids.record)}.md`)).toContain(await codeOf(ids.record));
    expect(all.get(`${FOLDER}/11-qa-validation/${await codeOf(ids.run)}.md`)).toContain(await codeOf(ids.run));
    const mapping = (await http().get(`/api/v1/projects/${mob}/github`).set(as(adminToken)).expect(200)).body.mapping;
    expect(mapping.stagePaths).toMatchObject({ implementation: `${FOLDER}/10-implementation/`, qa_validation: `${FOLDER}/11-qa-validation/`, acceptance_release: `${FOLDER}/12-releases/` });
  });

  it('exports each new stage as Markdown in the chosen language, with the same header (US-1705)', async () => {
    for (const [key, stage] of [['record', 'implementation'], ['run', 'qa_validation']] as const) {
      const res = await http().post(`/api/v1/projects/${mob}/exports`).set(as(paula)).send({ itemId: ids[key], language: 'fr' }).expect(201);
      expect(res.body).toMatchObject({ scope: 'item', stage, language: 'fr' });
      expect(res.body.content).toContain('| Langue du document | Français |');
    }
    const res = await http().post(`/api/v1/projects/${mob}/exports`).set(as(paula)).send({ itemId: release, language: 'en' }).expect(201);
    expect(res.body.content).toContain(`# ${releaseCode} Release 1`);
    expect(res.body.content).toContain('| Document language | English (UK) |');
    expect(res.body.content).toContain(NAME);
    const stage = await http().post(`/api/v1/projects/${mob}/exports`).set(as(paula)).send({ stage: 'acceptance_release', language: 'en' }).expect(201);
    expect(stage.body.sources.map((s: { code: string }) => s.code)).toEqual([releaseCode]);
  });
});

