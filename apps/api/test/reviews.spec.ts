/** Epic 3, F3.3: reviews (US-311 to US-314). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { ReviewRemindersService } from '../src/reviews/review-reminders.service.js';
import { addToProjects, apiRoleClient, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let admin: string;
let globexAdmin: string;
let project: string;
type Person = { userId: string; token: string };
let paula: Person; // Product Owner
let rita: Person; // Requester
let sam: Person; // Sponsor
let archie: Person; // Solution Architect
let bea: Person; // Business Analyst
let dev: Person; // Developer (view only)

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const items = () => `/api/v1/projects/${project}/items`;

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

/** A business request written and submitted by this person. */
async function submitted(author: Person) {
  const item = await http().post(items()).set(as(author.token)).send({ stage: 'business_request', title: 'Mobile account opening' }).expect(201);
  const id = item.body.id as string;
  await http()
    .put(`${items()}/${id}/draft`)
    .set(as(author.token))
    .send({ revision: 1, title: 'Mobile account opening', ownerId: author.userId, contentLanguage: 'en', data: COMPLETE(author.userId) })
    .expect(200);
  await http().post(`${items()}/${id}/submit`).set(as(author.token)).send({ revision: 2, acceptWarnings: true }).expect(201);
  return id;
}

const panel = async (id: string, who: Person | string) =>
  (await http().get(`${items()}/${id}/reviews`).set(as(typeof who === 'string' ? who : who.token)).expect(200)).body;
const decide = (id: string, who: Person, body: Record<string, unknown>) => http().post(`${items()}/${id}/decision`).set(as(who.token)).send(body);
const statuses = (p: { steps: { position: number; people: { displayName: string; status: string }[] }[] }) =>
  p.steps.flatMap((s) => s.people.map((x) => `${s.position}:${x.displayName}:${x.status}`)).sort();

function inTenant<T>(db: PrismaClient, tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}
const notificationsOf = (userId: string) =>
  inTenant(owner, acme.tenantId, (tx) => tx.notification.findMany({ where: { userId }, select: { kind: true, itemId: true } }));

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  admin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  const person = async (name: string, role: string) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
    return p;
  };
  paula = await person('Paula', 'product_owner');
  rita = await person('Rita', 'requester');
  sam = await person('Sam', 'sponsor');
  archie = await person('Archie', 'solution_architect');
  bea = await person('Bea', 'business_analyst');
  dev = await person('Dev', 'developer');
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('one step (the default business request rule)', () => {
  it('Submit asks every Product Owner, with a due date 5 working days later', async () => {
    const id = await submitted(rita);
    const p = await panel(id, rita);
    expect(p).toMatchObject({ status: 'in_review', round: 1, reasons: { approve: false, request_changes: true, reject: true } });
    expect(statuses(p)).toEqual(['1:Acme:pending', '1:Paula:pending']);
    const row = p.steps[0].people[0];
    const days = (new Date(row.dueAt).getTime() - new Date(row.askedAt).getTime()) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(5);
    expect(days).toBeLessThanOrEqual(9);
    expect((await notificationsOf(paula.userId)).filter((n) => n.itemId === id)).toEqual([{ kind: 'review_requested', itemId: id }]);
    expect((await panel(id, paula)).me.canDecide).toBe(true);
    expect((await panel(id, rita)).me.canDecide).toBe(false);
  });

  it('one approval is enough: the item is approved and the other request closes (US-311)', async () => {
    const id = await submitted(rita);
    const res = await decide(id, paula, { decision: 'approve' }).expect(200);
    expect(res.body).toEqual({ status: 'approved' });
    expect(statuses(await panel(id, rita))).toEqual(['1:Acme:not_needed', '1:Paula:approved']);
    expect((await notificationsOf(rita.userId)).filter((n) => n.itemId === id).map((n) => n.kind)).toEqual(['item_approved']);
    await decide(id, paula, { decision: 'approve' }).expect(409);
  });

  it('a reason is required to request changes or reject, not to approve', async () => {
    const id = await submitted(rita);
    const res = await decide(id, paula, { decision: 'request_changes', reason: '  ' }).expect(422);
    expect(res.body).toMatchObject({ code: 'REASON_REQUIRED', decision: 'request_changes' });
    await decide(id, paula, { decision: 'reject' }).expect(422);
  });

  it('request changes: the item goes back to its writer, and the next Submit is a new round', async () => {
    const id = await submitted(rita);
    await decide(id, paula, { decision: 'request_changes', reason: 'Add the branch costs.' }).expect(200);
    const p = await panel(id, rita);
    expect(p.status).toBe('changes_requested');
    expect(p.steps[0].people.find((x: { displayName: string }) => x.displayName === 'Paula').reason).toBe('Add the branch costs.');
    expect((await notificationsOf(rita.userId)).filter((n) => n.itemId === id).map((n) => n.kind)).toEqual(['item_changes_requested']);

    await http().post(`${items()}/${id}/submit`).set(as(rita.token)).send({ revision: 2, acceptWarnings: true }).expect(201);
    const again = await panel(id, rita);
    expect(again.round).toBe(2);
    expect(statuses(again)).toEqual(['1:Acme:pending', '1:Paula:pending']);
  });

  it('reject is final', async () => {
    const id = await submitted(rita);
    expect((await decide(id, paula, { decision: 'reject', reason: 'Out of scope this year.' }).expect(200)).body).toEqual({ status: 'rejected' });
    expect(statuses(await panel(id, rita))).toEqual(['1:Acme:not_needed', '1:Paula:rejected']);
  });

  it('withdraw cancels the open requests', async () => {
    const id = await submitted(rita);
    await http().post(`${items()}/${id}/withdraw`).set(as(rita.token)).send({}).expect(201);
    expect(statuses(await panel(id, rita))).toEqual(['1:Acme:cancelled', '1:Paula:cancelled']);
    await decide(id, paula, { decision: 'approve' }).expect(409);
  });
});

describe('nobody approves their own work (locked rule)', () => {
  it('the author and people not asked can not decide', async () => {
    const id = await submitted(paula);
    // Paula wrote it, so the other Product Owner (the company admin) is asked.
    expect(statuses(await panel(id, paula))).toEqual(['1:Acme:pending']);
    expect((await decide(id, paula, { decision: 'approve' }).expect(403)).body.code).toBe('NOT_AN_APPROVER');
    expect((await decide(id, sam, { decision: 'approve' }).expect(403)).body.code).toBe('NOT_AN_APPROVER');
  });

  it('the database refuses a request to the item’s author, even without the API', async () => {
    const id = await submitted(paula);
    const db = await apiRoleClient();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(
        db.query(
          `INSERT INTO reviews (id, tenant_id, item_id, version_number, round, kind, step_position, needed, user_id, status)
           VALUES (gen_random_uuid(), $1, $2, 1, 1, 'approver', 1, 1, $3, 'pending')`,
          [acme.tenantId, id, paula.userId],
        ),
      ).rejects.toThrow(/nobody approves their own work/);
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  });

  it('a decision can not be changed afterwards, and reviews are never deleted', async () => {
    const id = await submitted(rita);
    await decide(id, paula, { decision: 'approve' }).expect(200);
    const db = await apiRoleClient();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(db.query(`UPDATE reviews SET status = 'rejected' WHERE item_id = $1 AND user_id = $2`, [id, paula.userId])).rejects.toThrow(
        /a review that is closed can not change/,
      );
      await db.query('ROLLBACK');
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(db.query(`DELETE FROM reviews WHERE item_id = $1`, [id])).rejects.toThrow(/permission denied/);
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  });
});

describe('parallel and sequential steps (US-312)', () => {
  it('steps at the same time are asked together; a step after them waits its turn', async () => {
    const rules = '/api/v1/approval-rules';
    const settings = { reasonToReject: true, reasonForChanges: true, reasonToApprove: false, reviewDays: 5 };
    await http()
      .put(`${rules}/draft/stages/business_request`)
      .set(as(admin))
      .send({ ...settings, steps: [{ role: 'product_owner' }, { role: 'solution_architect' }, { role: 'sponsor', afterPrevious: true }] })
      .expect(200);
    await http().post(`${rules}/draft/publish`).set(as(admin)).send({ note: 'Architect and Sponsor too' }).expect(201);

    const id = await submitted(rita);
    expect(statuses(await panel(id, rita))).toEqual(['1:Acme:pending', '1:Paula:pending', '2:Archie:pending', '3:Sam:waiting']);
    expect(await notificationsOf(sam.userId)).toEqual([]);
    await decide(id, sam, { decision: 'approve' }).expect(403);

    expect((await decide(id, paula, { decision: 'approve' }).expect(200)).body).toEqual({ status: 'in_review' });
    expect(statuses(await panel(id, rita))).toEqual(['1:Acme:not_needed', '1:Paula:approved', '2:Archie:pending', '3:Sam:waiting']);

    await decide(id, archie, { decision: 'approve' }).expect(200);
    expect(statuses(await panel(id, rita))).toEqual(['1:Acme:not_needed', '1:Paula:approved', '2:Archie:approved', '3:Sam:pending']);
    expect((await notificationsOf(sam.userId)).map((n) => n.kind)).toEqual(['review_requested']);

    expect((await decide(id, sam, { decision: 'approve' }).expect(200)).body).toEqual({ status: 'approved' });
    const history = await http().get(`${items()}/${id}`).set(as(rita.token)).expect(200);
    expect(history.body.status ?? history.body.item?.status).toBe('approved');

    // Back to the default for the rest of the file.
    await http().post(`${rules}/draft/stages/business_request/reset`).set(as(admin)).expect(201);
    await http().post(`${rules}/draft/publish`).set(as(admin)).send({ note: 'Default again' }).expect(201);
  });
});

describe('invited reviewers (US-313)', () => {
  it('the owner invites a colleague, who can comment but never approve', async () => {
    const id = await submitted(rita);
    await http().post(`${items()}/${id}/reviewers`).set(as(rita.token)).send({ userId: bea.userId }).expect(201);
    const p = await panel(id, bea);
    expect(p.reviewers).toEqual([expect.objectContaining({ displayName: 'Bea', status: 'pending', invitedBy: 'Rita' })]);
    expect(p.me.canDecide).toBe(false);
    expect((await decide(id, bea, { decision: 'approve' }).expect(403)).body.code).toBe('NOT_AN_APPROVER');
    expect((await notificationsOf(bea.userId)).map((n) => n.kind)).toEqual(['review_invited']);

    expect((await http().post(`${items()}/${id}/reviewers`).set(as(rita.token)).send({ userId: bea.userId }).expect(409)).body.code).toBe('ALREADY_INVITED');
    expect((await http().post(`${items()}/${id}/reviewers`).set(as(paula.token)).send({ userId: sam.userId }).expect(403)).body.code).toBe('OWNER_ONLY');
    expect((await http().post(`${items()}/${id}/reviewers`).set(as(rita.token)).send({ userId: dev.userId }).expect(422)).body.code).toBe('CANNOT_COMMENT');
    await decide(id, paula, { decision: 'approve' }).expect(200);
    expect((await http().post(`${items()}/${id}/reviewers`).set(as(rita.token)).send({ userId: sam.userId }).expect(409)).body.code).toBe('NOT_OPEN_FOR_INPUT');
  });
});

describe('due dates and reminders (US-314)', () => {
  it('lists what waits for me, and reminds once after the due date', async () => {
    const id = await submitted(rita);
    const mine = await http().get('/api/v1/reviews/mine').set(as(paula.token)).expect(200);
    expect(mine.body.find((r: { item: { id: string } }) => r.item.id === id)).toMatchObject({ kind: 'approver', overdue: false, item: { code: expect.any(String) } });

    const reminders = app.get(ReviewRemindersService);
    expect(await reminders.run(new Date())).toBe(0);
    const later = new Date(Date.now() + 30 * 86_400_000);
    expect(await reminders.run(later)).toBeGreaterThanOrEqual(2);
    expect((await notificationsOf(paula.userId)).filter((n) => n.itemId === id).map((n) => n.kind).sort()).toEqual(['review_reminder', 'review_requested']);
    expect(await reminders.run(later)).toBe(0);
  });
});

describe('companies stay apart', () => {
  it('another company can not see or decide reviews', async () => {
    const id = await submitted(rita);
    await http().get(`${items()}/${id}/reviews`).set(as(globexAdmin, globex.tenantId)).expect(404);
    const mine = await http().get('/api/v1/reviews/mine').set(as(globexAdmin, globex.tenantId)).expect(200);
    expect(mine.body).toEqual([]);
  });
});
