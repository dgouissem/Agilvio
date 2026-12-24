/**
 * Release 4, F16.1: the release form (US-1601 to US-1604). A Release Owner
 * starts a release in the project and picks Features whose latest QA
 * validation is approved; the Product Owner records each Feature's
 * acceptance with its accepted defects as known issues; the company keeps
 * its go-live checklist in Settings; the checks on Submit.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { latestForm } from '../src/forms/registry.js';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const form = latestForm('acceptance_release')!;

describe('checks of the release form (US-1604)', () => {
  const good = {
    version: 'Mobile onboarding 1.0',
    features: ['fe-1', 'fe-2'],
    acceptance: [
      { feature: 'fe-1', accepted: true },
      { feature: 'fe-2', accepted: true, notes: 'Demo of 12 January' },
    ],
    known_issues: [{ defect: 'QA-0001/DEF-02', workaround: 'None needed' }],
    release_notes: 'Open an account from your phone.',
    planned_at: '2027-02-01',
    environment: 'production',
    deployment_steps: 'Deploy 1.0.0.',
    rollback: 'Redeploy 0.9.4.',
    checklist: ['notes_ready', 'rollback_tested'],
    checklist_exceptions: [{ item: 'backup_done', reason: 'No data change' }],
  };
  const base = (data: Record<string, unknown>, options: Record<string, string[]> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map(),
    tenantLists: { go_live_checklist: ['notes_ready', 'rollback_tested', 'backup_done'] },
    options: { features: ['fe-1', 'fe-2'], '@release_accepted_defects': ['QA-0001/DEF-02'], '@release_open_defect_features': [], '@release_stories_without_implementation': [], ...options },
    today: new Date('2027-01-10'),
  });
  const ids = (ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);

  it('passes a complete release', () => {
    expect(form).toMatchObject({ key: 'acceptance_release', codePrefix: 'RL', version: 1 });
    expect(ids(base(good))).toEqual([]);
  });

  it('stops Submit for a Feature not ready, not answered, not accepted, or with an open critical or major defect', () => {
    expect(ids(base(good, { features: ['fe-1'] }))).toEqual(['error:feature_not_ready']);
    expect(ids(base({ ...good, acceptance: good.acceptance.slice(0, 1) }))).toEqual(['error:acceptance_missing']);
    expect(ids(base({ ...good, acceptance: [good.acceptance[0], { feature: 'fe-2', accepted: false }] }))).toEqual(['error:feature_not_accepted']);
    expect(ids(base(good, { '@release_open_defect_features': ['fe-2'] }))).toEqual(['error:feature_open_defect']);
  });

  it('asks for a workaround on each known issue and lists every accepted defect', () => {
    expect(ids(base({ ...good, known_issues: [{ defect: 'QA-0001/DEF-02' }] }))).toEqual(['error:workaround_missing']);
    expect(ids(base({ ...good, known_issues: [] }))).toEqual(['warning:accepted_defect_not_listed']);
  });

  it('stops Submit while a go-live checklist item is neither ticked nor explained', () => {
    expect(ids(base({ ...good, checklist_exceptions: [] }))).toEqual(['error:checklist_unexplained']);
  });

  it('warns about a story with no approved implementation, and a date today or past', () => {
    expect(ids(base(good, { '@release_stories_without_implementation': ['US-0002'] }))).toEqual(['warning:story_without_implementation']);
    expect(ids(base({ ...good, planned_at: '2027-01-10' }))).toEqual(['warning:planned_soon']);
  });
});

describe('a release through the API (US-1601 to US-1603)', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let tom: Person;
  let quinn: Person;
  let rita: Person;
  let adminToken: string;

  const http = () => request(app.getHttpServer());
  const as = (who: Person | string) => ({ Authorization: `Bearer ${typeof who === 'string' ? who : who.token}`, 'X-Tenant-Id': acme.tenantId });
  const url = (path = '') => `/api/v1/projects/${project}/items${path}`;
  const create = async (who: Person, stage: string, title: string, parentId?: string) => {
    const res = await http().post(url()).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const save = async (who: Person, id: string, data: Record<string, unknown>) => {
    const detail = (await http().get(url(`/${id}`)).set(as(who)).expect(200)).body;
    const res = await http()
      .put(url(`/${id}/draft`))
      .set(as(who))
      .send({ revision: detail.version.revision, title: detail.item.title, ownerId: detail.item.ownerId, contentLanguage: 'en', data: { ...detail.version.data, ...data } });
    expect(res.status).toBe(200);
  };
  const approve = (id: string, data: Record<string, unknown> = {}) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
      await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE id = ${v.id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });

  let ready: { feature: string; story: string; run: string };
  let notReady: string;
  let release: string;

  /** A Feature with an approved story, plan and implementation, a strategy and one test run. */
  async function chain(name: string, runApproved: boolean, runData: Record<string, unknown> = {}) {
    const feature = await create(paula, 'feature', name, epic);
    await approve(feature);
    const storyId = await create(paula, 'user_story', `${name} story`, feature);
    await approve(storyId);
    const plan = await create(tom, 'development_preparation', 'Plan', storyId);
    await approve(plan);
    const record = await create(tom, 'implementation', 'Built', plan);
    await approve(record);
    const strategy = await create(quinn, 'test_strategy', `${name} tests`, feature);
    await approve(strategy, { test_cases: [{ id: 'TC-01', title: 'Main path' }] });
    const run = await create(quinn, 'qa_validation', 'Run 1', strategy);
    if (runApproved) await approve(run, runData);
    return { feature, story: storyId, run };
  }
  let epic: string;
  const codeOf = async (id: string) => (await http().get(url(`/${id}`)).set(as(paula)).expect(200)).body.item.code as string;

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys);
    acme = await createCompany(owner, 'Acme', ['MOB']);
    [project] = acme.projectIds;
    adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
    const person = async (name: string, roles: string[]) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [project], roles);
      return p;
    };
    paula = await person('Paula Owner', ['product_owner', 'business_analyst']);
    tom = await person('Tom Lead', ['tech_lead']);
    quinn = await person('Quinn QA', ['qa_engineer']);
    rita = await person('Rita Release', ['release_owner']);
    const br = await create(paula, 'business_request', 'Open accounts online');
    await approve(br);
    epic = await create(paula, 'epic', 'Digital onboarding', br);
    await approve(epic);
    ready = await chain('Identity check', true, {
      defects: [
        { id: 'DEF-01', title: 'Crash on upload', severity: 'major', status: 'open' },
        { id: 'DEF-02', title: 'Typo on the result page', severity: 'minor', status: 'accepted' },
      ],
    });
    notReady = (await chain('Address check', false)).feature;
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('starts in the project and offers only Features whose latest QA validation is approved', async () => {
    release = await create(rita, 'acceptance_release', 'Release 1');
    const detail = (await http().get(url(`/${release}`)).set(as(rita)).expect(200)).body;
    expect(detail.item.code).toMatch(/^RL-\d{4}$/);
    expect(detail.options.features.map((o: { value: string }) => o.value)).toEqual([await codeOf(ready.feature)]);
    expect(detail.options.features.map((o: { value: string }) => o.value)).not.toContain(await codeOf(notReady));
  });

  it('offers the accepted defects of the chosen Features as known issues, and runs the checks', async () => {
    await save(rita, release, {
      version: 'Mobile onboarding 1.0',
      features: [await codeOf(ready.feature)],
      acceptance: [{ feature: await codeOf(ready.feature), accepted: true }],
      release_notes: 'Open an account from your phone.',
      planned_at: '2030-01-15',
      environment: 'production',
      deployment_steps: 'Deploy 1.0.0.',
      rollback: 'Redeploy 0.9.4.',
    });
    const runCode = (await http().get(url(`/${ready.run}`)).set(as(rita)).expect(200)).body.item.code;
    const detail = (await http().get(url(`/${release}`)).set(as(rita)).expect(200)).body;
    expect(detail.options['@release_accepted_defects']).toEqual([{ value: `${runCode}/DEF-02`, label: `${runCode}/DEF-02 Typo on the result page` }]);

    const check = (await http().post(url(`/${release}/check`)).set(as(rita)).expect(201)).body;
    expect(check.errors).toEqual([
      { check: 'feature_open_defect', field: 'features' },
      { check: 'checklist_unexplained', field: 'checklist' },
    ]);
    expect(check.warnings).toEqual([{ check: 'accepted_defect_not_listed', field: 'known_issues' }]);
  });

  it('keeps the company’s go-live checklist in Settings, audited', async () => {
    const res = await http()
      .put('/api/v1/tenant/lists/go_live_checklist')
      .set(as(adminToken))
      .send({ entries: [{ key: 'notes_ready', label: 'Notes checked by support' }, { label: 'Change board told' }] })
      .expect(200);
    expect(res.body.go_live_checklist.map((e: { label?: string }) => e.label)).toEqual(['Notes checked by support', 'Change board told']);
    const audit = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'list.changed' && (e.details as { list?: string }).list === 'go_live_checklist');
    expect(audit?.details).toEqual({ list: 'go_live_checklist', entries: 2 });
  });
});
