/**
 * Release 3, F12.1: the test strategy and cases form (US-1201 to US-1204):
 * started from an approved Feature, test cases TC-01 on the acceptance
 * criteria of its approved stories, the checks on Submit, and copying cases
 * from another Feature's strategy.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { criteriaOf } from '../src/forms/derived-options.js';
import { latestForm } from '../src/forms/registry.js';
import { validateFormData } from '../src/forms/validate.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const form = latestForm('test_strategy')!;
const vctx = {
  members: new Set<string>(),
  files: new Set<string>(),
  tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: [], environments: ['dev', 'test'], go_live_checklist: [] },
  linkable: { feature: new Set<string>() },
};

describe('the test strategy form (US-1202)', () => {
  it('numbers test cases TC-01, keeps the numbers and takes only known levels, kinds and environments', () => {
    const result = validateFormData(
      form,
      {
        levels: ['unit', 'end_to_end'],
        environments: ['test'],
        test_cases: [
          { id: 'TC-04', title: 'Valid card', story: 'US-0001', criterion: 'US-0001/AC-1', kind: 'functional', steps: 'Upload', expected: 'Accepted', priority: '2', automate: true },
          { title: 'Expired card', kind: 'negative' },
        ],
      },
      vctx,
    );
    expect(result.errors).toEqual([]);
    expect((result.data.test_cases as { id: string }[]).map((t) => t.id)).toEqual(['TC-04', 'TC-05']);
    const wrong = validateFormData(form, { levels: ['smoke'], environments: ['prod'], test_cases: [{ title: 'x', kind: 'happy' }] }, vctx);
    expect(wrong.errors.map((e) => e.field).sort()).toEqual(['environments', 'levels', 'test_cases.0.kind']);
  });

  it('reads a criterion as Given / When / Then, or as its free text', () => {
    expect(criteriaOf({ acceptance_criteria: [{ given: 'a card', when: 'I upload it', then: 'it is read' }, { text: 'Works offline' }] })).toEqual([
      'a card / I upload it / it is read',
      'Works offline',
    ]);
  });
});

describe('checks of the test strategy (US-1203)', () => {
  const criteria = ['US-0001/AC-1', 'US-0001/AC-2', 'US-0002/AC-1'];
  const kase = (story: string, criterion: string, kind = 'functional') => ({ title: criterion, story, criterion, kind, steps: 'Do it', expected: 'It works' });
  const good = {
    feature: 'feature-1',
    objectives: 'Prove the ID check works.',
    levels: ['unit'],
    environments: ['test'],
    test_data: 'Made-up cards only.',
    entry_criteria: 'Build deployed.',
    exit_criteria: 'All cases pass.',
    test_cases: [kase('US-0001', 'US-0001/AC-1'), kase('US-0001', 'US-0001/AC-2', 'negative'), kase('US-0002', 'US-0002/AC-1', 'negative')],
    non_functional: [{ measure: 'TS-0001: Upload time', target: '2 s', how: 'Load test' }],
  };
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map([['feature-1', 'approved']]),
    tenantLists: { environments: ['dev', 'test'] },
    options: {
      '@feature_stories': ['US-0001', 'US-0002'],
      '@feature_story_criteria': criteria,
      '@feature_performance_targets': ['TS-0001: Upload time'],
    },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);

  it('passes a strategy that covers every criterion', () => {
    expect(ids(base(good))).toEqual([]);
  });

  it('stops Submit when a criterion has no test case', () => {
    expect(ids(base({ ...good, test_cases: good.test_cases.slice(0, 2) }))).toEqual(['error:criterion_without_case']);
  });

  it('stops Submit for a case without steps or expected result', () => {
    expect(ids(base({ ...good, test_cases: [...good.test_cases, { ...kase('US-0001', 'US-0001/AC-1'), steps: ' ' }] }))).toEqual(['error:case_incomplete']);
    expect(ids(base({ ...good, test_cases: [...good.test_cases, { ...kase('US-0001', 'US-0001/AC-1'), expected: undefined }] }))).toEqual(['error:case_incomplete']);
  });

  it('stops Submit for a criterion that is gone or belongs to another story', () => {
    expect(ids(base({ ...good, test_cases: [...good.test_cases, kase('US-0001', 'US-0001/AC-9')] }))).toEqual(['error:criterion_not_offered']);
    expect(ids(base({ ...good, test_cases: [...good.test_cases, kase('US-0002', 'US-0001/AC-1')] }))).toEqual(['error:criterion_other_story']);
  });

  it('stops Submit while the Feature is not approved or has no approved story with criteria', () => {
    expect(ids(base(good, { linkedStatus: new Map([['feature-1', 'draft']]) }))).toEqual(['error:feature_not_approved']);
    const none = ids(base(good, { options: { '@feature_stories': [], '@feature_story_criteria': [], '@feature_performance_targets': [] } }));
    expect(none).toContain('error:no_approved_story');
  });

  it('warns when negative cases cover fewer than half the stories, or a performance target is not tested', () => {
    const fewNegative = good.test_cases.map((c) => ({ ...c, kind: 'functional' }));
    expect(ids(base({ ...good, test_cases: fewNegative }))).toEqual(['warning:few_negative_cases']);
    // One story of two is half: enough.
    expect(ids(base({ ...good, test_cases: [good.test_cases[0], good.test_cases[1], kase('US-0002', 'US-0002/AC-1')] }))).toEqual([]);
    expect(ids(base({ ...good, non_functional: [] }))).toEqual(['warning:target_untested']);
  });
});

const owner = ownerPrisma();

describe('test strategies in a project (US-1201, US-1202, US-1204)', () => {
  type Person = Awaited<ReturnType<typeof createPerson>>;
  let app: INestApplication;
  let acme: Company;
  let project: string;
  let paula: Person;
  let bea: Person;
  let quinn: Person; // QA Engineer

  const http = () => request(app.getHttpServer());
  const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
  const url = (path = '') => `/api/v1/projects/${project}/items${path}`;
  const create = (who: Person, stage: string, title: string, parentId?: string) =>
    http().post(url()).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  const save = async (who: Person, id: string, data: Record<string, unknown>) => {
    const detail = (await http().get(url(`/${id}`)).set(as(who)).expect(200)).body;
    return http()
      .put(url(`/${id}/draft`))
      .set(as(who))
      .send({ revision: detail.version.revision, title: detail.item.title, ownerId: detail.item.ownerId, contentLanguage: 'en', data: { ...detail.version.data, ...data } });
  };
  const approve = (id: string) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });

  let epic: string;
  let feature: string;
  let story: { id: string; code: string };
  let strategy: string;

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys);
    acme = await createCompany(owner, 'Acme', ['MOB']);
    [project] = acme.projectIds;
    const person = async (name: string, role: string) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
      return p;
    };
    paula = await person('Paula Owner', 'product_owner');
    bea = await person('Bea Analyst', 'business_analyst');
    quinn = await person('Quinn Tester', 'qa_engineer');
    const request1 = (await create(paula, 'business_request', 'Mobile account opening')).body.id;
    await approve(request1);
    epic = (await create(paula, 'epic', 'Digital onboarding', request1)).body.id;
    await approve(epic);
    feature = (await create(bea, 'feature', 'Identity check', epic)).body.id;
    story = (await create(bea, 'user_story', 'Upload my ID card', feature)).body;
    await save(bea, story.id, {
      acceptance_criteria: [{ given: 'a valid card', when: 'I upload it', then: 'it is read' }, { text: 'An expired card is refused' }],
    }).then((r) => expect(r.status).toBe(200));
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('offers the start only once the Feature is approved, to QA Engineers', async () => {
    const startable = async (who: Person) => (await http().get(url(`/${feature}`)).set(as(who)).expect(200)).body.startable;
    expect(await startable(quinn)).not.toContain('test_strategy');
    await approve(feature);
    expect(await startable(quinn)).toContain('test_strategy');
    expect(await startable(bea)).not.toContain('test_strategy');
  });

  it('starts from the Feature and offers the criteria of its approved stories only', async () => {
    const res = await create(quinn, 'test_strategy', 'Identity check tests', feature);
    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^TP-\d{4}$/);
    strategy = res.body.id;
    const detail = (await http().get(url(`/${strategy}`)).set(as(quinn)).expect(200)).body;
    expect(detail.version.data).toMatchObject({ feature });
    const options = async () => (await http().get(url(`/${strategy}/options`)).set(as(quinn)).expect(200)).body;
    expect((await options())['@feature_story_criteria']).toEqual([]);
    await approve(story.id);
    expect((await options())['@feature_story_criteria']).toEqual([
      { value: `${story.code}/AC-1`, label: `${story.code} AC-1: a valid card / I upload it / it is read` },
      { value: `${story.code}/AC-2`, label: `${story.code} AC-2: An expired card is refused` },
    ]);
  });

  it('runs the checks on Submit against the approved story', async () => {
    await save(quinn, strategy, {
      objectives: 'Prove the ID check works.',
      levels: ['unit'],
      test_data: 'Made-up cards only.',
      entry_criteria: 'Build deployed.',
      exit_criteria: 'All cases pass.',
      test_cases: [{ title: 'Valid card', story: story.code, criterion: `${story.code}/AC-1`, kind: 'functional', steps: 'Upload', expected: '' }],
    }).then((r) => expect(r.status).toBe(200));
    const check = (await http().post(url(`/${strategy}/check`)).set(as(quinn)).expect(201)).body;
    expect(check.errors).toEqual(
      expect.arrayContaining([
        { check: 'required', field: 'environments' },
        { check: 'criterion_without_case', field: 'test_cases' },
        { check: 'case_incomplete', field: 'test_cases' },
      ]),
    );
    expect(check.warnings).toContainEqual({ check: 'few_negative_cases', field: 'test_cases' });
  });

  it('offers the cases of the project’s other strategies to copy, without their number or links', async () => {
    const otherFeature = (await create(bea, 'feature', 'Address check', epic)).body.id;
    await approve(otherFeature);
    const other = (await create(quinn, 'test_strategy', 'Address check tests', otherFeature)).body;
    const copyable = async (id: string) => (await http().get(url(`/${id}/copyable-test-cases`)).set(as(quinn)).expect(200)).body;
    const fromOther = await copyable(other.id);
    expect(fromOther).toEqual([
      { id: strategy, code: expect.stringMatching(/^TP-/), title: 'Identity check tests', cases: [{ title: 'Valid card', kind: 'functional', steps: 'Upload' }] },
    ]);
    // The other strategy has no cases yet, so it offers nothing back.
    expect(await copyable(strategy)).toEqual([]);
    // Only for test strategies.
    await http().get(url(`/${feature}/copyable-test-cases`)).set(as(quinn)).expect(409);
  });
});
