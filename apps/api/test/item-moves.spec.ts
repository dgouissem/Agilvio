/** Epic 2, F2.4: statuses, locked versions, Blocked, Reopen and versions (US-211 to US-214). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { addToProjects, apiRoleClient, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let po: { userId: string; token: string };
let requester: { userId: string; token: string };
let developer: { userId: string; token: string };
let globexAdmin: string;
let project: string;
let itemId: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const item = (id = itemId) => `/api/v1/projects/${project}/items/${id}`;

const COMPLETE = () => ({
  description: 'Open an account from the phone.',
  problem: 'New customers wait five days and visit a branch to open an account today.',
  current_situation: 'Paper forms in branches.',
  desired_outcome: 'Accounts opened in under 10 minutes.',
  business_value: 'More customers.',
  impacted_groups: [{ group: 'New customers' }],
  in_scope: ['Mobile app'],
  urgency: 'medium',
  requester: requester.userId,
  business_owner: requester.userId,
});

async function get(token = requester.token, id = itemId) {
  return (await http().get(item(id)).set(as(token)).expect(200)).body;
}

async function save(data: Record<string, unknown>, token = requester.token, id = itemId) {
  const current = await get(token, id);
  return http()
    .put(`${item(id)}/draft`)
    .set(as(token))
    .send({ revision: current.version.revision, title: current.item.title, ownerId: current.item.ownerId, contentLanguage: 'en', data });
}

/** Runs one statement as the database role the API uses, inside Acme. */
async function asApiRole(sql: string) {
  const db = await apiRoleClient();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
    await db.query(sql, [itemId]);
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
}

/** What a review decision will do (Epic 3): called the way reviews will call it. */
async function decideAs(userId: string, move: 'approve' | 'request_changes' | 'reject', id = itemId) {
  const ctx = { tenantId: acme.tenantId, userId, correlationId: randomUUID() } as never;
  await app.get(TenantDb).withTenant(ctx, async (tx) => {
    const loaded = await app.get(ItemsService).load(tx, project, id);
    await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, move, 'Looks good');
  });
}

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  po = await createPerson(owner, issuer, acme.tenantId, 'Paula');
  requester = await createPerson(owner, issuer, acme.tenantId, 'Rita');
  developer = await createPerson(owner, issuer, acme.tenantId, 'Dev');
  await addToProjects(owner, acme.tenantId, po.userId, [project], ['product_owner']);
  await addToProjects(owner, acme.tenantId, requester.userId, [project], ['requester']);
  await addToProjects(owner, acme.tenantId, developer.userId, [project], ['developer']);
  const created = await http().post(`/api/v1/projects/${project}/items`).set(as(requester.token)).send({ stage: 'business_request', title: 'Mobile account opening' }).expect(201);
  itemId = created.body.id;
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('submit (US-211)', () => {
  it('a new draft shows Submit to its owner only', async () => {
    expect((await get()).moves).toEqual({ submit: true, withdraw: false, reopen: false, block: true });
    expect((await get(po.token)).moves).toMatchObject({ submit: false, block: true });
    expect((await get(developer.token)).moves).toEqual({ submit: false, withdraw: false, reopen: false, block: false });
  });

  it('errors stop Submit and are returned with the warnings', async () => {
    const res = await http().post(`${item()}/submit`).set(as(requester.token)).send({ revision: 1 }).expect(422);
    expect(res.body.code).toBe('CHECKS_FAILED');
    expect(res.body.errors).toContainEqual({ check: 'required', field: 'problem' });
  });

  it('warnings need to be accepted; a stale revision is refused', async () => {
    expect((await save({ ...COMPLETE(), desired_outcome: 'Happier customers.' })).status).toBe(200);
    await http().post(`${item()}/submit`).set(as(requester.token)).send({ revision: 1 }).expect(409, { code: 'DRAFT_CHANGED', revision: 2 });
    const res = await http().post(`${item()}/submit`).set(as(requester.token)).send({ revision: 2 }).expect(409);
    expect(res.body).toMatchObject({ code: 'CHECKS_WARNINGS', warnings: [{ check: 'no_measurable_outcome', field: 'success_measures' }] });
  });

  it('only people writing the version, with a role that writes the stage, may submit', async () => {
    await http().post(`${item()}/submit`).set(as(developer.token)).send({ revision: 2, acceptWarnings: true }).expect(403);
    await http().post(`${item()}/submit`).set(as(po.token)).send({ revision: 2, acceptWarnings: true }).expect(403, { code: 'NOT_AN_EDITOR' });
    await http().post(`${item(randomUUID())}/submit`).set(as(requester.token)).send({ revision: 2 }).expect(404);
  });

  it('moves to In review with a comment, recorded in history and the audit log', async () => {
    const res = await http()
      .post(`${item()}/submit`)
      .set(as(requester.token))
      .send({ revision: 2, acceptWarnings: true, comment: 'Ready for a look' })
      .expect(201);
    expect(res.body.status).toBe('in_review');
    const body = await get();
    expect(body.item.status).toBe('in_review');
    expect(body.version).toMatchObject({ number: 1, status: 'in_review' });
    expect(body.canEdit).toBe(false);
    expect(body.moves).toMatchObject({ submit: false, withdraw: true });
    expect(body.history[0]).toMatchObject({ action: 'submitted', fromStatus: 'draft', toStatus: 'in_review', comment: 'Ready for a look', actorName: 'Rita', versionNumber: 1 });
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.find((e) => e.action === 'item.submitted')).toMatchObject({ actorUserId: requester.userId, recordId: itemId });
  });

  it('a version in review is locked, also for the database role the API uses', async () => {
    const res = await save(COMPLETE());
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'NOT_EDITABLE', status: 'in_review' });
    await expect(asApiRole(`UPDATE item_versions SET data = '{"problem":"changed behind the screen"}' WHERE item_id = $1`)).rejects.toThrow(/can not be changed/);
  });

  it('keeps the company lists the version was written against', async () => {
    const version = await http().get(`${item()}/versions/1`).set(as(requester.token)).expect(200);
    expect(version.body.lists.definition_of_ready).toHaveLength(6);
    expect(version.body.form).toMatchObject({ key: 'business_request', version: 1 });
  });

  it('refuses moves that are not allowed from the current status', async () => {
    await http().post(`${item()}/submit`).set(as(requester.token)).send({ revision: 2 }).expect(409, { code: 'MOVE_NOT_ALLOWED', move: 'submit', status: 'in_review' });
    await http().post(`${item()}/reopen`).set(as(requester.token)).send({}).expect(409, { code: 'MOVE_NOT_ALLOWED', move: 'reopen', status: 'in_review' });
  });

  it('withdraw makes it a draft again', async () => {
    await http().post(`${item()}/withdraw`).set(as(requester.token)).send({ comment: 'One more thing' }).expect(201);
    const body = await get();
    expect(body.version.status).toBe('draft');
    expect(body.canEdit).toBe(true);
    expect((await save(COMPLETE())).status).toBe(200);
  });
});

describe('Blocked (US-212)', () => {
  it('needs a reason; shows on the item and in the list; cleared by a writer', async () => {
    await http().put(`${item()}/blocked`).set(as(po.token)).send({ reason: '  ' }).expect(400);
    await http().put(`${item()}/blocked`).set(as(developer.token)).send({ reason: 'Waiting' }).expect(403);
    await http().put(`${item()}/blocked`).set(as(po.token)).send({ reason: 'Waiting for the legal review' }).expect(200);
    const list = await http().get(`/api/v1/projects/${project}/items`).set(as(developer.token)).expect(200);
    expect(list.body.find((i: { id: string }) => i.id === itemId)).toMatchObject({ blockedReason: 'Waiting for the legal review' });
    expect((await get()).history[0]).toMatchObject({ action: 'blocked', comment: 'Waiting for the legal review', actorName: 'Paula' });
    await http().delete(`${item()}/blocked`).set(as(requester.token)).expect(200);
    const body = await get();
    expect(body.item.blockedReason).toBeNull();
    expect(body.history[0].action).toBe('unblocked');
  });
});

describe('Reopen and versions (US-213, US-214)', () => {
  it('reopen is for the owner of an approved item; it starts version 2 from version 1', async () => {
    const revision = (await get()).version.revision;
    await http().post(`${item()}/submit`).set(as(requester.token)).send({ revision }).expect(201);
    await decideAs(po.userId, 'approve');
    expect((await get()).item.status).toBe('approved');
    expect((await get()).moves.reopen).toBe(true);
    await http().post(`${item()}/reopen`).set(as(po.token)).send({}).expect(403, { code: 'OWNER_ONLY' });

    const res = await http().post(`${item()}/reopen`).set(as(requester.token)).send({ comment: 'New regulation' }).expect(201);
    expect(res.body).toEqual({ status: 'draft', versionNumber: 2 });
    const body = await get();
    expect(body.version).toMatchObject({ number: 2, status: 'draft', revision: 1 });
    expect(body.version.data.problem).toBe(COMPLETE().problem);
    expect(body.versions.map((v: { number: number; status: string }) => [v.number, v.status])).toEqual([
      [1, 'approved'],
      [2, 'draft'],
    ]);
    expect(body.history[0]).toMatchObject({ action: 'reopened', fromStatus: 'approved', toStatus: 'draft', versionNumber: 2 });
  });

  it('the approved version stays as it was while version 2 changes', async () => {
    expect((await save({ ...COMPLETE(), problem: 'A new regulation asks for identity checks within 24 hours of opening the account.' })).status).toBe(200);
    const v1 = await http().get(`${item()}/versions/1`).set(as(developer.token)).expect(200);
    const v2 = await http().get(`${item()}/versions/2`).set(as(developer.token)).expect(200);
    expect(v1.body.data.problem).toBe(COMPLETE().problem);
    expect(v2.body.data.problem).toMatch(/new regulation/);
    await http().get(`${item()}/versions/3`).set(as(developer.token)).expect(404);
  });

  it('version 1 becomes Superseded once version 2 is approved', async () => {
    const revision = (await get()).version.revision;
    await http().post(`${item()}/submit`).set(as(requester.token)).send({ revision }).expect(201);
    await decideAs(po.userId, 'approve');
    const body = await get();
    expect(body.versions.map((v: { status: string }) => v.status)).toEqual(['superseded', 'approved']);
    expect(body.history.map((h: { action: string }) => h.action).slice(0, 3)).toEqual(['approved', 'superseded', 'submitted']);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.find((e) => e.action === 'item.superseded')).toMatchObject({ recordId: itemId });
  });

  it('a rejected item can not be reopened or submitted', async () => {
    const other = await http().post(`/api/v1/projects/${project}/items`).set(as(requester.token)).send({ stage: 'business_request', title: 'Paper statements' }).expect(201);
    expect((await save(COMPLETE(), requester.token, other.body.id)).status).toBe(200);
    await http().post(`${item(other.body.id)}/submit`).set(as(requester.token)).send({ revision: 2 }).expect(201);
    await decideAs(po.userId, 'reject', other.body.id);
    await http().post(`${item(other.body.id)}/reopen`).set(as(requester.token)).send({}).expect(409);
    await http().post(`${item(other.body.id)}/withdraw`).set(as(requester.token)).send({}).expect(409);
    expect((await get(requester.token, other.body.id)).moves).toMatchObject({ submit: false, withdraw: false, reopen: false });
  });

  it('history can not be changed or deleted', async () => {
    await expect(asApiRole('DELETE FROM item_history WHERE item_id = $1')).rejects.toThrow(/permission denied/);
    await expect(asApiRole("UPDATE item_history SET comment = 'x' WHERE item_id = $1")).rejects.toThrow(/permission denied/);
  });

  it('another company sees none of it', async () => {
    const other = `/api/v1/projects/${globex.projectIds[0]}/items/${itemId}`;
    await http().get(`${other}/versions/1`).set(as(globexAdmin, globex.tenantId)).expect(404);
    await http().post(`${other}/reopen`).set(as(globexAdmin, globex.tenantId)).send({}).expect(404);
    await http().put(`${other}/blocked`).set(as(globexAdmin, globex.tenantId)).send({ reason: 'x' }).expect(404);
  });
});
