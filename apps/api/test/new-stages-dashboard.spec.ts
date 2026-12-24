/**
 * Release 3, F13.2: the dashboard and trace with stages 6 to 9. The
 * navigator, blockers and search count the new stages like the first five
 * (US-1303); the trace runs from business request down to designs,
 * specifications, plans and strategies with their screens, components,
 * tasks and test cases, and flags the criteria and requirements left open
 * (US-1304).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let project: string;
type Person = { userId: string; token: string };
let paula: Person;
let bea: Person;
let tom: Person;
let quinn: Person;

const http = () => request(app.getHttpServer());
const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
const url = (path = '') => `/api/v1/projects/${project}/items${path}`;
const create = async (who: Person, stage: string, title: string, parentId?: string) => {
  const res = await http().post(url()).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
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
const approve = (id: string) =>
  asOwner(async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status IN ('draft', 'in_review')`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });
const dashboard = async () => (await http().get(`/api/v1/projects/${project}/dashboard`).set(as(bea)).expect(200)).body;
const trace = async (id: string) => (await http().get(url(`/${id}/trace`)).set(as(bea)).expect(200)).body;

let request1: { id: string; code: string };
let feature: { id: string; code: string };
let spec: { id: string; code: string };
let story: { id: string; code: string };
let design: { id: string; code: string };
let techSpec: { id: string; code: string };
let plan: { id: string; code: string };
let strategy: { id: string; code: string };

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  [project] = acme.projectIds;
  const person = async (name: string, roles: string[]) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], roles);
    return p;
  };
  paula = await person('Paula Owner', ['product_owner']);
  bea = await person('Bea Analyst', ['business_analyst']);
  tom = await person('Tom Lead', ['tech_lead']);
  quinn = await person('Quinn Tester', ['qa_engineer']);
  const una = await person('Una Designer', ['ux_designer']);

  request1 = await create(paula, 'business_request', 'Mobile account opening');
  await approve(request1.id);
  const epic = await create(paula, 'epic', 'Digital onboarding', request1.id);
  await approve(epic.id);
  feature = await create(bea, 'feature', 'Identity check', epic.id);
  await approve(feature.id);
  spec = await create(bea, 'functional_spec', 'Identity check spec', feature.id);
  await fill(spec.id, { requirements: [{ id: 'FR-01', text: 'Scan the ID card' }, { id: 'FR-02', text: 'Keep the result' }] });
  await approve(spec.id);
  story = await create(bea, 'user_story', 'Upload my ID card', feature.id);
  await fill(story.id, { acceptance_criteria: [{ text: 'A valid card is read' }, { text: 'An expired card is refused' }] });
  await approve(story.id);
  design = await create(una, 'ux_ui_design', 'Identity check screens', feature.id);
  await fill(design.id, { screens: [{ id: 'SCR-01', screen: 'Scan', stories: [story.code] }] });
  techSpec = await create(tom, 'technical_spec', 'ID check service', feature.id);
  await fill(techSpec.id, { components: [{ id: 'CMP-01', component: 'ID service', requirements: [`${spec.code}/FR-01`] }] });
  await approve(techSpec.id);
  plan = await create(tom, 'development_preparation', 'Plan for the ID upload', story.id);
  await fill(plan.id, { tasks: [{ id: 'TSK-01', task: 'Screen' }, { id: 'TSK-02', task: 'API' }, { id: 'TSK-03', task: 'Tests' }] });
  strategy = await create(quinn, 'test_strategy', 'Identity check tests', feature.id);
  await fill(strategy.id, { test_cases: [{ id: 'TC-01', title: 'Valid card', story: story.code, criterion: `${story.code}/AC-1` }] });
  await http().put(url(`/${plan.id}/blocked`)).set(as(tom)).send({ reason: 'Waiting for the provider sandbox' }).expect(200);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('the dashboard counts stages 6 to 9 like the first five (US-1303)', () => {
  it('shows each new stage’s progress and blockers in the navigator', async () => {
    const d = await dashboard();
    const stage = (key: string) => d.navigator.find((s: { stage: string }) => s.stage === key);
    expect(stage('ux_ui_design')).toMatchObject({ number: 6, later: false, total: 1, approved: 0, blocked: 0 });
    expect(stage('technical_spec')).toMatchObject({ number: 7, total: 1, approved: 1, done: true });
    expect(stage('development_preparation')).toMatchObject({ number: 8, total: 1, blocked: 1, done: false });
    expect(stage('test_strategy')).toMatchObject({ number: 9, total: 1, byStatus: expect.objectContaining({ draft: 1 }) });
    expect(d.blocked.map((b: { code: string; reason: string }) => [b.code, b.reason])).toEqual([[plan.code, 'Waiting for the provider sandbox']]);
  });

  it('finds new-stage items by stage in search', async () => {
    const res = await http().get('/api/v1/items/search').query({ stage: 'test_strategy' }).set(as(bea)).expect(200);
    expect(JSON.stringify(res.body)).toContain(strategy.code);
    expect(JSON.stringify(res.body)).not.toContain(plan.code);
  });

  it('counts the acceptance criteria no test case checks and the requirements no component covers', async () => {
    const d = await dashboard();
    expect(d.totals).toMatchObject({ criteriaWithoutCase: 1, requirementsWithoutComponent: 1 });
    expect(d.criteriaWithoutCase).toEqual([{ story: expect.objectContaining({ id: story.id, code: story.code }), ref: `${story.code}/AC-2`, text: 'An expired card is refused' }]);
    expect(d.requirementsWithoutComponent).toEqual([{ spec: expect.objectContaining({ id: spec.id }), ref: `${spec.code}/FR-02`, text: 'Keep the result' }]);
  });
});

describe('the trace runs down to screens, components, tasks and test cases (US-1304)', () => {
  type Tree = { code: string; parts?: { kind: string; count: number }; children: Tree[] };
  const flat = (t: Tree[]): Tree[] => t.flatMap((n) => [n, ...flat(n.children)]);

  it('from the business request down, with the parts of each new-stage item', async () => {
    const down = flat((await trace(request1.id)).down);
    const parts = Object.fromEntries(down.filter((n) => n.parts).map((n) => [n.code, n.parts]));
    expect(parts).toEqual({
      [design.code]: { kind: 'screens', count: 1 },
      [techSpec.code]: { kind: 'components', count: 1 },
      [plan.code]: { kind: 'tasks', count: 3 },
      [strategy.code]: { kind: 'test_cases', count: 1 },
    });
  });

  it('and back up from a development plan to the business request', async () => {
    const up = flat((await trace(plan.id)).up).map((n) => n.code);
    expect(up).toEqual([story.code, feature.code, expect.stringMatching(/^EP-/), request1.code]);
  });

  it('flags on the Feature the criteria and requirements left open', async () => {
    const t = await trace(feature.id);
    expect(t.criteriaWithoutCase).toEqual([{ storyId: story.id, storyCode: story.code, featureId: feature.id, ref: `${story.code}/AC-2`, text: 'An expired card is refused' }]);
    expect(t.requirementsWithoutComponent).toEqual([{ specId: spec.id, specCode: spec.code, ref: `${spec.code}/FR-02`, text: 'Keep the result' }]);
    expect((await trace(story.id)).criteriaWithoutCase).toBeNull();

    await fill(strategy.id, {
      test_cases: [
        { id: 'TC-01', title: 'Valid card', story: story.code, criterion: `${story.code}/AC-1` },
        { id: 'TC-02', title: 'Expired card', story: story.code, criterion: `${story.code}/AC-2` },
      ],
    });
    expect((await trace(feature.id)).criteriaWithoutCase).toEqual([]);
    expect((await dashboard()).totals.criteriaWithoutCase).toBe(0);
  });
});
