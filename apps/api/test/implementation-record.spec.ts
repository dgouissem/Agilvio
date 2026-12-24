/**
 * Release 4, F14.1: the implementation record form (US-1401 to US-1404):
 * started from an approved development plan by a Developer or Tech Lead,
 * pull requests offered from the release 2 code links of the story, the plan
 * or the record, changes against the technical specification's components,
 * and the checks on Submit.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { latestForm } from '../src/forms/registry.js';
import { validateFormData } from '../src/forms/validate.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const form = latestForm('implementation')!;
const DONE = ['code_reviewed', 'unit_tests_pass', 'acceptance_met'];
const PR1 = 'https://github.com/acme-bank/mobile-app/pull/41';
const PR2 = 'https://github.com/acme-bank/mobile-app/pull/42';

describe('the implementation record form (US-1401, US-1403)', () => {
  it('is stage 10, code IM, and keeps only known Done items and impacts', () => {
    expect(form).toMatchObject({ key: 'implementation', codePrefix: 'IM', version: 1 });
    const vctx = {
      members: new Set<string>(),
      files: new Set<string>(),
      tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: DONE, environments: [], go_live_checklist: [] },
      linkable: { development_preparation: new Set<string>() },
    };
    const ok = validateFormData(form, { definition_of_done: ['code_reviewed'], known_issues: [{ issue: 'Slow on big photos', impact: 'low' }] }, vctx);
    expect(ok.errors).toEqual([]);
    const wrong = validateFormData(form, { definition_of_done: ['nope'], known_issues: [{ issue: 'x', impact: 'huge' }] }, vctx);
    expect(wrong.errors.map((e) => e.field).sort()).toEqual(['definition_of_done', 'known_issues.0.impact']);
  });
});

describe('checks of the implementation record (US-1404)', () => {
  const good = {
    plan: 'plan-1',
    pull_requests: [{ pull_request: PR1 }, { pull_request: PR2, note: 'Follow-up' }],
    summary: 'Customers can upload a photo of their ID card.',
    open_tasks: [{ task: 'TSK-03', reason: 'Moved to the next story' }],
    deviations: [{ component: 'TS-0001/CMP-02', change: 'Compressed on the phone', reason: 'Faster' }],
    tests_added: 'Unit tests for the upload endpoint.',
    definition_of_done: ['code_reviewed', 'unit_tests_pass'],
    dod_exceptions: [{ item: 'acceptance_met', reason: 'Checked by QA in stage 11' }],
  };
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map([['plan-1', 'approved']]),
    tenantLists: { definition_of_done: DONE },
    options: {
      '@plan_pull_requests': [PR1, PR2],
      '@plan_merged_pull_requests': [PR1],
      '@plan_merged_pull_requests_ci_not_passed': [],
      '@plan_open_tasks': ['TSK-03'],
      '@plan_tech_components': ['TS-0001/CMP-01', 'TS-0001/CMP-02'],
    },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);

  it('passes a complete record', () => {
    expect(ids(base(good))).toEqual([]);
  });

  it('stops Submit while no pull request in the list is merged, or one is no longer linked', () => {
    expect(ids(base({ ...good, pull_requests: [{ pull_request: PR2 }] }))).toEqual(['error:no_merged_pull_request']);
    expect(ids(base(good, { options: { ...base(good).options, '@plan_pull_requests': [PR1] } }))).toEqual(['error:pull_request_unlinked']);
    expect(ids(base({ ...good, pull_requests: [] }))).toEqual(['error:required', 'error:no_merged_pull_request']);
  });

  it('stops Submit for a task not done on the board without a reason', () => {
    expect(ids(base({ ...good, open_tasks: [] }))).toEqual(['error:task_not_done']);
    expect(ids(base({ ...good, open_tasks: [{ task: 'TSK-03', reason: ' ' }] }))).toEqual(['error:task_reason_missing']);
    // Once the board says done, nothing is left to explain.
    expect(ids(base({ ...good, open_tasks: [] }, { options: { ...base(good).options, '@plan_open_tasks': [] } }))).toEqual([]);
  });

  it('stops Submit for an unticked Done item with no reason, or an unapproved plan', () => {
    expect(ids(base({ ...good, dod_exceptions: [] }))).toEqual(['error:done_unexplained']);
    expect(ids(base(good, { linkedStatus: new Map([['plan-1', 'draft']]) }))).toEqual(['error:plan_not_approved']);
  });

  it('warns when a listed merged pull request’s CI failed or is unknown (US-1405)', () => {
    expect(ids(base(good, { options: { ...base(good).options, '@plan_merged_pull_requests_ci_not_passed': [PR1] } }))).toEqual(['warning:ci_not_passed']);
    // A merged pull request that is not listed doesn't count.
    expect(ids(base(good, { options: { ...base(good).options, '@plan_merged_pull_requests_ci_not_passed': ['https://github.com/acme-bank/mobile-app/pull/9'] } }))).toEqual([]);
  });

  it('warns on a change that names no component, and stops one on a component the specification lost', () => {
    expect(ids(base({ ...good, deviations: [{ change: 'Different cache', reason: 'Cheaper' }] }))).toEqual(['warning:deviation_without_component']);
    expect(ids(base({ ...good, deviations: [{ component: 'TS-0001/CMP-09', change: 'x', reason: 'y' }] }))).toEqual(['error:component_not_in_spec']);
  });
});

describe('an implementation record through the API (US-1401, US-1402)', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let bea: Person;
  let tom: Person; // Tech Lead
  let dev: Person; // Developer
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
  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return fn(tx);
    });
  const approve = (id: string) =>
    asOwner(async (tx) => {
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });
  const pull = (itemId: string, number: number, state: string, title: string) => ({
    tenantId: acme.tenantId,
    projectId: project,
    itemId,
    repositoryId: 7n,
    repositoryFullName: 'acme-bank/mobile-app',
    kind: 'pull',
    branch: `feature/x-${number}`,
    number,
    title,
    url: `https://github.com/acme-bank/mobile-app/pull/${number}`,
    state,
    source: 'auto',
  });

  let story: { id: string; code: string };
  let techSpec: { id: string; code: string };
  let plan: { id: string; code: string };
  let record: string;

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
    tom = await person('Tom Lead', 'tech_lead');
    dev = await person('Dana Dev', 'developer');
    quinn = await person('Quinn QA', 'qa_engineer');
    const request1 = (await create(paula, 'business_request', 'Mobile account opening')).body.id;
    await approve(request1);
    const epic = (await create(paula, 'epic', 'Digital onboarding', request1)).body.id;
    await approve(epic);
    const feature = (await create(bea, 'feature', 'Identity check', epic)).body.id;
    await approve(feature);
    const spec = (await create(bea, 'functional_spec', 'Identity check spec', feature)).body;
    await save(bea, spec.id, { requirements: [{ text: 'Scan the ID card' }] }).then((r) => expect(r.status).toBe(200));
    await approve(spec.id);
    story = (await create(bea, 'user_story', 'Upload my ID card', feature)).body;
    await approve(story.id);
    techSpec = (await create(tom, 'technical_spec', 'ID check service', feature)).body;
    await save(tom, techSpec.id, { components: [{ component: 'Upload screen', requirements: [`${spec.code}/FR-01`] }] }).then((r) => expect(r.status).toBe(200));
    await approve(techSpec.id);
    plan = (await create(tom, 'development_preparation', 'Plan for the ID upload', story.id)).body;
    await save(tom, plan.id, {
      approach: 'Add an upload screen.',
      tasks: [
        { task: 'Upload screen', kind: 'development', component: `${techSpec.code}/CMP-01`, estimate: 8 },
        { task: 'Docs', kind: 'documentation', component: `${techSpec.code}/CMP-01`, estimate: 2 },
      ],
      definition_of_done: ['code_reviewed', 'unit_tests_pass', 'acceptance_met', 'deployed_test'],
      dod_exceptions: [{ item: 'docs_updated', reason: 'No user-facing change' }],
    }).then((r) => expect(r.status).toBe(200));
    await asOwner(async (tx) => {
      await tx.codeLink.createMany({
        data: [pull(story.id, 41, 'merged', 'Upload screen'), pull(plan.id, 42, 'open', 'Upload limits'), pull(story.id, 40, 'closed', 'First try')],
      });
      const sent = { tenantId: acme.tenantId, projectId: project, planId: plan.id, url: 'https://dev.azure.com/x', externalProject: 'Mobile', sentVersion: 1, sentAt: new Date() };
      await tx.toolTask.createMany({
        data: [
          { ...sent, system: 'azure_devops', taskKey: 'TSK-01', title: 'Upload screen', ticketId: '501', boardState: 'Closed' },
          { ...sent, system: 'azure_devops', taskKey: 'TSK-02', title: 'Docs', ticketId: '502', boardState: 'Active', boardRemainingWork: 2 },
        ],
      });
    });
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('offers the start only on an approved plan, to Developers and Tech Leads', async () => {
    const startable = async (who: Person) => (await http().get(url(`/${plan.id}`)).set(as(who)).expect(200)).body.startable;
    expect(await startable(dev)).not.toContain('implementation');
    await approve(plan.id);
    expect(await startable(dev)).toContain('implementation');
    expect(await startable(tom)).toContain('implementation');
    expect(await startable(quinn)).not.toContain('implementation');
    const page = (await http().get(`/api/v1/projects/${project}`).set(as(dev)).expect(200)).body;
    expect(page.permissions.stages.implementation).toContain('create');
  });

  it('starts from the plan with its branch, Done items and the pull requests not closed', async () => {
    const res = await create(dev, 'implementation', 'ID upload built', plan.id);
    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^IM-\d{4}$/);
    record = res.body.id;
    const detail = (await http().get(url(`/${record}`)).set(as(dev)).expect(200)).body;
    expect(detail.version.data).toMatchObject({
      plan: plan.id,
      branch: `feature/${story.code}-upload-my-id-card`,
      definition_of_done: ['code_reviewed', 'unit_tests_pass', 'acceptance_met', 'deployed_test'],
      dod_exceptions: [{ item: 'docs_updated', reason: 'No user-facing change' }],
      pull_requests: [{ pull_request: PR1 }, { pull_request: PR2 }],
    });
    expect(detail.canEdit).toBe(true);
    expect(detail.options['@plan_pull_requests']).toEqual([
      { value: 'https://github.com/acme-bank/mobile-app/pull/40', label: 'acme-bank/mobile-app#40 First try (closed)' },
      { value: PR1, label: 'acme-bank/mobile-app#41 Upload screen (merged, CI unknown)' },
      { value: PR2, label: 'acme-bank/mobile-app#42 Upload limits (open, CI unknown)' },
    ]);
    expect(detail.options['@plan_open_tasks']).toEqual([{ value: 'TSK-02', label: 'TSK-02 Docs (Active)' }]);
    expect(detail.options['@plan_tech_components']).toEqual([{ value: `${techSpec.code}/CMP-01`, label: `${techSpec.code} CMP-01: Upload screen` }]);
  });

  it('offers a pull request linked to the record itself (by hand or by the scan)', async () => {
    await asOwner((tx) => tx.codeLink.create({ data: { ...pull(record, 43, 'merged', 'Fix rotation'), source: 'manual' } }));
    const options = (await http().get(url(`/${record}/options`)).set(as(dev)).expect(200)).body;
    expect(options['@plan_pull_requests'].map((o: { value: string }) => o.value)).toContain('https://github.com/acme-bank/mobile-app/pull/43');
  });

  it('runs the checks on Submit against GitHub and the board', async () => {
    await save(dev, record, { summary: 'Customers can upload a photo of their ID card.', tests_added: 'Unit tests.', pull_requests: [{ pull_request: PR2 }] }).then((r) =>
      expect(r.status).toBe(200),
    );
    const check = (await http().post(url(`/${record}/check`)).set(as(dev)).expect(201)).body;
    expect(check.errors).toEqual([
      { check: 'no_merged_pull_request', field: 'pull_requests' },
      { check: 'task_not_done', field: 'open_tasks' },
    ]);
    await save(dev, record, { pull_requests: [{ pull_request: PR1 }, { pull_request: PR2 }], open_tasks: [{ task: 'TSK-02', reason: 'Docs follow in US-0051' }] }).then((r) =>
      expect(r.status).toBe(200),
    );
    // US-1405: the merged pull request's CI is not read yet.
    expect((await http().post(url(`/${record}/check`)).set(as(dev)).expect(201)).body).toMatchObject({ errors: [], warnings: [{ check: 'ci_not_passed', field: 'pull_requests' }] });
    await asOwner((tx) => tx.codeLink.updateMany({ where: { url: PR1 }, data: { ciState: 'passed', ciSha: 'abc', ciCheckedAt: new Date() } }));
    expect((await http().post(url(`/${record}/check`)).set(as(dev)).expect(201)).body).toMatchObject({ errors: [], warnings: [] });
  });

  it('shows the plan’s tasks as the board has them (US-1406)', async () => {
    const ado = (await http().get(url(`/${record}/ticket`)).set(as(tom)).expect(200)).body;
    expect(ado.tasksPlan).toEqual({ id: plan.id, code: plan.code });
    expect(ado.tasks.map((t: { taskKey: string; boardState: string; boardRemainingWork: number | null }) => [t.taskKey, t.boardState, t.boardRemainingWork])).toEqual([
      ['TSK-01', 'Closed', null],
      ['TSK-02', 'Active', 2],
    ]);
  });

  it('shows on the story whether it is implemented, with the pull requests and their CI (US-1407)', async () => {
    const trace = (await http().get(url(`/${story.id}/trace`)).set(as(paula)).expect(200)).body;
    expect(trace.implementations).toEqual([
      {
        id: record,
        code: expect.stringMatching(/^IM-/),
        title: 'ID upload built',
        status: 'draft',
        plan: { id: plan.id, code: plan.code },
        pullRequests: [
          { url: PR1, repository: 'acme-bank/mobile-app', number: 41, title: 'Upload screen', state: 'merged', ci: 'passed' },
          { url: PR2, repository: 'acme-bank/mobile-app', number: 42, title: 'Upload limits', state: 'open', ci: null },
        ],
      },
    ]);
    await approve(record);
    expect((await http().get(url(`/${story.id}/trace`)).set(as(paula)).expect(200)).body.implementations[0].status).toBe('approved');
    // Other stages have none.
    expect((await http().get(url(`/${plan.id}/trace`)).set(as(paula)).expect(200)).body.implementations).toBeNull();
  });

  it('lets a QA Engineer read it but not change it', async () => {
    const detail = (await http().get(url(`/${record}`)).set(as(quinn)).expect(200)).body;
    expect(detail.canEdit).toBe(false);
    expect((await save(quinn, record, { summary: 'No' })).status).toBe(403);
  });
});
