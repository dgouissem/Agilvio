/**
 * Release 3, F11.1: the development plan form (US-1101 to US-1104): started
 * from an approved user story whose Feature has an approved technical
 * specification, tasks TSK-01 on its components with estimates, the
 * company's Definition of Done and branch name pattern, and the checks on Submit.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { branchRegex, suggestBranch, validBranchPattern } from '../src/forms/branch-pattern.js';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { latestForm } from '../src/forms/registry.js';
import { validateFormData } from '../src/forms/validate.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const form = latestForm('development_preparation')!;
const DONE = ['code_reviewed', 'unit_tests_pass', 'acceptance_met'];
const vctx = {
  members: new Set<string>(),
  files: new Set<string>(),
  tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: DONE, environments: ['dev', 'test'], go_live_checklist: [] },
  linkable: { user_story: new Set<string>() },
};

describe('the development plan form (US-1102)', () => {
  it('numbers tasks TSK-01, keeps the numbers and takes only known kinds and environments', () => {
    const result = validateFormData(
      form,
      {
        tasks: [
          { id: 'TSK-03', task: 'Upload screen', kind: 'development', component: 'TS-0001/CMP-01', estimate: 12 },
          { task: 'API tests', kind: 'test', estimate: 6 },
        ],
        environments: ['dev'],
        definition_of_done: ['code_reviewed'],
        dod_exceptions: [{ item: 'acceptance_met', reason: 'Checked by the PO later' }],
      },
      vctx,
    );
    expect(result.errors).toEqual([]);
    expect((result.data.tasks as { id: string }[]).map((t) => t.id)).toEqual(['TSK-03', 'TSK-04']);
    const wrong = validateFormData(form, { tasks: [{ task: 'x', kind: 'coffee' }], environments: ['prod'], definition_of_done: ['nope'] }, vctx);
    expect(wrong.errors.map((e) => e.field).sort()).toEqual(['definition_of_done', 'environments', 'tasks.0.kind']);
  });

  it('says how many hours the tasks add up to on screen', () => {
    const tasks = form.fields.find((f) => f.key === 'tasks');
    expect(tasks).toMatchObject({ type: 'repeatable', total: 'estimate' });
  });
});

describe('checks of the development plan (US-1104)', () => {
  const good = {
    story: 'story-1',
    approach: 'Add an upload screen.',
    branch: 'feature/US-0042-upload-id',
    tasks: [
      { id: 'TSK-01', task: 'Upload screen', kind: 'development', component: 'TS-0001/CMP-01', estimate: 12 },
      { id: 'TSK-02', task: 'Store result', kind: 'development', component: 'TS-0001/CMP-02', estimate: 40 },
    ],
    definition_of_done: ['code_reviewed', 'unit_tests_pass'],
    dod_exceptions: [{ item: 'acceptance_met', reason: 'The PO checks it in the review' }],
  };
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map([['story-1', 'approved']]),
    tenantLists: { definition_of_done: DONE },
    options: { '@story_tech_components': ['TS-0001/CMP-01', 'TS-0001/CMP-02'] },
    patterns: { branch: branchRegex('feature/{code}-*', 'US-0042')! },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);

  it('passes a complete plan', () => {
    expect(ids(base(good))).toEqual([]);
  });

  it('stops Submit for a task without an estimate or over 40 hours', () => {
    expect(ids(base({ ...good, tasks: [...good.tasks, { task: 'Docs', kind: 'documentation', component: 'TS-0001/CMP-01' }] }))).toEqual(['error:task_estimate']);
    expect(ids(base({ ...good, tasks: [{ ...good.tasks[0], estimate: 41 }, good.tasks[1]] }))).toEqual(['error:task_estimate']);
  });

  it('stops Submit for an unticked Done item with no reason; a reason or a tick is enough', () => {
    expect(ids(base({ ...good, dod_exceptions: [] }))).toEqual(['error:done_unexplained']);
    expect(ids(base({ ...good, dod_exceptions: [{ item: 'acceptance_met', reason: '  ' }] }))).toEqual(['error:done_unexplained']);
    expect(ids(base({ ...good, definition_of_done: DONE, dod_exceptions: [] }))).toEqual([]);
  });

  it('stops Submit without an approved technical specification, or on a component it no longer has', () => {
    expect(ids(base(good, { options: { '@story_tech_components': [] } }))).toContain('error:tech_spec_not_approved');
    expect(ids(base(good, { options: { '@story_tech_components': ['TS-0001/CMP-01'] } }))).toEqual(['error:component_not_in_spec']);
    expect(ids(base(good, { linkedStatus: new Map([['story-1', 'draft']]) }))).toEqual(['error:story_not_approved']);
  });

  it('warns when a component has no task or the branch breaks the pattern', () => {
    expect(ids(base({ ...good, tasks: [good.tasks[0]] }))).toEqual(['warning:component_without_task']);
    expect(ids(base({ ...good, branch: 'my-branch' }))).toEqual(['warning:branch_pattern']);
    // Another story's code breaks it too.
    expect(ids(base({ ...good, branch: 'feature/US-0041-upload-id' }))).toEqual(['warning:branch_pattern']);
  });
});

describe('the branch name pattern (US-1103)', () => {
  it('takes letters, digits, / _ . - and the parts {code} and *', () => {
    expect(validBranchPattern('feature/{code}-*')).toBe(true);
    expect(validBranchPattern('{code}')).toBe(true);
    expect(validBranchPattern('feature/(a+)+$')).toBe(false);
    expect(validBranchPattern('feature/{name}')).toBe(false);
    expect(validBranchPattern('')).toBe(false);
    expect(validBranchPattern('a'.repeat(101))).toBe(false);
  });

  it('matches whole names only, with lowercase words for *', () => {
    const regex = branchRegex('feature/{code}-*', 'US-0042')!;
    expect(regex.test('feature/US-0042-upload-id')).toBe(true);
    expect(regex.test('feature/US-0042-Upload')).toBe(false);
    expect(regex.test('xfeature/US-0042-upload')).toBe(false);
    expect(regex.test('feature/US-0042-upload/extra')).toBe(false);
    expect(branchRegex('release.{code}', 'US-1')!.test('releaseXUS-1')).toBe(false);
  });

  it('suggests a name from the story code and title', () => {
    expect(suggestBranch('feature/{code}-*', 'US-0042', 'Upload my ID card (front & back)')).toBe('feature/US-0042-upload-my-id-card-front-back');
    expect(suggestBranch('feature/{code}-*', 'US-0042', 'Pièce d’identité')).toBe('feature/US-0042-piece-d-identite');
    expect(suggestBranch('feature/{code}-*', 'US-0042', '!!!')).toBe('feature/US-0042-work');
  });
});

describe('a development plan through the API (US-1101, US-1103)', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  let admin: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let bea: Person;
  let tom: Person; // Tech Lead

  const http = () => request(app.getHttpServer());
  const as = (p: Person | string) => ({ Authorization: `Bearer ${typeof p === 'string' ? p : p.token}`, 'X-Tenant-Id': acme.tenantId });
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

  let story: { id: string; code: string };
  let techSpec: { id: string; code: string };
  let plan: string;

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys);
    acme = await createCompany(owner, 'Acme', ['MOB']);
    [project] = acme.projectIds;
    admin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
    const person = async (name: string, role: string) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
      return p;
    };
    paula = await person('Paula Owner', 'product_owner');
    bea = await person('Bea Analyst', 'business_analyst');
    tom = await person('Tom Lead', 'tech_lead');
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
    techSpec = (await create(tom, 'technical_spec', 'ID check service', feature)).body;
    await save(tom, techSpec.id, {
      components: [
        { component: 'Upload screen', requirements: [`${spec.code}/FR-01`] },
        { component: 'Result store', requirements: [`${spec.code}/FR-01`] },
      ],
    }).then((r) => expect(r.status).toBe(200));
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('offers the start only once the story and its Feature’s technical specification are approved', async () => {
    const startable = async (who: Person) => (await http().get(url(`/${story.id}`)).set(as(who)).expect(200)).body.startable;
    expect(await startable(tom)).not.toContain('development_preparation');
    await approve(story.id);
    expect(await startable(tom)).not.toContain('development_preparation');
    await approve(techSpec.id);
    expect(await startable(tom)).toContain('development_preparation');
    // A Business Analyst doesn't write development plans.
    expect(await startable(bea)).not.toContain('development_preparation');
  });

  it('starts from the story with a suggested branch and offers the specification’s components', async () => {
    const res = await create(tom, 'development_preparation', 'Plan for the ID upload', story.id);
    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^DP-\d{4}$/);
    plan = res.body.id;
    const detail = (await http().get(url(`/${plan}`)).set(as(tom)).expect(200)).body;
    expect(detail.version.data).toMatchObject({ story: story.id, branch: `feature/${story.code}-upload-my-id-card` });
    const options = (await http().get(url(`/${plan}/options`)).set(as(tom)).expect(200)).body;
    expect(options['@story_tech_components']).toEqual([
      { value: `${techSpec.code}/CMP-01`, label: `${techSpec.code} CMP-01: Upload screen` },
      { value: `${techSpec.code}/CMP-02`, label: `${techSpec.code} CMP-02: Result store` },
    ]);
  });

  it('runs the checks on Submit with the company’s Done list and branch pattern', async () => {
    await save(tom, plan, {
      approach: 'Add an upload screen.',
      branch: 'id-upload',
      tasks: [{ task: 'Upload screen', kind: 'development', component: `${techSpec.code}/CMP-01`, estimate: 60 }],
      definition_of_done: ['code_reviewed'],
    }).then((r) => expect(r.status).toBe(200));
    const check = (await http().post(url(`/${plan}/check`)).set(as(tom)).expect(201)).body;
    expect(check.errors).toEqual(
      expect.arrayContaining([
        { check: 'task_estimate', field: 'tasks' },
        { check: 'done_unexplained', field: 'definition_of_done' },
      ]),
    );
    expect(check.warnings).toEqual(
      expect.arrayContaining([
        { check: 'component_without_task', field: 'tasks' },
        { check: 'branch_pattern', field: 'branch' },
      ]),
    );

    // The admin changes the pattern: the old suggestion now breaks it, "id-upload" doesn't.
    await http().put('/api/v1/tenant/branch-pattern').set(as(admin)).send({ pattern: '*' }).expect(200);
    const after = (await http().post(url(`/${plan}/check`)).set(as(tom)).expect(201)).body;
    expect(after.warnings).not.toContainEqual({ check: 'branch_pattern', field: 'branch' });
    await http().put('/api/v1/tenant/branch-pattern').set(as(admin)).send({ pattern: 'feature/{code}-*' }).expect(200);

    // The Done list is the company's: a shorter list needs no more reasons.
    await http().put('/api/v1/tenant/lists/definition_of_done').set(as(admin)).send({ entries: [{ key: 'code_reviewed', label: 'Code reviewed' }] }).expect(200);
    await save(tom, plan, {
      branch: `feature/${story.code}-upload`,
      tasks: [
        { id: 'TSK-01', task: 'Upload screen', kind: 'development', component: `${techSpec.code}/CMP-01`, estimate: 16 },
        { task: 'Result store', kind: 'development', component: `${techSpec.code}/CMP-02`, estimate: 8 },
      ],
    }).then((r) => expect(r.status).toBe(200));
    const clean = (await http().post(url(`/${plan}/check`)).set(as(tom)).expect(201)).body;
    expect(clean).toMatchObject({ errors: [], warnings: [] });
  });

  it('lets only tenant admins change the branch pattern, refuses odd ones and audits the change', async () => {
    expect((await http().get('/api/v1/tenant/branch-pattern').set(as(tom)).expect(200)).body).toEqual({ pattern: 'feature/{code}-*' });
    await http().put('/api/v1/tenant/branch-pattern').set(as(tom)).send({ pattern: '*' }).expect(403);
    const bad = await http().put('/api/v1/tenant/branch-pattern').set(as(admin)).send({ pattern: '(a+)+$' }).expect(400);
    expect(bad.body.code).toBe('VALIDATION_FAILED');
    const audits = await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return tx.auditEvent.findMany({ where: { tenantId: acme.tenantId, action: 'tenant.branch_pattern_changed' }, orderBy: { createdAt: 'asc' } });
    });
    expect(audits.map((a) => a.details)).toEqual([
      { from: 'feature/{code}-*', to: '*' },
      { from: '*', to: 'feature/{code}-*' },
    ]);
  });
});
