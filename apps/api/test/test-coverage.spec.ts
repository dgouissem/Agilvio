/**
 * Release 3, F12.2: test coverage. A story shows which test cases check each
 * acceptance criterion (US-1205); a new approved story version that changes
 * a criterion tells the strategy's owner and marks its cases "to review"
 * until the strategy is approved again (US-1206); approved test cases go to
 * GitHub as the Feature's TEST_CASES.md (US-1207).
 */
import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { renderTestCases } from '../src/exports/test-cases.js';
import { LATEST_TEMPLATE } from '../src/exports/templates/index.js';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { casesToReview, criterionChanges, testCoverage, type StrategyItem } from '../src/trace/test-coverage.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const day = (d: number) => new Date(Date.UTC(2027, 0, d));
const story = (criteria: string[]) => ({ acceptance_criteria: criteria.map((text) => ({ text })) });

describe('reading test coverage (US-1205, US-1206)', () => {
  const strategy = (status: string, baseline: Date, cases: Record<string, unknown>[]): StrategyItem => ({
    id: `s-${status}`,
    code: 'TP-0001',
    title: 'ID tests',
    status,
    data: { test_cases: cases },
    baseline,
  });

  it('dates each criterion’s last change from the approved versions', () => {
    const changes = criterionChanges([
      { number: 1, data: story(['Valid card', 'Expired card']), decidedAt: day(1) },
      { number: 2, data: story(['Valid card', 'Expired card is refused']), decidedAt: day(5) },
      { number: 3, data: story(['Valid card']), decidedAt: day(9) },
      // A draft never counts.
      { number: 4, data: story([]), decidedAt: null },
    ]);
    expect([...changes.entries()]).toEqual([[2, day(9)]]);
    expect(criterionChanges([{ number: 1, data: story(['a']), decidedAt: day(1) }]).size).toBe(0);
  });

  it('lists the cases checking each criterion, flags the ones to review and keeps a dropped criterion while cases point to it', () => {
    const coverage = testCoverage(
      { code: 'US-0001', data: story(['Valid card', 'Expired card']) },
      [
        strategy('approved', day(3), [
          { id: 'TC-01', title: 'Valid', criterion: 'US-0001/AC-1', kind: 'functional' },
          { id: 'TC-02', title: 'Expired', criterion: 'US-0001/AC-2', kind: 'negative' },
          { id: 'TC-03', title: 'Old', criterion: 'US-0001/AC-3' },
          { id: 'TC-04', title: 'Other story', criterion: 'US-0002/AC-1' },
        ]),
        strategy('rejected', day(3), [{ id: 'TC-01', criterion: 'US-0001/AC-1' }]),
      ],
      new Map([
        [2, day(5)],
        [3, day(2)],
      ]),
    );
    expect(coverage).toEqual([
      { id: 'AC-1', text: 'Valid card', cases: [{ itemId: 's-approved', itemCode: 'TP-0001', status: 'approved', id: 'TC-01', title: 'Valid', kind: 'functional', toReview: false }] },
      { id: 'AC-2', text: 'Expired card', cases: [expect.objectContaining({ id: 'TC-02', toReview: true })] },
      { id: 'AC-3', text: null, cases: [expect.objectContaining({ id: 'TC-03', toReview: false })] },
    ]);
    const empty = testCoverage({ code: 'US-0001', data: story(['Valid card']) }, [], new Map());
    expect(empty).toEqual([{ id: 'AC-1', text: 'Valid card', cases: [] }]);
  });

  it('names a strategy’s cases to review until it is approved after the change', () => {
    const changes = new Map([['US-0001', new Map([[2, day(5)]])]]);
    const cases = [
      { id: 'TC-01', title: 'Valid', criterion: 'US-0001/AC-1' },
      { id: 'TC-02', title: 'Expired', criterion: 'US-0001/AC-2' },
    ];
    expect(casesToReview(strategy('approved', day(3), cases), changes)).toEqual([{ id: 'TC-02', title: 'Expired', criterion: 'US-0001/AC-2' }]);
    expect(casesToReview(strategy('approved', day(6), cases), changes)).toEqual([]);
  });
});

describe('TEST_CASES.md (US-1207)', () => {
  it('writes each case with its criterion’s words in the project language, the same every time', () => {
    const input = {
      feature: { code: 'FE-0001', title: 'Identity check' },
      strategy: {
        code: 'TP-0001',
        title: 'ID tests',
        version: 2,
        approvedAt: day(4),
        data: { test_cases: [{ id: 'TC-01', title: 'Expired card', story: 'US-0001', criterion: 'US-0001/AC-2', kind: 'negative', priority: '2', automate: true, steps: 'Upload an expired card', expected: 'It is refused' }] },
      },
      criteria: { 'US-0001/AC-2': 'An expired card is refused' },
    };
    const en = renderTestCases({ ...input, language: 'en', labels: LATEST_TEMPLATE.labels.en });
    expect(en).toBe(
      [
        '# Test cases: FE-0001 Identity check',
        '',
        'Approved version 2 of TP-0001 "ID tests", approved on 2027-01-04.',
        '',
        '## TC-01 Expired card',
        '',
        '- **User story:** US-0001',
        '- **Acceptance criterion:** US-0001/AC-2: An expired card is refused',
        '- **Kind:** Negative',
        '- **Priority:** 2 High',
        '- **To automate:** Yes',
        '',
        '### Steps',
        '',
        'Upload an expired card',
        '',
        '### Expected result',
        '',
        'It is refused',
        '',
      ].join('\n'),
    );
    const fr = renderTestCases({ ...input, language: 'fr', labels: LATEST_TEMPLATE.labels.fr });
    expect(fr).toContain('# Cas de test : FE-0001 Identity check'.replace(' :', ':'));
    expect(fr).toContain('- **Type:** Négatif');
    expect(fr).toContain('### Résultat attendu');
  });
});

describe('test coverage through the API (US-1205 to US-1207)', () => {
  const owner = ownerPrisma();
  const github = new FakeGitHubClient();
  const INSTALLATION = randomInt(100_000, 900_000);
  const REPO = 'acme-bank/delivery-docs';
  let app: INestApplication;
  let jobs: SyncJobsService;
  let acme: Company;
  let project: string;
  let adminToken: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let bea: Person;
  let quinn: Person;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': acme.tenantId });
  const url = (path = '') => `/api/v1/projects/${project}/items${path}`;
  const create = async (who: Person, stage: string, title: string, parentId?: string) => {
    const res = await http().post(url()).set(as(who.token)).send({ stage, title, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return { id: res.body.id as string, code: res.body.code as string };
  };
  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return fn(tx);
    });
  const fill = (id: string, data: Record<string, unknown>) =>
    asOwner(async (tx) => {
      const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
      await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
    });
  const approveQuietly = (id: string) =>
    asOwner(async (tx) => {
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status IN ('draft', 'in_review')`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });
  /** The approval goes through the real decision, as the last approver's would. */
  const approve = async (id: string) => {
    await asOwner(async (tx) => {
      await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${id}::uuid AND status = 'draft'`;
      await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
    });
    const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
    await app.get(TenantDb).withTenant(ctx, async (tx) => {
      const loaded = await app.get(ItemsService).load(tx, project, id);
      await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, 'approve');
    });
  };
  const trace = async (id: string) => (await http().get(url(`/${id}/trace`)).set(as(bea.token)).expect(200)).body;
  const told = (userId: string) => asOwner((tx) => tx.notification.findMany({ where: { userId, kind: 'criterion_changed' } }));

  let feature: { id: string; code: string };
  let us: { id: string; code: string };
  let tp: { id: string; code: string };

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
    acme = await createCompany(owner, 'Acme', ['MOB']);
    [project] = acme.projectIds;
    adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
    const person = async (name: string, role: string) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
      return p;
    };
    paula = await person('Paula Owner', 'product_owner');
    bea = await person('Bea Analyst', 'business_analyst');
    quinn = await person('Quinn Tester', 'qa_engineer');

    const res = await http().post('/api/v1/tenant/github/authorize').set(as(adminToken)).send({ installationId: INSTALLATION }).expect(200);
    const state = new URL(res.body.url).searchParams.get('state')!;
    await http().get('/api/v1/github/callback').query({ state, code: `code-${INSTALLATION}` });
    await http().put('/api/v1/tenant/github/repositories').set(as(adminToken)).send({ repositoryIds: [INSTALLATION + 1] }).expect(200);
    await http().put(`/api/v1/projects/${project}/github`).set(as(adminToken)).send({ repositoryId: INSTALLATION + 1 }).expect(200);

    const request1 = await create(paula, 'business_request', 'Mobile account opening');
    await approveQuietly(request1.id);
    const epic = await create(paula, 'epic', 'Digital onboarding', request1.id);
    await approveQuietly(epic.id);
    feature = await create(bea, 'feature', 'Identity check', epic.id);
    await approveQuietly(feature.id);
    us = await create(bea, 'user_story', 'Upload my ID card', feature.id);
    await fill(us.id, story(['A valid card is read', 'An expired card is refused']));
    await approve(us.id);
    tp = await create(quinn, 'test_strategy', 'Identity check tests', feature.id);
    await fill(tp.id, {
      test_cases: [
        { id: 'TC-01', title: 'Valid card', story: us.code, criterion: `${us.code}/AC-1`, kind: 'functional', steps: 'Upload a valid card', expected: 'It is read' },
        { id: 'TC-02', title: 'Expired card', story: us.code, criterion: `${us.code}/AC-2`, kind: 'negative', steps: 'Upload an expired card', expected: 'It is refused' },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('shows on the story which cases check each criterion, and the gaps', async () => {
    const t = await trace(us.id);
    expect(t.testCoverage.map((r: { id: string; text: string; cases: { id: string }[] }) => [r.id, r.text, r.cases.map((c) => c.id)])).toEqual([
      ['AC-1', 'A valid card is read', ['TC-01']],
      ['AC-2', 'An expired card is refused', ['TC-02']],
    ]);
    expect(t.testCoverage[0].cases[0]).toMatchObject({ itemId: tp.id, itemCode: tp.code, toReview: false });
    expect((await trace(tp.id)).casesToReview).toEqual([]);
    expect((await trace(feature.id)).testCoverage).toBeNull();
  });

  it('publishes the approved cases to GitHub as the Feature’s TEST_CASES.md', async () => {
    await approve(tp.id);
    await jobs.runDue();
    const path = `docs/projects/mob/09-test-strategy/${feature.code}/TEST_CASES.md`;
    const file = github.files(REPO, `delivery-platform/${tp.code.toLowerCase()}`).get(path)!;
    expect(file.startsWith(`# Test cases: ${feature.code} Identity check\n`)).toBe(true);
    expect(file).toContain(`- **Acceptance criterion:** ${us.code}/AC-2: An expired card is refused`);
    // F13.3 (US-1306): the strategy document itself goes to the same folder, in the same commit.
    const doc = `docs/projects/mob/09-test-strategy/${tp.code}.md`;
    expect(github.files(REPO, `delivery-platform/${tp.code.toLowerCase()}`).get(doc)).toMatch(new RegExp(`^# ${tp.code} Identity check tests`));
    expect((await http().get(url(`/${tp.id}/github`)).set(as(quinn.token)).expect(200)).body.published).toMatchObject({ path: doc, version: 1 });
  });

  it('tells the strategy’s owner when an approved story version changes a criterion, and marks its cases to review until the strategy is approved again', async () => {
    expect(await told(quinn.userId)).toEqual([]);
    await http().post(url(`/${us.id}/reopen`)).set(as(bea.token)).send({}).expect(201);
    await fill(us.id, story(['A valid card is read', 'An expired or damaged card is refused']));
    await approve(us.id);

    const forQuinn = await told(quinn.userId);
    expect(forQuinn).toHaveLength(1);
    expect(forQuinn[0]).toMatchObject({ itemId: tp.id, actorId: paula.userId });
    expect((await trace(tp.id)).casesToReview).toEqual([{ id: 'TC-02', title: 'Expired card', criterion: `${us.code}/AC-2` }]);
    const onStory = (await trace(us.id)).testCoverage;
    expect(onStory[1]).toMatchObject({ text: 'An expired or damaged card is refused', cases: [expect.objectContaining({ id: 'TC-02', toReview: true })] });
    expect(onStory[0].cases[0].toReview).toBe(false);

    // The strategy is reviewed and approved again: nothing left to review.
    await http().post(url(`/${tp.id}/reopen`)).set(as(quinn.token)).send({}).expect(201);
    await approve(tp.id);
    expect((await trace(tp.id)).casesToReview).toEqual([]);
    expect((await trace(us.id)).testCoverage[1].cases[0].toReview).toBe(false);
  });

  it('says nothing when the new story version leaves the tested criteria as they were', async () => {
    await http().post(url(`/${us.id}/reopen`)).set(as(bea.token)).send({}).expect(201);
    await fill(us.id, story(['A valid card is read', 'An expired or damaged card is refused', 'A new criterion']));
    await approve(us.id);
    expect(await told(quinn.userId)).toHaveLength(1);
  });
});
