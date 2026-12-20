/** US-111: time-limited, read-only, audited support access. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { apiRoleClient, auditEvents, createCompany, createIssuer, createTestApp, ownerPrisma, unique, type Company } from './helpers.js';
import { randomUUID } from 'node:crypto';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let operatorToken: string;
let operatorId: string;
let outsiderToken: string;
let db: pg.Client;

const http = () => request(app.getHttpServer());
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB', 'PAY']);
  const email = `${unique('ops')}@platform.test`;
  const operator = await owner.user.create({ data: { email, displayName: 'Ops', platformOperator: true } });
  operatorId = operator.id;
  operatorToken = await issuer.token({ sub: randomUUID(), email });
  const other = await createCompany(owner, 'Other', []);
  outsiderToken = await issuer.token({ sub: randomUUID(), email: other.adminEmail });
  db = await apiRoleClient();
});

afterAll(async () => {
  await db.end();
  await app.close();
  await owner.$disconnect();
});

const open = (token: string, body: object) => http().post('/api/v1/support/access').set(bearer(token)).send(body);

describe('opening support access', () => {
  it('is for platform operators only', async () => {
    await open(outsiderToken, { tenantId: acme.tenantId, reason: 'Customer asked for help', minutes: 30 }).expect(403);
  });

  it('needs a real reason and at most 4 hours', async () => {
    await open(operatorToken, { tenantId: acme.tenantId, reason: 'help', minutes: 30 }).expect(400);
    await open(operatorToken, { tenantId: acme.tenantId, reason: 'Ticket 42: login issue', minutes: 600 }).expect(400);
  });

  it('answers "not found" for an unknown company', async () => {
    await open(operatorToken, { tenantId: randomUUID(), reason: 'Ticket 42: login issue', minutes: 30 }).expect(404);
  });

  it('without a grant, an operator sees nothing', async () => {
    await http().get('/api/v1/projects').set(bearer(operatorToken)).set('X-Tenant-Id', acme.tenantId).expect(403);
  });
});

describe('using support access', () => {
  let grantId: string;

  beforeAll(async () => {
    const res = await open(operatorToken, { tenantId: acme.tenantId, reason: 'Ticket 42: projects missing', minutes: 30 }).expect(201);
    grantId = res.body.id;
  });

  it('lets the operator read, and logs every view in the company audit log', async () => {
    const res = await http().get('/api/v1/projects').set(bearer(operatorToken)).set('X-Tenant-Id', acme.tenantId).expect(200);
    expect(res.body).toHaveLength(2);
    await http().get(`/api/v1/projects/${acme.projectIds[0]}`).set(bearer(operatorToken)).set('X-Tenant-Id', acme.tenantId).expect(200);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.filter((e) => e.action === 'support.view' && e.actorUserId === operatorId)).toHaveLength(2);
    expect(events.some((e) => e.action === 'support.access_opened')).toBe(true);
  });

  it('never lets the operator change anything', async () => {
    await http()
      .post('/api/v1/projects')
      .set(bearer(operatorToken))
      .set('X-Tenant-Id', acme.tenantId)
      .send({ key: 'OPS', name: 'x', projectAdminUserId: operatorId })
      .expect(403);
  });

  it('ends when closed', async () => {
    await http().post(`/api/v1/support/access/${grantId}/close`).set(bearer(operatorToken)).expect(201);
    await http().get('/api/v1/projects').set(bearer(operatorToken)).set('X-Tenant-Id', acme.tenantId).expect(403);
  });

  it('ends when it expires', async () => {
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true), set_config('app.user_id', ${operatorId}, true)`;
      await tx.supportAccessGrant.create({
        data: { tenantId: acme.tenantId, operatorUserId: operatorId, reason: 'Expired grant for test', expiresAt: new Date(Date.now() - 1000) },
      });
    });
    await http().get('/api/v1/projects').set(bearer(operatorToken)).set('X-Tenant-Id', acme.tenantId).expect(403);
  });
});

describe('database guards', () => {
  it('the API role can not make anyone a platform operator', async () => {
    await expect(db.query('UPDATE users SET platform_operator = true')).rejects.toThrow(/permission denied/);
  });

  it('the API role can not delete support grants', async () => {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
    await expect(db.query('DELETE FROM support_access_grants')).rejects.toThrow(/permission denied/);
    await db.query('ROLLBACK');
  });

  it('a grant can not be created for someone else or for longer than 4 hours', async () => {
    for (const [userId, hours] of [[randomUUID(), 1], [operatorId, 5]] as const) {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [acme.tenantId, operatorId]);
      await expect(
        db.query(
          `INSERT INTO support_access_grants (id, tenant_id, operator_user_id, reason, expires_at)
           VALUES (gen_random_uuid(), $1, $2, 'A valid reason here', now() + make_interval(hours => $3))`,
          [acme.tenantId, userId, hours],
        ),
      ).rejects.toThrow();
      await db.query('ROLLBACK');
    }
  });
});
