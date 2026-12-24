/**
 * Release 4, F15.1: the QA validation form (US-1501 to US-1504): one test
 * run of an approved test strategy, started once a story of its Feature
 * has an approved implementation; results for every case, defects DEF-01
 * raised from failed cases, results imported from JUnit XML, and the
 * checks on Submit.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { caseNumber, matchJUnit, parseJUnit } from '../src/forms/junit.js';
import { latestForm } from '../src/forms/registry.js';
import { validateFormData } from '../src/forms/validate.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const form = latestForm('qa_validation')!;
const CASES = ['TC-01', 'TC-02', 'TC-03', 'TC-04'];

describe('the QA validation form (US-1502)', () => {
  it('is stage 11, code QA; numbers defects DEF-01 and keeps the numbers; takes only known results', () => {
    expect(form).toMatchObject({ key: 'qa_validation', codePrefix: 'QA', version: 1 });
    const vctx = {
      members: new Set<string>(),
      files: new Set<string>(),
      tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: [], environments: ['test', 'staging'], go_live_checklist: [] },
      linkable: { test_strategy: new Set<string>() },
    };
    const ok = validateFormData(
      form,
      {
        environment: 'test',
        results: [{ case: 'TC-01', result: 'passed' }],
        defects: [
          { id: 'DEF-02', title: 'Expired card accepted', severity: 'major', case: 'TC-03', status: 'open' },
          { title: 'Typo', severity: 'minor', status: 'accepted' },
        ],
      },
      vctx,
    );
    expect(ok.errors).toEqual([]);
    expect((ok.data.defects as { id: string }[]).map((d) => d.id)).toEqual(['DEF-02', 'DEF-03']);
    const wrong = validateFormData(form, { environment: 'prod', results: [{ case: 'TC-01', result: 'maybe' }], defects: [{ severity: 'blocker' }] }, vctx);
    expect(wrong.errors.map((e) => e.field).sort()).toEqual(['defects.0.severity', 'environment', 'results.0.result']);
  });
});

describe('checks of the QA validation (US-1504)', () => {
  const good = {
    strategy: 'tp-1',
    environment: 'test',
    build: '2.4.0-rc.2',
    results: [
      { case: 'TC-01', result: 'passed' },
      { case: 'TC-02', result: 'passed' },
      { case: 'TC-03', result: 'failed' },
      { case: 'TC-04', result: 'blocked' },
    ],
    defects: [{ id: 'DEF-01', title: 'Expired card accepted', severity: 'minor', case: 'TC-03', status: 'open' }],
    non_functional: [{ measure: 'TS-0001: response time', measured: '6 s', met: true }],
    exit_criteria_met: true,
    exit_criteria: 'Met.',
    recommendation: 'ready',
    summary: 'Ran all cases.',
  };
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map([['tp-1', 'approved']]),
    tenantLists: {},
    options: { '@strategy_test_cases': CASES, '@strategy_measures': ['TS-0001: response time'] },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);

  it('passes a complete run; a minor open defect allows "ready"', () => {
    expect(ids(base(good))).toEqual([]);
  });

  it('stops Submit while a case has no result or no row, or names a case the strategy lost', () => {
    expect(ids(base({ ...good, results: good.results.slice(0, 3) }))).toEqual(['error:case_missing']);
    expect(ids(base({ ...good, results: [...good.results.slice(0, 3), { case: 'TC-04' }] }))).toEqual(['error:result_missing']);
    expect(ids(base({ ...good, results: [...good.results, { case: 'TC-09', result: 'passed' }] }))).toEqual(['error:case_not_in_strategy']);
  });

  it('stops Submit for a failed case with no defect, and for an incomplete defect', () => {
    expect(ids(base({ ...good, defects: [] }))).toEqual(['error:failed_without_defect']);
    expect(ids(base({ ...good, defects: [{ ...good.defects[0], severity: undefined }] }))).toEqual(['error:defect_incomplete']);
  });

  it('stops "ready" while a critical or major defect is open; fixed, accepted or another recommendation is fine', () => {
    const major = [{ ...good.defects[0], severity: 'major' }];
    expect(ids(base({ ...good, defects: major }))).toEqual(['error:ready_with_open_defect']);
    expect(ids(base({ ...good, defects: [{ ...major[0], status: 'fixed' }] }))).toEqual([]);
    expect(ids(base({ ...good, defects: major, recommendation: 'ready_with_known_issues' }))).toEqual([]);
  });

  it('asks for every non-functional measure of the strategy, and warns on a missed target', () => {
    expect(ids(base({ ...good, non_functional: [] }))).toEqual(['error:measure_missing']);
    expect(ids(base({ ...good, non_functional: [{ ...good.non_functional[0], met: false }] }))).toEqual(['warning:target_missed']);
  });

  it('warns when more than 10% of the cases were not run', () => {
    const results = [...good.results.slice(0, 3), { case: 'TC-04', result: 'not_run' }];
    expect(ids(base({ ...good, results }))).toEqual(['warning:many_not_run']);
  });
});

describe('JUnit XML import (US-1503)', () => {
  const xml = `<?xml version="1.0"?>
  <testsuites>
    <testsuite name="id">
      <testcase classname="IdUpload" name="TC-01 accepts a valid card" time="0.2"/>
      <testcase classname="IdUpload" name="tc_3 rejects an expired card"><failure message="accepted">expected &lt;false&gt;</failure></testcase>
      <testcase classname="IdUpload" name="TC-3 second check"/>
      <testcase classname="IdUpload" name="TC-04 slow network"><skipped/></testcase>
      <testcase classname="IdUpload" name="TC-12 not in the strategy"/>
      <testcase classname="IdUpload" name="no number &amp; no luck"><system-out><![CDATA[<testcase name="TC-02 fake"/>]]></system-out></testcase>
    </testsuite>
  </testsuites>`;

  it('reads every test case with its result, and nothing inside output or CDATA', () => {
    expect(parseJUnit(xml)).toEqual([
      { test: 'IdUpload TC-01 accepts a valid card', result: 'passed' },
      { test: 'IdUpload tc_3 rejects an expired card', result: 'failed' },
      { test: 'IdUpload TC-3 second check', result: 'passed' },
      { test: 'IdUpload TC-04 slow network', result: 'not_run' },
      { test: 'IdUpload TC-12 not in the strategy', result: 'passed' },
      { test: 'IdUpload no number & no luck', result: 'passed' },
    ]);
    expect(caseNumber('Login TC-007')).toBe(7);
    expect(caseNumber('ATC-1')).toBeNull();
  });

  it('matches by TC number, a failure wins over a pass, and lists what it can not match', () => {
    expect(matchJUnit(CASES, parseJUnit(xml))).toEqual({
      matched: [
        { case: 'TC-01', result: 'passed', tests: ['IdUpload TC-01 accepts a valid card'] },
        { case: 'TC-03', result: 'failed', tests: ['IdUpload tc_3 rejects an expired card', 'IdUpload TC-3 second check'] },
        { case: 'TC-04', result: 'not_run', tests: ['IdUpload TC-04 slow network'] },
      ],
      unmatched: ['IdUpload TC-12 not in the strategy', 'IdUpload no number & no luck'],
    });
  });

  it('expands no entity it does not know, and fetches nothing', () => {
    const evil = '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><testsuite><testcase name="TC-01 &e;"/></testsuite>';
    expect(parseJUnit(evil)).toEqual([{ test: 'TC-01 &e;', result: 'passed' }]);
  });
});

describe('a test run through the API (US-1501, US-1503)', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let bea: Person;
  let tom: Person;
  let quinn: Person;
  let quentin: Person; // another QA Engineer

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

  let strategy: string;
  let implementation: string;
  let run: string;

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
    quinn = await person('Quinn QA', 'qa_engineer');
    quentin = await person('Quentin QA', 'qa_engineer');
    const br = (await create(paula, 'business_request', 'Mobile account opening')).body.id;
    await approve(br);
    const epic = (await create(paula, 'epic', 'Digital onboarding', br)).body.id;
    await approve(epic);
    const feature = (await create(bea, 'feature', 'Identity check', epic)).body.id;
    await approve(feature);
    const story = (await create(bea, 'user_story', 'Upload my ID card', feature)).body.id;
    await approve(story);
    const plan = (await create(tom, 'development_preparation', 'Plan', story)).body.id;
    await approve(plan);
    implementation = (await create(tom, 'implementation', 'Built', plan)).body.id;
    strategy = (await create(quinn, 'test_strategy', 'ID check tests', feature)).body.id;
    await save(quinn, strategy, {
      test_cases: [
        { title: 'Valid card', steps: 'Upload', expected: 'Accepted' },
        { title: 'Expired card', steps: 'Upload', expected: 'Refused' },
        { title: 'Blurred photo', steps: 'Upload', expected: 'Asked again' },
      ],
    }).then((r) => expect(r.status).toBe(200));
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('is offered on an approved strategy only once a story of its Feature has an approved implementation', async () => {
    const startable = async (who: Person) => (await http().get(url(`/${strategy}`)).set(as(who)).expect(200)).body.startable;
    await approve(strategy);
    expect(await startable(quinn)).not.toContain('qa_validation');
    await approve(implementation);
    expect(await startable(quinn)).toContain('qa_validation');
    expect(await startable(tom)).not.toContain('qa_validation');
  });

  it('starts with a row for every case of the strategy’s approved version', async () => {
    const res = await create(quinn, 'qa_validation', 'Test run 1', strategy);
    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^QA-\d{4}$/);
    run = res.body.id;
    const detail = (await http().get(url(`/${run}`)).set(as(quinn)).expect(200)).body;
    expect(detail.version.data).toEqual({ strategy, results: [{ case: 'TC-01' }, { case: 'TC-02' }, { case: 'TC-03' }] });
    expect(detail.options['@strategy_test_cases']).toEqual([
      { value: 'TC-01', label: 'TC-01 Valid card' },
      { value: 'TC-02', label: 'TC-02 Expired card' },
      { value: 'TC-03', label: 'TC-03 Blurred photo' },
    ]);
  });

  it('matches a JUnit XML report to the run’s cases, for its editors only, saving nothing', async () => {
    const xml = '<testsuite><testcase name="TC-01 ok"/><testcase name="TC-02 expired"><failure/></testcase><testcase name="other"/></testsuite>';
    const res = await http().post(url(`/${run}/junit`)).set(as(quinn)).set('Content-Type', 'application/xml').send(xml).expect(200);
    expect(res.body).toEqual({
      tests: 3,
      matched: [
        { case: 'TC-01', result: 'passed', tests: ['TC-01 ok'] },
        { case: 'TC-02', result: 'failed', tests: ['TC-02 expired'] },
      ],
      unmatched: ['other'],
    });
    expect((await http().get(url(`/${run}`)).set(as(quinn)).expect(200)).body.version.data.results).toEqual([{ case: 'TC-01' }, { case: 'TC-02' }, { case: 'TC-03' }]);
    expect((await http().post(url(`/${run}/junit`)).set(as(quentin)).set('Content-Type', 'application/xml').send(xml)).body.code).toBe('NOT_AN_EDITOR');
    expect((await http().post(url(`/${run}/junit`)).set(as(paula)).set('Content-Type', 'application/xml').send(xml)).status).toBe(403);
    expect((await http().post(url(`/${run}/junit`)).set(as(quinn)).set('Content-Type', 'application/xml').send('<html/>').expect(400)).body.code).toBe('JUNIT_INVALID');
    expect((await http().post(url(`/${strategy}/junit`)).set(as(quinn)).set('Content-Type', 'application/xml').send(xml)).status).toBe(409);
  });

  it('runs the checks on Submit', async () => {
    await save(quinn, run, {
      environment: 'test',
      build: '2.4.0-rc.2',
      results: [
        { case: 'TC-01', result: 'passed' },
        { case: 'TC-02', result: 'failed' },
        { case: 'TC-03', result: 'not_run' },
      ],
      defects: [{ title: 'Expired card accepted', severity: 'critical', case: 'TC-02', status: 'open' }],
      exit_criteria_met: false,
      exit_criteria: 'Not met: a critical defect is open.',
      recommendation: 'ready',
      summary: 'One critical defect.',
    }).then((r) => expect(r.status).toBe(200));
    const check = (await http().post(url(`/${run}/check`)).set(as(quinn)).expect(201)).body;
    expect(check.errors).toEqual([{ check: 'ready_with_open_defect', field: 'recommendation' }]);
    expect(check.warnings).toEqual([{ check: 'many_not_run', field: 'results' }]);
    const saved = (await http().get(url(`/${run}`)).set(as(quinn)).expect(200)).body.version.data;
    expect(saved.defects[0].id).toBe('DEF-01');
  });
});
