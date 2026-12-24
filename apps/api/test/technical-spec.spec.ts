/**
 * Release 3, F10.1: the technical specification form (US-1001 to US-1004):
 * started from an approved Feature with an approved functional
 * specification, components numbered CMP-01 that cover its requirements,
 * decisions DEC-01 and risks, and the checks on Submit.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { latestForm } from '../src/forms/registry.js';
import { validateFormData } from '../src/forms/validate.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const form = latestForm('technical_spec')!;
const vctx = { members: new Set<string>(), files: new Set<string>(), tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: [], environments: [], go_live_checklist: [] }, linkable: { feature: new Set<string>() } };

describe('the technical specification form (US-1002, US-1003)', () => {
  it('numbers components CMP-01 and decisions DEC-01 and keeps the numbers', () => {
    const result = validateFormData(
      form,
      {
        components: [
          { id: 'CMP-02', component: 'ID-check service', requirements: ['FS-0001/FR-01'] },
          { component: 'Result store', requirements: ['FS-0001/FR-02', 'FS-0001/FR-02'] },
        ],
        decisions: [{ decision: 'Call the provider from the server' }],
        risks: [{ risk: 'Provider outage', impact: 'high', mitigation: 'Queue checks' }],
      },
      vctx,
    );
    expect(result.errors).toEqual([]);
    expect(result.data.components).toEqual([
      { id: 'CMP-02', component: 'ID-check service', requirements: ['FS-0001/FR-01'] },
      { id: 'CMP-03', component: 'Result store', requirements: ['FS-0001/FR-02'] },
    ]);
    expect(result.data.decisions).toEqual([{ id: 'DEC-01', decision: 'Call the provider from the server' }]);
  });

  it('only takes the fixed impact list and interface directions', () => {
    const result = validateFormData(form, { risks: [{ risk: 'x', impact: 'huge' }], interfaces: [{ name: 'API', direction: 'sideways' }] }, vctx);
    expect(result.errors.map((e) => e.code)).toEqual(['NOT_A_CHOICE', 'NOT_A_CHOICE']);
  });
});

describe('checks of the technical specification (US-1004)', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
  const good = {
    feature: 'feature-1',
    context: 'Identity check.',
    architecture: 'App, service, provider.',
    security: words(25),
    components: [
      { id: 'CMP-01', component: 'ID-check service', requirements: ['FS-0001/FR-01'] },
      { id: 'CMP-02', component: 'Result store', requirements: ['FS-0001/FR-02'] },
    ],
    interfaces: [{ name: 'Provider API', direction: 'out', owner: 'Partner team' }],
    risks: [{ risk: 'Provider outage', impact: 'high', mitigation: 'Queue checks' }],
  };
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map([['feature-1', 'approved']]),
    tenantLists: {},
    options: { '@feature_spec_requirements': ['FS-0001/FR-01', 'FS-0001/FR-02'] },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);

  it('passes when every requirement has a component', () => {
    expect(ids(base(good))).toEqual([]);
  });

  it('stops Submit when a requirement has no component, or a component names one the specification lost', () => {
    expect(ids(base({ ...good, components: [good.components[0]] }))).toEqual(['error:requirement_without_component']);
    const stray = { ...good, components: [...good.components, { id: 'CMP-03', component: 'Old', requirements: ['FS-0001/FR-09'] }] };
    expect(ids(base(stray))).toEqual(['error:requirement_not_in_spec']);
  });

  it('stops Submit while the Feature has no approved specification', () => {
    expect(ids(base(good, { options: { '@feature_spec_requirements': [] } }))).toContain('error:spec_not_approved');
  });

  it('stops Submit for a high-impact risk without mitigation, and only for high', () => {
    expect(ids(base({ ...good, risks: [{ risk: 'Outage', impact: 'high' }] }))).toEqual(['error:high_risk_no_mitigation']);
    expect(ids(base({ ...good, risks: [{ risk: 'Slow', impact: 'medium' }] }))).toEqual([]);
  });

  it('warns about a short security section and an interface with no owner', () => {
    expect(ids(base({ ...good, security: 'TLS everywhere.' }))).toEqual(['warning:security_too_short']);
    expect(ids(base({ ...good, interfaces: [{ name: 'Provider API', direction: 'out' }] }))).toEqual(['warning:interface_without_owner']);
  });
});

describe('a technical specification through the API (US-1001)', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let bea: Person;
  let tom: Person; // Tech Lead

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

  let feature: string;
  let spec: { id: string; code: string };
  let techSpec: string;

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
    const request1 = (await create(paula, 'business_request', 'Mobile account opening')).body.id;
    await approve(request1);
    const epic = (await create(paula, 'epic', 'Digital onboarding', request1)).body.id;
    await approve(epic);
    feature = (await create(bea, 'feature', 'Identity check', epic)).body.id;
    await approve(feature);
    spec = (await create(bea, 'functional_spec', 'Identity check spec', feature)).body;
    await save(bea, spec.id, { requirements: [{ text: 'Scan the ID card' }, { text: 'Keep the result' }] }).then((r) => expect(r.status).toBe(200));
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('offers the start only once the Feature has an approved functional specification', async () => {
    expect((await http().get(url(`/${feature}`)).set(as(tom)).expect(200)).body.startable).not.toContain('technical_spec');
    await approve(spec.id);
    expect((await http().get(url(`/${feature}`)).set(as(tom)).expect(200)).body.startable).toContain('technical_spec');
    // A Business Analyst doesn't write technical specifications.
    expect((await http().get(url(`/${feature}`)).set(as(bea)).expect(200)).body.startable).not.toContain('technical_spec');
  });

  it('starts from the Feature and offers the specification’s requirements to each component', async () => {
    const res = await create(tom, 'technical_spec', 'ID check service', feature);
    expect(res.status).toBe(201);
    expect(res.body.code).toMatch(/^TS-\d{4}$/);
    techSpec = res.body.id;
    const options = (await http().get(url(`/${techSpec}/options`)).set(as(tom)).expect(200)).body;
    expect(options['@feature_spec_requirements']).toEqual([
      { value: `${spec.code}/FR-01`, label: `${spec.code} FR-01: Scan the ID card` },
      { value: `${spec.code}/FR-02`, label: `${spec.code} FR-02: Keep the result` },
    ]);
  });

  it('runs the checks on Submit against the approved specification', async () => {
    await save(tom, techSpec, {
      context: 'Identity check.',
      architecture: 'App, service, provider.',
      security: 'TLS everywhere.',
      components: [{ component: 'ID-check service', requirements: [`${spec.code}/FR-01`] }],
      risks: [{ risk: 'Provider outage', impact: 'high' }],
    }).then((r) => expect(r.status).toBe(200));
    const check = (await http().post(url(`/${techSpec}/check`)).set(as(tom)).expect(201)).body;
    expect(check.errors).toEqual(
      expect.arrayContaining([
        { check: 'requirement_without_component', field: 'components' },
        { check: 'high_risk_no_mitigation', field: 'risks' },
      ]),
    );
    expect(check.warnings).toContainEqual({ check: 'security_too_short', field: 'security' });

    await save(tom, techSpec, {
      components: [
        { id: 'CMP-01', component: 'ID-check service', requirements: [`${spec.code}/FR-01`] },
        { component: 'Result store', requirements: [`${spec.code}/FR-02`] },
      ],
      risks: [{ risk: 'Provider outage', impact: 'high', mitigation: 'Queue checks' }],
    });
    const again = (await http().post(url(`/${techSpec}/check`)).set(as(tom)).expect(201)).body;
    expect(again.errors).toEqual([]);
  });
});
