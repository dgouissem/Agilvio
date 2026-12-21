/**
 * Epic 4, F4.3: traceability. Up and down through the forms' parent links
 * (US-412), requirements no story covers (US-413), other typed links
 * (US-414).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addToProjects, apiRoleClient, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let project: string;
let otherProject: string;
type Person = { userId: string; token: string };
let paula: Person; // Product Owner
let bea: Person; // Business Analyst
let dev: Person; // Developer (view only)
let gus: Person; // Globex

const http = () => request(app.getHttpServer());
const as = (who: Person, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${who.token}`, 'X-Tenant-Id': tenantId });
const items = (p = project) => `/api/v1/projects/${p}/items`;

async function create(who: Person, stage: string, title: string, parentId?: string, p = project) {
  const res = await http().post(items(p)).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}

async function save(who: Person, id: string, data: Record<string, unknown>) {
  const d = (await http().get(`${items()}/${id}`).set(as(who)).expect(200)).body;
  const res = await http()
    .put(`${items()}/${id}/draft`)
    .set(as(who))
    .send({ revision: d.version.revision, title: d.item.title, ownerId: d.item.ownerId, contentLanguage: 'en', data: { ...d.version.data, ...data } });
  expect(res.status).toBe(200);
}

const trace = async (id: string, who: Person = bea) => (await http().get(`${items()}/${id}/trace`).set(as(who)).expect(200)).body;
const codes = (nodes: { code: string; children: unknown[] }[]): unknown[] =>
  nodes.map((n) => (n.children.length ? { [n.code]: codes(n.children as never) } : n.code));

let request1: { id: string; code: string };
let epic: { id: string; code: string };
let feature: { id: string; code: string };
let spec: { id: string; code: string };
let story: { id: string; code: string };
let other: { id: string; code: string };

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  [project, otherProject] = acme.projectIds;
  const person = async (name: string, role: string) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project, otherProject], [role]);
    return p;
  };
  paula = await person('Paula Owner', 'product_owner');
  bea = await person('Bea Analyst', 'business_analyst');
  dev = await person('Dev Eloper', 'developer');
  gus = await createPerson(owner, issuer, globex.tenantId, 'Gus Globex');
  await addToProjects(owner, globex.tenantId, gus.userId, [globex.projectIds[0]], ['product_owner']);

  request1 = await create(paula, 'business_request', 'Mobile account opening');
  epic = await create(paula, 'epic', 'Digital onboarding', request1.id);
  feature = await create(bea, 'feature', 'Identity check', epic.id);
  spec = await create(bea, 'functional_spec', 'Identity check specification', feature.id);
  await save(bea, spec.id, { requirements: [{ text: 'Scan the ID card' }, { text: 'Take a selfie' }, { text: 'Check the address' }] });
  story = await create(bea, 'user_story', 'Scan my ID card', feature.id);
  await save(bea, story.id, { requirements: [`${spec.code}/FR-01`] });
  other = await create(paula, 'business_request', 'Branch closures');
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('following links up and down (US-412)', () => {
  it('goes from a story up to the request', async () => {
    const t = await trace(story.id);
    expect(codes(t.up)).toEqual([{ [feature.code]: [{ [epic.code]: [request1.code] }] }]);
    expect(t.down).toEqual([]);
  });

  it('goes from the request down to the story', async () => {
    const t = await trace(request1.id);
    expect(t.up).toEqual([]);
    expect(codes(t.down)).toEqual([{ [epic.code]: [{ [feature.code]: [spec.code, story.code] }] }]);
  });

  it('shows a Feature both ways', async () => {
    const t = await trace(feature.id);
    expect(codes(t.up)).toEqual([{ [epic.code]: [request1.code] }]);
    expect(codes(t.down)).toEqual([spec.code, story.code]);
  });
});

describe('requirements no story covers (US-413)', () => {
  it('lists them on the specification and on its Feature', async () => {
    const onSpec = (await trace(spec.id)).uncovered.map((u: { id: string }) => u.id);
    expect(onSpec).toEqual(['FR-02', 'FR-03']);
    const onFeature = (await trace(feature.id)).uncovered;
    expect(onFeature).toEqual([
      { specId: spec.id, specCode: spec.code, id: 'FR-02', text: 'Take a selfie' },
      { specId: spec.id, specCode: spec.code, id: 'FR-03', text: 'Check the address' },
    ]);
    expect((await trace(epic.id, paula)).uncovered).toBeNull();
  });

  it('clears once a story points to the requirement', async () => {
    const second = await create(bea, 'user_story', 'Take a selfie', feature.id);
    await save(bea, second.id, { requirements: [`${spec.code}/FR-02`, `${spec.code}/FR-03`] });
    expect((await trace(spec.id)).uncovered).toEqual([]);
  });
});

describe('other links (US-414)', () => {
  let linkId: string;

  it('records the type and both ends, and shows the link from both sides', async () => {
    const res = await http().post(`${items()}/${other.id}/links`).set(as(paula)).send({ toItemId: request1.id, type: 'depends_on' }).expect(201);
    linkId = res.body.id;
    expect((await trace(other.id, paula)).links).toMatchObject([{ id: linkId, type: 'depends_on', direction: 'out', item: { id: request1.id } }]);
    expect((await trace(request1.id, paula)).links).toMatchObject([{ id: linkId, type: 'depends_on', direction: 'in', item: { id: other.id } }]);
  });

  it('allows many links between many items, but not the same one twice or to itself', async () => {
    await http().post(`${items()}/${other.id}/links`).set(as(paula)).send({ toItemId: request1.id, type: 'depends_on' }).expect(409, { code: 'ALREADY_LINKED' });
    await http().post(`${items()}/${other.id}/links`).set(as(paula)).send({ toItemId: request1.id, type: 'relates_to' }).expect(201);
    await http().post(`${items()}/${other.id}/links`).set(as(paula)).send({ toItemId: epic.id, type: 'relates_to' }).expect(201);
    await http().post(`${items()}/${other.id}/links`).set(as(paula)).send({ toItemId: other.id, type: 'relates_to' }).expect(400);
    await http().post(`${items()}/${other.id}/links`).set(as(paula)).send({ toItemId: request1.id, type: 'blocks' }).expect(400);
    expect((await trace(other.id, paula)).links).toHaveLength(3);
  });

  it('keeps links inside one project and one company', async () => {
    const elsewhere = await create(paula, 'business_request', 'Elsewhere', undefined, otherProject);
    await http().post(`${items()}/${other.id}/links`).set(as(paula)).send({ toItemId: elsewhere.id, type: 'relates_to' }).expect(404);
    await http().get(`${items()}/${other.id}/trace`).set(as(gus, globex.tenantId)).expect(404);
    const api = await apiRoleClient();
    try {
      await api.query('BEGIN');
      await api.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(
        api.query('INSERT INTO item_links (id, tenant_id, from_item_id, to_item_id, type, created_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)', [
          acme.tenantId,
          other.id,
          elsewhere.id,
          'relates_to',
          paula.userId,
        ]),
      ).rejects.toThrow(/different projects/);
    } finally {
      await api.query('ROLLBACK');
      await api.end();
    }
  });

  it('lets view-only roles follow links but not add or remove them', async () => {
    const t = await trace(other.id, dev);
    expect(t.canEdit).toBe(false);
    await http().post(`${items()}/${other.id}/links`).set(as(dev)).send({ toItemId: epic.id, type: 'depends_on' }).expect(403);
    await http().delete(`${items()}/${other.id}/links/${linkId}`).set(as(dev)).expect(403);
  });

  it('removes a link from either end and writes the audit log', async () => {
    await http().delete(`${items()}/${request1.id}/links/${linkId}`).set(as(paula)).expect(200);
    expect((await trace(other.id, paula)).links.map((l: { type: string }) => l.type)).not.toContain('depends_on');
    const actions = (await auditEvents(owner, acme.tenantId)).map((e) => e.action);
    expect(actions).toContain('item_link.added');
    expect(actions).toContain('item_link.removed');
  });
});
