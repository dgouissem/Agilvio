/**
 * Epic 4, F4.1: the Epic, Feature, functional specification and user story
 * forms (US-402 to US-405), choices taken from linked items, and starting an
 * item from its parent (US-406).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { latestForm } from '../src/forms/registry.js';
import { numberRows, validateFormData } from '../src/forms/validate.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

describe('platform numbers for requirements and rules (FR-01)', () => {
  it('numbers new rows after the highest number and keeps the ones given', () => {
    const rows: Record<string, unknown>[] = [{ id: 'FR-02', text: 'b' }, { text: 'c' }, { id: 'FR-02', text: 'copy' }, { id: 'nonsense', text: 'd' }];
    numberRows(rows, 'id', 'FR');
    expect(rows.map((r) => r.id)).toEqual(['FR-02', 'FR-03', 'FR-04', 'nonsense']);
  });

  it('gives numbers on save, ignores made-up ones and drops rows with only a number', () => {
    const form = latestForm('functional_spec')!;
    const ctx = { members: new Set<string>(), files: new Set<string>(), tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: [], environments: [], go_live_checklist: [] }, linkable: { feature: new Set<string>() } };
    const result = validateFormData(
      form,
      { requirements: [{ text: 'Scan the ID card' }, { id: 'FR-7', text: 'Take a selfie' }, { id: 'FR-09' }], rules: [{ rule: 'Over 18 only' }] },
      ctx,
    );
    expect(result.errors).toEqual([]);
    expect(result.data.requirements).toEqual([
      { id: 'FR-01', text: 'Scan the ID card' },
      { id: 'FR-02', text: 'Take a selfie' },
    ]);
    expect(result.data.rules).toEqual([{ id: 'RULE-01', rule: 'Over 18 only' }]);
  });

  it('never stores the story statement, which is built from three fields', () => {
    const form = latestForm('user_story')!;
    const ctx = { members: new Set<string>(), files: new Set<string>(), tenantLists: { strategic_goals: [], definition_of_ready: [], definition_of_done: [], environments: [], go_live_checklist: [] }, linkable: { feature: new Set<string>() } };
    const result = validateFormData(form, { persona: 'new customer', statement: 'As a hacker…', requirements: ['FS-0001/FR-01', ' '] }, ctx);
    expect(result.data).toEqual({ persona: 'new customer', requirements: ['FS-0001/FR-01'] });
  });
});

describe('checks of the new forms', () => {
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner', 'other']),
    linkedStatus: new Map(),
    tenantLists: { definition_of_ready: [] },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (form: string, ctx: CheckContext) => runChecks(latestForm(form as 'epic')!, ctx).map((f) => `${f.severity}:${f.check}:${f.field}`);

  it('Epic: the sponsor may not be the owner', () => {
    expect(ids('epic', base({ sponsor: 'owner' }))).toContain('error:sponsor_is_owner:sponsor');
    expect(ids('epic', base({ sponsor: 'other' }))).not.toContain('error:sponsor_is_owner:sponsor');
  });

  it('Feature: an open blocking question stops Submit; a closed one does not', () => {
    const open = { open_questions: [{ question: 'Which ID cards?', blocking: true }] };
    const closed = { open_questions: [{ question: 'Which ID cards?', blocking: true, state: 'closed' }] };
    expect(ids('feature', base(open))).toContain('error:blocking_question_open:open_questions');
    expect(ids('feature', base(closed))).not.toContain('error:blocking_question_open:open_questions');
  });

  it('Specification: personal data needs a privacy or security requirement (warning)', () => {
    const personal = { data_items: [{ item: 'Date of birth', personal: true }] };
    expect(ids('functional_spec', base(personal))).toContain('warning:personal_data_no_privacy:nfrs');
    expect(ids('functional_spec', base({ ...personal, nfrs: [{ category: 'privacy', requirement: 'GDPR' }] }))).not.toContain(
      'warning:personal_data_no_privacy:nfrs',
    );
  });

  it('Story: a requirement must still be offered by an approved specification', () => {
    const data = { requirements: ['FS-0001/FR-01', 'FS-0001/FR-09'] };
    expect(ids('user_story', base(data, { options: { requirements: ['FS-0001/FR-01'] } }))).toContain(
      'error:requirement_not_in_spec:requirements',
    );
    expect(ids('user_story', base(data, { options: { requirements: ['FS-0001/FR-01', 'FS-0001/FR-09'] } }))).not.toContain(
      'error:requirement_not_in_spec:requirements',
    );
  });
});

describe('the Epic to story chain through the API', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  let otherProject: string;
  type Person = { userId: string; token: string };
  let paula: Person; // Product Owner
  let bea: Person; // Business Analyst
  let sam: Person; // Sponsor

  const http = () => request(app.getHttpServer());
  const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
  const items = (p = project) => `/api/v1/projects/${p}/items`;

  const create = async (who: Person, stage: string, title: string, parentId?: string, p = project) =>
    http().post(items(p)).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });

  const save = async (who: Person, id: string, data: Record<string, unknown>) => {
    const detail = (await http().get(`${items()}/${id}`).set(as(who)).expect(200)).body;
    return http()
      .put(`${items()}/${id}/draft`)
      .set(as(who))
      .send({ revision: detail.version.revision, title: detail.item.title, ownerId: detail.item.ownerId, contentLanguage: 'en', data: { ...detail.version.data, ...data } });
  };

  /** Stands in for a finished review: the reviews flow has its own tests. */
  const approve = (id: string) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
    });

  let request1: string;
  let epic: string;
  let feature: string;
  let spec: string;
  let story: string;

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys);
    acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
    [project, otherProject] = acme.projectIds;
    const person = async (name: string, role: string) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [project, otherProject], [role]);
      return p;
    };
    paula = await person('Paula Owner', 'product_owner');
    bea = await person('Bea Analyst', 'business_analyst');
    sam = await person('Sam Sponsor', 'sponsor');
    request1 = (await create(paula, 'business_request', 'Mobile account opening')).body.id;
    await approve(request1);
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('starts an Epic from a business request, with the link filled in (US-406)', async () => {
    const res = await create(paula, 'epic', 'Digital onboarding', request1);
    expect(res.status).toBe(201);
    epic = res.body.id;
    const detail = (await http().get(`${items()}/${epic}`).set(as(paula)).expect(200)).body;
    expect(detail.version.data).toEqual({ source_requests: [request1] });
    expect(detail.form.key).toBe('epic');
    expect(detail.startable).toEqual(['feature']);
  });

  it('refuses a parent of the wrong stage, a stage without parents, and a parent in another project', async () => {
    expect((await create(paula, 'feature', 'Identity check', request1)).body.code).toBe('WRONG_PARENT_STAGE');
    expect((await create(paula, 'business_request', 'Another', epic)).body.code).toBe('NO_PARENT_STAGE');
    expect((await create(paula, 'epic', 'Elsewhere', request1, otherProject)).status).toBe(404);
  });

  it('offers the parent Epic’s capabilities only once the Epic is approved (US-403)', async () => {
    await save(paula, epic, { capabilities: ['Identity check', 'E-signature'], sponsor: sam.userId }).then((r) => expect(r.status).toBe(200));
    feature = (await create(bea, 'feature', 'Identity check', epic)).body.id;
    expect((await http().get(`${items()}/${feature}/options`).set(as(bea)).expect(200)).body).toEqual({ capability: [] });
    await approve(epic);
    expect((await http().get(`${items()}/${feature}/options`).set(as(bea)).expect(200)).body.capability.map((o: { value: string }) => o.value)).toEqual([
      'Identity check',
      'E-signature',
    ]);
    await save(bea, feature, { capability: 'Identity check' }).then((r) => expect(r.status).toBe(200));
  });

  it('numbers specification requirements and keeps the numbers across saves (US-404)', async () => {
    spec = (await create(bea, 'functional_spec', 'Identity check spec', feature)).body.id;
    let res = await save(bea, spec, {
      actors: [{ actor: 'New customer' }, { actor: 'ID service', kind: 'external' }],
      requirements: [{ text: 'Scan the ID card' }, { text: 'Take a selfie' }],
      rules: [{ rule: 'Over 18 only' }],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.requirements.map((r: { id: string }) => r.id)).toEqual(['FR-01', 'FR-02']);
    // The first requirement is removed and one is added: FR-02 stays FR-02.
    res = await save(bea, spec, { requirements: [res.body.data.requirements[1], { text: 'Check the address' }] });
    expect(res.body.data.requirements.map((r: { id: string }) => r.id)).toEqual(['FR-02', 'FR-03']);
    expect(res.body.data.rules).toEqual([{ id: 'RULE-01', rule: 'Over 18 only' }]);
  });

  it('offers a story the requirements, actors and rules of approved specifications of its Feature (US-405)', async () => {
    await approve(feature);
    story = (await create(bea, 'user_story', 'Scan my ID card', feature)).body.id;
    expect((await http().get(`${items()}/${story}/options`).set(as(bea)).expect(200)).body.requirements).toEqual([]);
    await approve(spec);
    const options = (await http().get(`${items()}/${story}/options`).set(as(bea)).expect(200)).body;
    const code = (await http().get(`${items()}/${spec}`).set(as(bea)).expect(200)).body.item.code as string;
    expect(options.requirements).toEqual([
      { value: `${code}/FR-02`, label: `${code} FR-02: Take a selfie` },
      { value: `${code}/FR-03`, label: `${code} FR-03: Check the address` },
    ]);
    expect(options.persona.map((o: { value: string }) => o.value)).toEqual(['New customer', 'ID service']);
    expect(options.rules.map((o: { value: string }) => o.value)).toEqual([`${code}/RULE-01`]);
    // The item page carries the same choices.
    expect((await http().get(`${items()}/${story}`).set(as(bea)).expect(200)).body.options.requirements).toHaveLength(2);
  });

  it('flags a story requirement that no approved specification offers', async () => {
    const code = (await http().get(`${items()}/${spec}`).set(as(bea)).expect(200)).body.item.code as string;
    await save(bea, story, { requirements: [`${code}/FR-02`, `${code}/FR-01`] }).then((r) => expect(r.status).toBe(200));
    const check = (await http().post(`${items()}/${story}/check`).set(as(bea)).expect(201)).body;
    expect(check.errors).toContainEqual({ check: 'requirement_not_in_spec', field: 'requirements' });
    await save(bea, story, { requirements: [`${code}/FR-02`] });
    const again = (await http().post(`${items()}/${story}/check`).set(as(bea)).expect(201)).body;
    expect(again.errors).not.toContainEqual({ check: 'requirement_not_in_spec', field: 'requirements' });
  });

  it('only lets a role that writes the child stage start it', async () => {
    // A Business Analyst writes Features but not Epics.
    expect((await create(bea, 'epic', 'Not mine', request1)).status).toBe(403);
    const detail = (await http().get(`${items()}/${feature}`).set(as(bea)).expect(200)).body;
    expect(detail.startable).toEqual(['functional_spec', 'user_story']);
    expect((await http().get(`${items()}/${feature}`).set(as(sam)).expect(200)).body.startable).toEqual([]);
  });
});
