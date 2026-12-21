/** Epic 2, F2.5: comments on items and fields (US-215), mentions that notify (US-216). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addToProjects, apiRoleClient, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let po: { userId: string; token: string };
let requester: { userId: string; token: string };
let developer: { userId: string; token: string };
let outsider: { userId: string; token: string };
let globexAdmin: string;
let project: string;
let itemId: string;
let threadId: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const comments = (id = itemId) => `/api/v1/projects/${project}/items/${id}/comments`;

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB', 'PAY']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  po = await createPerson(owner, issuer, acme.tenantId, 'Paula');
  requester = await createPerson(owner, issuer, acme.tenantId, 'Rita');
  developer = await createPerson(owner, issuer, acme.tenantId, 'Dev');
  outsider = await createPerson(owner, issuer, acme.tenantId, 'Otto');
  await addToProjects(owner, acme.tenantId, po.userId, [project], ['product_owner']);
  await addToProjects(owner, acme.tenantId, requester.userId, [project], ['requester']);
  await addToProjects(owner, acme.tenantId, developer.userId, [project], ['developer']);
  // Otto works on another project of the same company.
  await addToProjects(owner, acme.tenantId, outsider.userId, [acme.projectIds[1]], ['product_owner']);
  const created = await http().post(`/api/v1/projects/${project}/items`).set(as(requester.token)).send({ stage: 'business_request', title: 'Mobile account opening' }).expect(201);
  itemId = created.body.id;
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('comments (US-215)', () => {
  it('a reviewer comments on one field; it is listed with its field and author', async () => {
    const res = await http()
      .post(comments())
      .set(as(po.token))
      .send({ body: '  What does "branch" cover here? ', field: 'current_situation' })
      .expect(201);
    expect(res.body).toMatchObject({ field: 'current_situation', body: 'What does "branch" cover here?', authorName: 'Paula', versionNumber: 1, resolvedAt: null });
    threadId = res.body.id;
    const list = await http().get(comments()).set(as(developer.token)).expect(200);
    expect(list.body).toHaveLength(1);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.find((e) => e.action === 'comment.added')).toMatchObject({ recordType: 'Comment', recordId: threadId });
  });

  it('comments on the whole item, and replies that sit with their comment', async () => {
    await http().post(comments()).set(as(requester.token)).send({ body: 'Thanks for looking.' }).expect(201);
    const reply = await http().post(comments()).set(as(requester.token)).send({ body: 'Branches and agencies.', parentId: threadId }).expect(201);
    expect(reply.body).toMatchObject({ parentId: threadId, field: 'current_situation' });
    const nested = await http().post(comments()).set(as(po.token)).send({ body: 'No', parentId: reply.body.id }).expect(400);
    expect(nested.body.fields).toEqual([{ field: 'parentId', code: 'REPLY_TO_REPLY' }]);
  });

  it('refuses unknown fields, empty text and view-only roles', async () => {
    await http().post(comments()).set(as(po.token)).send({ body: 'x', field: 'nope' }).expect(400);
    await http().post(comments()).set(as(po.token)).send({ body: '   ' }).expect(400);
    await http().post(comments()).set(as(developer.token)).send({ body: 'Can I?' }).expect(403);
  });

  it('a thread is resolved and reopened at its first comment; both audited', async () => {
    const resolved = await http().post(`${comments()}/${threadId}/resolve`).set(as(requester.token)).expect(201);
    expect(resolved.body).toMatchObject({ resolvedByName: 'Rita' });
    expect(resolved.body.resolvedAt).not.toBeNull();
    const reopened = await http().post(`${comments()}/${threadId}/reopen`).set(as(po.token)).expect(201);
    expect(reopened.body).toMatchObject({ resolvedAt: null, resolvedByName: null });
    const reply = (await http().get(comments()).set(as(po.token))).body.find((c: { parentId: string | null }) => c.parentId);
    await http().post(`${comments()}/${reply.id}/resolve`).set(as(po.token)).expect(409, { code: 'RESOLVE_THREAD_START' });
    await http().post(`${comments()}/${threadId}/resolve`).set(as(developer.token)).expect(403);
    const actions = (await auditEvents(owner, acme.tenantId)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['comment.resolved', 'comment.reopened']));
  });

  it('the text of a comment can not be rewritten or deleted, even by the API role', async () => {
    const db = await apiRoleClient();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(db.query(`UPDATE comments SET body = 'edited' WHERE id = $1`, [threadId])).rejects.toThrow(/permission denied/);
    } finally {
      await db.query('ROLLBACK');
    }
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(db.query('DELETE FROM comments WHERE id = $1', [threadId])).rejects.toThrow(/permission denied/);
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  });

  it('another company sees none of it', async () => {
    const other = `/api/v1/projects/${globex.projectIds[0]}/items/${itemId}/comments`;
    await http().get(other).set(as(globexAdmin, globex.tenantId)).expect(404);
    await http().post(other).set(as(globexAdmin, globex.tenantId)).send({ body: 'hi' }).expect(404);
  });
});

describe('mentions (US-216)', () => {
  it('a mentioned project member gets a notification; the author does not', async () => {
    await http()
      .post(comments())
      .set(as(po.token))
      .send({ body: '@Rita and @Dev, please check the scope.', field: 'in_scope', mentionIds: [requester.userId, developer.userId, po.userId] })
      .expect(201);
    const rita = await http().get('/api/v1/notifications').set(as(requester.token)).expect(200);
    expect(rita.body.unread).toBe(1);
    expect(rita.body.notifications[0]).toMatchObject({
      kind: 'mention',
      actorName: 'Paula',
      field: 'in_scope',
      item: { id: itemId, projectId: project, title: 'Mobile account opening' },
      readAt: null,
    });
    expect(rita.body.notifications[0].excerpt).toMatch(/please check the scope/);
    expect((await http().get('/api/v1/notifications').set(as(developer.token))).body.unread).toBe(1);
    expect((await http().get('/api/v1/notifications').set(as(po.token))).body.unread).toBe(0);
  });

  it('only members of the project can be mentioned', async () => {
    const res = await http().post(comments()).set(as(po.token)).send({ body: '@Otto?', mentionIds: [outsider.userId] }).expect(400);
    expect(res.body.fields).toEqual([{ field: 'mentionIds', code: 'NOT_A_MEMBER' }]);
  });

  it('each person reads and clears only their own notifications', async () => {
    const rita = (await http().get('/api/v1/notifications').set(as(requester.token))).body.notifications[0];
    await http().post(`/api/v1/notifications/${rita.id}/read`).set(as(developer.token)).expect(404);
    await http().post(`/api/v1/notifications/${rita.id}/read`).set(as(requester.token)).expect(201);
    expect((await http().get('/api/v1/notifications').set(as(requester.token))).body.unread).toBe(0);
    expect((await http().post('/api/v1/notifications/read-all').set(as(developer.token)).expect(201)).body).toEqual({ marked: 1 });
    expect((await http().get('/api/v1/notifications').set(as(globexAdmin, globex.tenantId)).expect(200)).body.unread).toBe(0);
  });
});
