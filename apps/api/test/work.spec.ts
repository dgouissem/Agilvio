/**
 * Epic 4, F4.2: project dashboard (US-408), 12-stage navigator (US-409),
 * My work (US-410) and search (US-411).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let project: string;
let otherProject: string;
type Person = { userId: string; token: string };
let paula: Person; // Product Owner on both projects
let rita: Person; // Requester, first project only
let globexPerson: Person;

const http = () => request(app.getHttpServer());
const as = (who: Person, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${who.token}`, 'X-Tenant-Id': tenantId });
const items = (p = project) => `/api/v1/projects/${p}/items`;

const COMPLETE = (by: string) => ({
  description: 'Open an account from the phone.',
  problem: 'New customers wait five days and visit a branch to open an account today.',
  current_situation: 'Paper forms in branches.',
  desired_outcome: 'Accounts opened in under 10 minutes.',
  business_value: 'More customers.',
  impacted_groups: [{ group: 'New customers' }],
  in_scope: ['Mobile app'],
  urgency: 'medium',
  requester: by,
  business_owner: by,
});

async function create(who: Person, title: string, p = project, stage = 'business_request') {
  const res = await http().post(items(p)).set(as(who, who === globexPerson ? globex.tenantId : acme.tenantId)).send({ stage, title });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function save(who: Person, id: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}, p = project) {
  const d = (await http().get(`${items(p)}/${id}`).set(as(who)).expect(200)).body;
  await http()
    .put(`${items(p)}/${id}/draft`)
    .set(as(who))
    .send({ revision: d.version.revision, title: d.item.title, ownerId: d.item.ownerId, contentLanguage: 'en', data, ...extra })
    .expect(200);
}

let complete: string;
let partial: string;
let blocked: string;
let elsewhere: string;

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  [project, otherProject] = acme.projectIds;
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula Owner');
  await addToProjects(owner, acme.tenantId, paula.userId, [project, otherProject], ['product_owner']);
  rita = await createPerson(owner, issuer, acme.tenantId, 'Rita Requester');
  await addToProjects(owner, acme.tenantId, rita.userId, [project], ['requester']);
  globexPerson = await createPerson(owner, issuer, globex.tenantId, 'Gus Globex');
  await addToProjects(owner, globex.tenantId, globexPerson.userId, [globex.projectIds[0]], ['product_owner']);

  complete = await create(rita, 'Mobile account opening');
  await save(rita, complete, COMPLETE(rita.userId), { tags: ['regulatory'] });
  partial = await create(rita, 'Branch queue display');
  await save(rita, partial, { description: 'Only a start.' });
  blocked = await create(paula, 'Paper archive scan');
  await http().put(`${items()}/${blocked}/blocked`).set(as(paula)).send({ reason: 'Waiting on legal' }).expect(200);
  elsewhere = await create(paula, 'Mobile CRM sync', otherProject);
  await create(globexPerson, 'Mobile claims', globex.projectIds[0]);
  // Submitted, so Paula has a review waiting; made overdue by hand.
  await http().post(`${items()}/${complete}/submit`).set(as(rita)).send({ revision: 2, acceptWarnings: true }).expect(201);
  await owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    await tx.$executeRaw`UPDATE reviews SET due_at = now() - interval '2 days' WHERE item_id = ${complete}::uuid AND status = 'pending'`;
  });
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('project dashboard and navigator (US-408, US-409)', () => {
  it('counts items by stage and status, and keeps filled in apart from approved', async () => {
    const d = (await http().get(`/api/v1/projects/${project}/dashboard`).set(as(rita)).expect(200)).body;
    expect(d.totals).toMatchObject({ items: 3, inReview: 1, blocked: 1, approved: 0 });
    const stage1 = d.navigator[0];
    expect(stage1).toMatchObject({ stage: 'business_request', number: 1, total: 3, filledIn: 1, approved: 0, blocked: 1, done: false });
    expect(stage1.byStatus).toMatchObject({ draft: 2, in_review: 1 });
    expect(d.navigator).toHaveLength(12);
    // Stages 6 to 9 have their forms (release 3, F9.1, F10.1, F11.1, F12.1); the stages after them come later.
    expect(d.navigator[5]).toMatchObject({ stage: 'ux_ui_design', later: false });
    expect(d.navigator[6]).toMatchObject({ stage: 'technical_spec', later: false });
    expect(d.navigator[7]).toMatchObject({ stage: 'development_preparation', later: false });
    expect(d.navigator[8]).toMatchObject({ stage: 'test_strategy', later: false });
    // Stage 10 has its form since release 4 (F14.1).
    expect(d.navigator[9]).toMatchObject({ stage: 'implementation', later: false });
    expect(d.navigator[10]).toMatchObject({ stage: 'qa_validation', later: false });
    // Stage 12 has its form since F16.1: no stage is later any more.
    expect(d.navigator[11]).toMatchObject({ stage: 'acceptance_release', later: false });
  });

  it('lists blocked items with their reasons, overdue reviews and recent changes', async () => {
    const d = (await http().get(`/api/v1/projects/${project}/dashboard`).set(as(rita)).expect(200)).body;
    expect(d.blocked).toMatchObject([{ id: blocked, reason: 'Waiting on legal', ownerName: 'Paula Owner' }]);
    // Every Product Owner of the project is asked (the company admin is one too).
    expect(d.overdueReviews.length).toBe(d.totals.overdueReviews);
    expect(d.overdueReviews).toContainEqual(expect.objectContaining({ item: expect.objectContaining({ id: complete }), reviewerName: 'Paula Owner', kind: 'approver' }));
    expect(d.recent.map((r: { action: string }) => r.action)).toEqual(expect.arrayContaining(['submitted', 'blocked']));
  });

  it('is only for members of the project and of the company', async () => {
    await http().get(`/api/v1/projects/${otherProject}/dashboard`).set(as(rita)).expect(404);
    await http().get(`/api/v1/projects/${project}/dashboard`).set(as(globexPerson, globex.tenantId)).expect(404);
  });
});

describe('My work (US-410)', () => {
  it('gathers my drafts, reviews and mentions, soonest due first', async () => {
    await http()
      .post(`${items()}/${partial}/comments`)
      .set(as(paula))
      .send({ body: '@Rita can you finish this?', mentionIds: [rita.userId] })
      .expect(201);
    const ritas = (await http().get('/api/v1/me/work').set(as(rita)).expect(200)).body;
    expect(ritas.map((w: { type: string; item: { id: string } }) => `${w.type}:${w.item.id}`).sort()).toEqual(
      [`draft:${partial}`, `mention:${partial}`].sort(),
    );
    const paulas = (await http().get('/api/v1/me/work').set(as(paula)).expect(200)).body;
    // The overdue review comes first; drafts in both projects follow.
    expect(paulas[0]).toMatchObject({ type: 'approve', item: { id: complete }, overdue: true });
    expect(paulas.map((w: { item: { id: string } }) => w.item.id)).toEqual(expect.arrayContaining([blocked, elsewhere]));
  });
});

describe('search (US-411)', () => {
  const search = (who: Person, query: Record<string, string>, tenantId = acme.tenantId) =>
    http().get('/api/v1/items/search').query(query).set(as(who, tenantId)).expect(200);

  it('finds by words in the title or code, only in my projects and company', async () => {
    const paulas = (await search(paula, { q: 'mobile' })).body;
    expect(paulas.items.map((i: { id: string }) => i.id).sort()).toEqual([complete, elsewhere].sort());
    const ritas = (await search(rita, { q: 'mobile' })).body;
    expect(ritas.items.map((i: { id: string }) => i.id)).toEqual([complete]);
    const gus = (await search(globexPerson, { q: 'mobile' }, globex.tenantId)).body;
    expect(gus.items.map((i: { title: string }) => i.title)).toEqual(['Mobile claims']);
  });

  it('filters by type, status, owner, tag and blocked', async () => {
    const ids = async (q: Record<string, string>) => (await search(paula, q)).body.items.map((i: { id: string }) => i.id).sort();
    expect(await ids({ status: 'in_review' })).toEqual([complete]);
    expect(await ids({ ownerId: paula.userId })).toEqual([blocked, elsewhere].sort());
    expect(await ids({ tag: 'regulatory' })).toEqual([complete]);
    expect(await ids({ blocked: 'true' })).toEqual([blocked]);
    expect(await ids({ stage: 'epic' })).toEqual([]);
    expect(await ids({ projectId: otherProject })).toEqual([elsewhere]);
  });

  it('pages on the server', async () => {
    const first = (await search(paula, { pageSize: '2', page: '1' })).body;
    const second = (await search(paula, { pageSize: '2', page: '2' })).body;
    expect(first.total).toBe(4);
    expect(first.items).toHaveLength(2);
    expect(second.items).toHaveLength(2);
    expect(new Set([...first.items, ...second.items].map((i: { id: string }) => i.id)).size).toBe(4);
  });

  it('refuses a project I am not in, without saying whether it exists', async () => {
    expect((await search(rita, { projectId: otherProject })).body.items).toEqual([]);
    expect((await search(rita, { projectId: randomUUID() })).body.total).toBe(0);
    await http().get('/api/v1/items/search').query({ pageSize: '500' }).set(as(rita)).expect(400);
  });
});
