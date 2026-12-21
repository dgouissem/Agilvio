/** Epic 2, F2.1: items are created, read and saved as drafts through their form. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addToProjects, apiRoleClient, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let po: string; // product owner of Acme's project (the company admin)
let requester: { userId: string; token: string };
let developer: { userId: string; token: string };
let globexAdmin: string;
let project: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const items = (p = project) => `/api/v1/projects/${p}/items`;

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  po = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  requester = await createPerson(owner, issuer, acme.tenantId, 'Rita');
  developer = await createPerson(owner, issuer, acme.tenantId, 'Dev');
  await addToProjects(owner, acme.tenantId, requester.userId, [project], ['requester']);
  await addToProjects(owner, acme.tenantId, developer.userId, [project], ['developer']);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

const draft = async (token: string, itemId: string) =>
  (await http().get(`${items()}/${itemId}`).set(as(token)).expect(200)).body;

describe('creating and reading items', () => {
  let first: string;

  it('a requester creates a business request with a title only, numbered per company', async () => {
    const res = await http().post(items()).set(as(requester.token)).send({ stage: 'business_request', title: ' Mobile account opening ' }).expect(201);
    expect(res.body).toMatchObject({ code: 'BR-0001', title: 'Mobile account opening', status: 'draft', ownerId: requester.userId });
    first = res.body.id;
    const second = await http().post(items()).set(as(po)).send({ stage: 'business_request', title: 'Second' }).expect(201);
    expect(second.body.code).toBe('BR-0002');
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.find((e) => e.action === 'item.created')).toMatchObject({ recordType: 'Item' });
  });

  it('returns the item with its form definition, lists and empty draft', async () => {
    const body = await draft(requester.token, first);
    expect(body.form).toMatchObject({ key: 'business_request', version: 1 });
    expect(body.form.fields.map((f: { key: string }) => f.key)).toContain('desired_outcome');
    expect(body.version).toMatchObject({ number: 1, revision: 1, data: {}, contentLanguage: 'en' });
    expect(body.lists.definition_of_ready).toHaveLength(6);
    expect(body.canEdit).toBe(true);
  });

  it('refuses a stage the role cannot write, and stages whose form is not built yet', async () => {
    await http().post(items()).set(as(developer.token)).send({ stage: 'business_request', title: 'No' }).expect(403);
    await http().post(items()).set(as(requester.token)).send({ stage: 'epic', title: 'No' }).expect(403);
    await http().post(items()).set(as(po)).send({ stage: 'epic', title: 'Later' }).expect(400, { code: 'FORM_NOT_AVAILABLE', stage: 'epic' });
    await http().post(items()).set(as(po)).send({ stage: 'business_request', title: '' }).expect(400);
  });

  it('view-only roles read items but cannot edit them', async () => {
    const list = await http().get(items()).set(as(developer.token)).expect(200);
    expect(list.body.map((i: { code: string }) => i.code)).toEqual(expect.arrayContaining(['BR-0001', 'BR-0002']));
    expect((await draft(developer.token, first)).canEdit).toBe(false);
  });

  it('another company can neither list nor open them', async () => {
    await http().get(items()).set(as(globexAdmin, globex.tenantId)).expect(404);
    await http().get(`${items(globex.projectIds[0])}/${first}`).set(as(globexAdmin, globex.tenantId)).expect(404);
  });
});

describe('saving a draft', () => {
  let itemId: string;
  const base = () => ({ revision: 1, title: 'Mobile account opening', ownerId: requester.userId, contributorIds: [], contentLanguage: 'fr', tags: ['mobile'] });

  beforeAll(async () => {
    const res = await http().post(items()).set(as(requester.token)).send({ stage: 'business_request', title: 'Mobile account opening' });
    itemId = res.body.id;
  });

  it('saves typed, checked data and raises the revision', async () => {
    const data = {
      problem: '38% of applicants abandon because they must visit a branch',
      urgency: 'high',
      benefit_types: ['revenue', 'customer_experience'],
      success_measures: [{ measure: 'Abandonment rate', today: '38%', target: '15%', by_when: '2027-06-30' }],
      in_scope: ['Current accounts for adults resident in France'],
      business_owner: requester.userId,
      attachments: [{ label: 'Survey', url: 'https://example.com/survey' }],
    };
    const res = await http().put(`${items()}/${itemId}/draft`).set(as(requester.token)).send({ ...base(), data }).expect(200);
    expect(res.body).toMatchObject({ revision: 2, data });
    const body = await draft(requester.token, itemId);
    expect(body.version).toMatchObject({ revision: 2, contentLanguage: 'fr', tags: ['mobile'], data });
    const events = await auditEvents(owner, acme.tenantId);
    expect(events[0]).toMatchObject({ action: 'item.draft_saved', recordId: itemId });
    expect(JSON.stringify(events[0].details)).not.toContain('abandon');
  });

  it('refuses a save based on an older revision (a colleague saved meanwhile)', async () => {
    const res = await http().put(`${items()}/${itemId}/draft`).set(as(requester.token)).send({ ...base(), data: {} }).expect(409);
    expect(res.body).toMatchObject({ code: 'DRAFT_CHANGED', revision: 2, savedBy: 'Rita' });
  });

  it('points each wrong value to its field', async () => {
    const res = await http()
      .put(`${items()}/${itemId}/draft`)
      .set(as(requester.token))
      .send({ ...base(), revision: 2, data: { urgency: 'urgent', requested_by: '2027-13-01', sponsor: developer.userId, colour: 'red' } })
      .expect(400);
    expect(res.body.fields).toEqual(
      expect.arrayContaining([
        { field: 'data.urgency', code: 'NOT_A_CHOICE' },
        { field: 'data.requested_by', code: 'NOT_A_DATE' },
        { field: 'data.colour', code: 'UNKNOWN_FIELD' },
      ]),
    );
    // A developer is a project member, so may be named as sponsor.
    expect(res.body.fields).not.toContainEqual({ field: 'data.sponsor', code: 'NOT_A_MEMBER' });
  });

  it('the owner must hold a role that writes this stage; contributors must be members', async () => {
    const res = await http()
      .put(`${items()}/${itemId}/draft`)
      .set(as(requester.token))
      .send({ ...base(), revision: 2, ownerId: developer.userId, contributorIds: [randomUUID()], data: {} })
      .expect(400);
    expect(res.body.fields).toEqual([
      { field: 'ownerId', code: 'ROLE_CANNOT_OWN' },
      { field: 'contributorIds.0', code: 'NOT_A_MEMBER' },
    ]);
  });

  it('only the owner and contributors edit the draft', async () => {
    await http().put(`${items()}/${itemId}/draft`).set(as(po)).send({ ...base(), revision: 2, data: {} }).expect(403, { code: 'NOT_AN_EDITOR' });
    await http().put(`${items()}/${itemId}/draft`).set(as(requester.token)).send({ ...base(), revision: 2, contributorIds: [acme.adminUserId], data: {} }).expect(200);
    await http().put(`${items()}/${itemId}/draft`).set(as(po)).send({ ...base(), revision: 3, contributorIds: [acme.adminUserId], data: { urgency: 'low' } }).expect(200);
    await http().put(`${items()}/${itemId}/draft`).set(as(developer.token)).send({ ...base(), revision: 4, data: {} }).expect(403);
  });

  it('items and versions can not be deleted, even by the API role', async () => {
    const db = await apiRoleClient();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(db.query('DELETE FROM items WHERE id = $1', [itemId])).rejects.toThrow(/permission denied/);
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  });
});

describe('company lists (US-204)', () => {
  it('a tenant admin edits the strategic goals; keys survive a rename', async () => {
    const first = await http().put('/api/v1/tenant/lists/strategic_goals').set(as(po)).send({ entries: [{ label: 'Digital first 2027' }, { label: 'Lower cost to serve' }] }).expect(200);
    const [digital, cost] = first.body.strategic_goals;
    expect(digital).toMatchObject({ label: 'Digital first 2027', key: expect.stringMatching(/^c-/) });
    const renamed = await http().put('/api/v1/tenant/lists/strategic_goals').set(as(po)).send({ entries: [{ key: cost.key, label: 'Cheaper to serve' }] }).expect(200);
    expect(renamed.body.strategic_goals).toEqual([{ key: cost.key, label: 'Cheaper to serve' }]);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events[0]).toMatchObject({ action: 'list.changed', recordType: 'TenantList' });
  });

  it('members read the lists; only tenant admins change them; unknown lists refused', async () => {
    const lists = await http().get('/api/v1/tenant/lists').set(as(requester.token)).expect(200);
    expect(lists.body.definition_of_ready[0]).toEqual({ key: 'clear_user_benefit' });
    await http().put('/api/v1/tenant/lists/strategic_goals').set(as(requester.token)).send({ entries: [] }).expect(403);
    await http().put('/api/v1/tenant/lists/colours').set(as(po)).send({ entries: [] }).expect(400);
  });

  it("each company has its own lists", async () => {
    const lists = await http().get('/api/v1/tenant/lists').set(as(globexAdmin, globex.tenantId)).expect(200);
    expect(lists.body.strategic_goals).toEqual([]);
  });
});

describe('form definitions', () => {
  it('are served to any signed-in member with the platform choice lists', async () => {
    const res = await http().get('/api/v1/forms').set(as(developer.token)).expect(200);
    expect(res.body.forms.map((f: { key: string }) => f.key)).toContain('business_request');
    expect(res.body.choiceLists.urgency).toEqual(['low', 'medium', 'high', 'critical']);
    await http().get('/api/v1/forms/business_request/1').set(as(developer.token)).expect(200);
    await http().get('/api/v1/forms/business_request/7').set(as(developer.token)).expect(404);
  });
});
