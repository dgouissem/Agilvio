/**
 * US-407: risks, dependencies and decisions as shared records. One raised on
 * an Epic shows on its Features and their stories; records never cross
 * projects or companies.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
let dev: Person; // DevOps Engineer (view only; Developers write stage 10 since release 4)
let globexAdmin: string;

const http = () => request(app.getHttpServer());
const as = (who: Person | string, tenantId = acme.tenantId) => ({
  Authorization: `Bearer ${typeof who === 'string' ? who : who.token}`,
  'X-Tenant-Id': tenantId,
});
const base = (p = project) => `/api/v1/projects/${p}`;

let epic: string;
let feature: string;
let story: string;
let otherItem: string;

async function item(who: Person, stage: string, title: string, parentId?: string, p = project) {
  const res = await http().post(`${base(p)}/items`).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

const recordsOf = async (itemId: string, who: Person = bea) => (await http().get(`${base()}/items/${itemId}/records`).set(as(who)).expect(200)).body;

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  [project, otherProject] = acme.projectIds;
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  const person = async (name: string, role: string) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project, otherProject], [role]);
    return p;
  };
  paula = await person('Paula Owner', 'product_owner');
  bea = await person('Bea Analyst', 'business_analyst');
  dev = await person('Dev Ops', 'devops_engineer');
  const request1 = await item(paula, 'business_request', 'Mobile account opening');
  epic = await item(paula, 'epic', 'Digital onboarding', request1);
  feature = await item(bea, 'feature', 'Identity check', epic);
  story = await item(bea, 'user_story', 'Scan my ID card', feature);
  otherItem = await item(paula, 'business_request', 'Elsewhere', undefined, otherProject);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('shared records (US-407)', () => {
  let risk: string;

  it('raises a risk on an Epic, with a company code', async () => {
    const res = await http()
      .post(`${base()}/items/${epic}/records`)
      .set(as(paula))
      .send({ kind: 'risk', title: 'Camera quality poor on old phones', likelihood: 'medium', impact: 'high', ownerId: bea.userId, mitigation: 'Manual upload fallback' })
      .expect(201);
    risk = res.body.id;
    expect(res.body).toMatchObject({ code: 'RISK-0001', status: 'open', ownerName: 'Bea Analyst', likelihood: 'medium' });
    const mine = await recordsOf(epic, paula);
    expect(mine.direct.map((r: { code: string }) => r.code)).toEqual(['RISK-0001']);
    expect(mine.canEdit).toBe(true);
  });

  it('shows it on the Feature and the story below, naming where it comes from', async () => {
    const onFeature = await recordsOf(feature);
    expect(onFeature.direct).toEqual([]);
    expect(onFeature.inherited).toMatchObject([{ code: 'RISK-0001', via: [{ id: epic }] }]);
    const onStory = await recordsOf(story);
    expect(onStory.inherited.map((r: { code: string }) => r.code)).toEqual(['RISK-0001']);
  });

  it('links the same record to another item; it is then the item’s own', async () => {
    await http().post(`${base()}/items/${feature}/records/${risk}`).set(as(bea)).expect(201);
    await http().post(`${base()}/items/${feature}/records/${risk}`).set(as(bea)).expect(409, { code: 'ALREADY_LINKED' });
    const onFeature = await recordsOf(feature);
    expect(onFeature.direct.map((r: { code: string }) => r.code)).toEqual(['RISK-0001']);
    expect(onFeature.inherited).toEqual([]);
    // The story inherits it once, through both parents.
    const onStory = await recordsOf(story);
    expect(onStory.inherited).toHaveLength(1);
    expect(onStory.inherited[0].via.map((v: { id: string }) => v.id).sort()).toEqual([epic, feature].sort());
  });

  it('changes and closes a record; every item sees the change', async () => {
    await http().patch(`${base()}/records/${risk}`).set(as(bea)).send({ status: 'closed', mitigation: 'Fallback shipped' }).expect(200);
    expect((await recordsOf(epic, paula)).direct[0]).toMatchObject({ status: 'closed', mitigation: 'Fallback shipped' });
    expect((await recordsOf(story)).inherited[0].status).toBe('closed');
  });

  it('keeps risk fields for risks, and dates for dependencies and decisions', async () => {
    await http().post(`${base()}/items/${feature}/records`).set(as(bea)).send({ kind: 'dependency', title: 'Vendor sandbox', impact: 'high' }).expect(400);
    const dep = await http()
      .post(`${base()}/items/${feature}/records`)
      .set(as(bea))
      .send({ kind: 'dependency', title: 'Vendor sandbox access', dueDate: '2027-03-01' })
      .expect(201);
    expect(dep.body).toMatchObject({ code: 'DEP-0001', dueDate: '2027-03-01', likelihood: null });
    const dec = await http().post(`${base()}/items/${feature}/records`).set(as(bea)).send({ kind: 'decision', title: 'Selfie check moves to phase 2' }).expect(201);
    expect(dec.body.code).toBe('DEC-0001');
  });

  it('unlinks without deleting: the record stays in the project list', async () => {
    await http().delete(`${base()}/items/${feature}/records/${risk}`).set(as(bea)).expect(200);
    const all = (await http().get(`${base()}/records`).set(as(dev)).expect(200)).body;
    expect(all.find((r: { id: string }) => r.id === risk).items.map((i: { id: string }) => i.id)).toEqual([epic]);
    expect(all.map((r: { code: string }) => r.code).sort()).toEqual(['DEC-0001', 'DEP-0001', 'RISK-0001']);
  });

  it('lets view-only roles read but not add, change or link', async () => {
    expect((await recordsOf(feature, dev)).canEdit).toBe(false);
    await http().post(`${base()}/items/${feature}/records`).set(as(dev)).send({ kind: 'risk', title: 'No' }).expect(403);
    await http().post(`${base()}/items/${feature}/records/${risk}`).set(as(dev)).expect(403);
    await http().patch(`${base()}/records/${risk}`).set(as(dev)).send({ title: 'No' }).expect(403);
  });

  it('links only records and items of the same project', async () => {
    await http().post(`${base(otherProject)}/items/${otherItem}/records/${risk}`).set(as(paula)).expect(404);
    await http().post(`${base()}/items/${otherItem}/records/${risk}`).set(as(paula)).expect(404);
  });

  it('refuses an owner who is not on the project', async () => {
    await http().patch(`${base()}/records/${risk}`).set(as(paula)).send({ ownerId: randomUUID() }).expect(400);
  });

  it('is invisible to another company', async () => {
    await http().get(`${base()}/records`).set(as(globexAdmin, globex.tenantId)).expect(404);
    await http().get(`${base()}/items/${epic}/records`).set(as(globexAdmin, globex.tenantId)).expect(404);
  });

  it('the database refuses deleting a record and linking across projects', async () => {
    const api = await apiRoleClient();
    const inCompany = async (sql: string, params: unknown[]) => {
      await api.query('BEGIN');
      try {
        await api.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
        await api.query(sql, params);
      } finally {
        await api.query('ROLLBACK');
      }
    };
    try {
      await expect(inCompany('DELETE FROM project_records WHERE id = $1', [risk])).rejects.toThrow(/permission denied/);
      await expect(
        inCompany('INSERT INTO record_links (tenant_id, record_id, item_id, linked_by) VALUES ($1, $2, $3, $4)', [acme.tenantId, risk, otherItem, paula.userId]),
      ).rejects.toThrow(/different projects/);
    } finally {
      await api.end();
    }
  });

  it('writes every change to the audit log', async () => {
    const actions = (await auditEvents(owner, acme.tenantId)).filter((e) => e.recordType === 'ProjectRecord').map((e) => e.action);
    expect(new Set(actions)).toEqual(new Set(['record.created', 'record.linked', 'record.closed', 'record.unlinked']));
  });
});
