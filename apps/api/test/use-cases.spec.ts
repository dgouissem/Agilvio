/**
 * Release 5, F21.1: use cases in the functional specification (US-2101),
 * stories that cover them (US-2102), AI drafts, exports and trace (US-2103).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import { runChecks, type CheckContext } from '../src/forms/checks.js';
import { FUNCTIONAL_SPEC_V1, FUNCTIONAL_SPEC_V2 } from '../src/forms/definitions/functional-spec.js';
import { USER_STORY_V2 } from '../src/forms/definitions/user-story.js';
import type { FormDefinition } from '../src/forms/types.js';
import { allForms, formForReopen, latestForm } from '../src/forms/registry.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const provider = new FakeAiProvider();
let app: INestApplication;
let acme: Company;
let project: string;
type Person = { userId: string; token: string };
type Item = { id: string; code: string };
let paula: Person;
let bea: Person;
let feature: Item;
let spec: Item;
let story: Item;

const http = () => request(app.getHttpServer());
const as = (who: { token: string }) => ({ Authorization: `Bearer ${who.token}`, 'X-Tenant-Id': acme.tenantId });
const items = () => `/api/v1/projects/${project}/items`;
const detail = async (id: string) => (await http().get(`${items()}/${id}`).set(as(bea)).expect(200)).body;
const trace = async (id: string) => (await http().get(`${items()}/${id}/trace`).set(as(bea)).expect(200)).body;

async function create(who: Person, stage: string, title: string, parentId?: string): Promise<Item> {
  const res = await http().post(items()).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return { id: res.body.id, code: res.body.code };
}

async function save(id: string, data: Record<string, unknown>) {
  const d = await detail(id);
  const res = await http()
    .put(`${items()}/${id}/draft`)
    .set(as(bea))
    .send({ revision: d.version.revision, title: d.item.title, ownerId: d.item.ownerId, contentLanguage: 'en', data: { ...d.version.data, ...data } });
  expect(res.status).toBe(200);
  return res.body.data;
}

const asOwner = (work: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<unknown>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    await work(tx);
  });

/** Stands in for a finished review: the reviews flow has its own tests. */
const approve = (id: string) =>
  asOwner(async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid AND status = 'draft'`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), provider);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  project = acme.projectIds[0]!;
  const person = async (name: string, role: string) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
    return p;
  };
  paula = await person('Paula Owner', 'product_owner');
  bea = await person('Bea Analyst', 'business_analyst');
  const admin = { token: await issuer.token({ sub: randomUUID(), email: acme.adminEmail }) };
  await http().put('/api/v1/tenant/ai').set(as(admin)).send({ enabled: true, termsVersion: '1' }).expect(200);

  const br = await create(paula, 'business_request', 'Mobile account opening');
  await approve(br.id);
  const epic = await create(paula, 'epic', 'Digital onboarding', br.id);
  await approve(epic.id);
  feature = await create(bea, 'feature', 'Identity check', epic.id);
  await approve(feature.id);
  spec = await create(bea, 'functional_spec', 'Identity check specification', feature.id);
  story = await create(bea, 'user_story', 'Prove my identity', feature.id);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('form versions', () => {
  it('keep every field of the version before, so a reopened item loses nothing', () => {
    for (const form of allForms()) expect(formForReopen(form.key, form.version)).toBe(latestForm(form.key));
    expect(formForReopen('functional_spec', 99)).toBeUndefined();
  });
});

describe('checks on Submit', () => {
  const base = (data: Record<string, unknown>, extra: Partial<CheckContext> = {}): CheckContext => ({
    data,
    ownerId: 'owner',
    activeMembers: new Set(['owner']),
    linkedStatus: new Map(),
    tenantLists: { definition_of_ready: [] },
    today: new Date('2027-01-10'),
    ...extra,
  });
  const ids = (form: FormDefinition, ctx: CheckContext) => runChecks(form, ctx).map((f) => `${f.severity}:${f.check}`);

  it('an unknown actor is an error, a half-written use case a warning', () => {
    const actors = [{ actor: 'New customer' }];
    const full = { goal: 'Prove my identity', actor: 'New customer', steps: '1. Scan', result: 'Confirmed' };
    const good = ids(FUNCTIONAL_SPEC_V2, base({ actors, use_cases: [full] }));
    expect(good.filter((i) => i.includes('use_case'))).toEqual([]);
    expect(ids(FUNCTIONAL_SPEC_V2, base({ actors, use_cases: [{ ...full, actor: 'Nobody' }] }))).toContain('error:use_case_unknown_actor');
    expect(ids(FUNCTIONAL_SPEC_V2, base({ actors, use_cases: [{ ...full, result: '' }] }))).toContain('warning:use_case_incomplete');
    // Use cases are optional.
    expect(ids(FUNCTIONAL_SPEC_V2, base({ actors })).filter((i) => i.includes('use_case'))).toEqual([]);
  });

  it('a story keeps only use cases an approved specification offers', () => {
    const data = { use_cases: ['FS-0001/UC-02'] };
    expect(ids(USER_STORY_V2, base(data, { options: { use_cases: ['FS-0001/UC-01'] } }))).toContain('error:use_case_not_in_spec');
    expect(ids(USER_STORY_V2, base(data, { options: { use_cases: ['FS-0001/UC-02'] } }))).not.toContain('error:use_case_not_in_spec');
  });
});

describe('use cases through the API', () => {
  it('numbers them and keeps the numbers (US-2101)', async () => {
    let data = await save(spec.id, {
      actors: [{ actor: 'New customer' }],
      requirements: [{ text: 'Scan the ID card' }],
      use_cases: [{ goal: 'Read the terms', actor: 'New customer' }, { goal: 'Prove my identity', actor: 'New customer', steps: '1. Scan the card. 2. Take a selfie.', result: 'Identity confirmed' }],
    });
    expect(data.use_cases.map((r: { id: string }) => r.id)).toEqual(['UC-01', 'UC-02']);
    data = await save(spec.id, { use_cases: [data.use_cases[1], { goal: 'Ask for help', actor: 'New customer' }] });
    expect(data.use_cases.map((r: { id: string }) => r.id)).toEqual(['UC-02', 'UC-03']);
  });

  it('offers a story those of approved specifications only (US-2102)', async () => {
    expect((await detail(story.id)).options.use_cases).toEqual([]);
    await approve(spec.id);
    expect((await detail(story.id)).options.use_cases).toEqual([
      { value: `${spec.code}/UC-02`, label: `${spec.code} UC-02: Prove my identity` },
      { value: `${spec.code}/UC-03`, label: `${spec.code} UC-03: Ask for help` },
    ]);
  });

  it('shows the ones no story covers on the specification and its Feature (US-2103)', async () => {
    await save(story.id, { use_cases: [`${spec.code}/UC-02`] });
    const left = [{ specId: spec.id, specCode: spec.code, id: 'UC-03', text: 'Ask for help' }];
    expect((await trace(spec.id)).uncoveredUseCases).toEqual(left);
    expect((await trace(feature.id)).uncoveredUseCases).toEqual(left);
    expect((await trace(story.id)).uncoveredUseCases).toBeNull();
    // Requirements are still counted on their own.
    expect((await trace(spec.id)).uncovered.map((u: { id: string }) => u.id)).toEqual(['FR-01']);
  });

  it('an export prints them in English and French (US-2103)', async () => {
    for (const [language, heading] of [['en', '## Use cases'], ['fr', '## Cas d’utilisation']] as const) {
      const res = await http().post(`/api/v1/projects/${project}/exports`).set(as(bea)).send({ itemId: spec.id, language });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.content).toContain(heading);
      expect(res.body.content).toContain('| UC-02 | Prove my identity | New customer |');
    }
  });

  it('a first AI draft of a specification proposes use cases, never their numbers (US-2103)', async () => {
    const fresh = await create(bea, 'functional_spec', 'Second specification', feature.id);
    const res = await http().post(`${items()}/${fresh.id}/ai/draft`).set(as(bea)).send({ fields: ['use_cases'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(Object.keys(res.body.proposed.use_cases[0]).sort()).toEqual(['actor', 'goal', 'result', 'steps']);
    expect((await detail(fresh.id)).version.data.use_cases).toBeUndefined();
  });
});

describe('specifications saved before use cases existed', () => {
  it('keep their form while in draft, and gain the section when reopened', async () => {
    const old = await create(bea, 'functional_spec', 'Older specification', feature.id);
    await asOwner((tx) => tx.$executeRaw`UPDATE item_versions SET form_version = ${FUNCTIONAL_SPEC_V1.version} WHERE item_id = ${old.id}::uuid`);
    await save(old.id, { context: 'Written before release 5.', requirements: [{ text: 'Keep me' }] });
    expect((await detail(old.id)).form.version).toBe(1);
    await approve(old.id);
    await http().post(`${items()}/${old.id}/reopen`).set(as(bea)).send({ comment: 'Add use cases' }).expect(201);
    const reopened = await detail(old.id);
    expect(reopened.form.version).toBe(2);
    expect(reopened.version.data).toMatchObject({ context: 'Written before release 5.', requirements: [{ id: 'FR-01', text: 'Keep me' }] });
    await save(old.id, { use_cases: [{ goal: 'New goal' }] });
  });
});
