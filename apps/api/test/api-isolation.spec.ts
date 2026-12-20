/**
 * US-103, API layer: people of one company try to reach another company's
 * data through the real HTTP API, with real tokens and the real database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addMember, addToProjects, createCompany, createIssuer, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let aliceToken: string; // admin of Acme
let bobToken: string; // admin of Globex
let carolToken: string; // member of both

const http = () => request(app.getHttpServer());

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB', 'PAY']);
  globex = await createCompany(owner, 'Globex', ['CLM']);

  aliceToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  bobToken = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });

  // Carol is the admin of a third company and a member of both others.
  const third = await createCompany(owner, 'Carol', []);
  await addMember(owner, acme.tenantId, third.adminUserId);
  await addMember(owner, globex.tenantId, third.adminUserId);
  await addToProjects(owner, acme.tenantId, third.adminUserId, acme.projectIds, ['business_analyst']);
  await addToProjects(owner, globex.tenantId, third.adminUserId, globex.projectIds, ['business_analyst']);
  carolToken = await issuer.token({ sub: randomUUID(), email: third.adminEmail });
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('sign-in', () => {
  it('refuses a request with no token', async () => {
    await http().get('/api/v1/projects').expect(401);
  });

  it('refuses a token signed by someone else', async () => {
    const other = await createIssuer();
    const forged = await other.token({ sub: randomUUID(), email: acme.adminEmail });
    await http().get('/api/v1/projects').auth(forged, { type: 'bearer' }).expect(401);
  });

  it('refuses a token for another audience or issuer, or expired', async () => {
    const claims = { sub: randomUUID(), email: acme.adminEmail };
    for (const overrides of [{ audience: 'other-app' }, { issuer: 'https://evil.test' }, { expiresIn: '-1m' }]) {
      const token = await issuer.token(claims, overrides);
      await http().get('/api/v1/me').auth(token, { type: 'bearer' }).expect(401);
    }
  });

  it('does not link an account whose email Keycloak has not verified', async () => {
    const company = await createCompany(owner, 'Unverified', []);
    const token = await issuer.token({ sub: randomUUID(), email: company.adminEmail, email_verified: false });
    await http().get('/api/v1/me').auth(token, { type: 'bearer' }).expect(403);
  });

  it('lets the health check through without a token', async () => {
    await http().get('/api/v1/health').expect(200, { status: 'ok' });
  });
});

describe('a person in one company', () => {
  it('sees only their own company', async () => {
    const res = await http().get('/api/v1/me').auth(aliceToken, { type: 'bearer' }).expect(200);
    expect(res.body.tenants.map((t: { id: string }) => t.id)).toEqual([acme.tenantId]);
  });

  it('lists only their own projects', async () => {
    const res = await http().get('/api/v1/projects').auth(aliceToken, { type: 'bearer' }).expect(200);
    expect(res.body.map((p: { id: string }) => p.id).sort()).toEqual([...acme.projectIds].sort());
  });

  it('can not pick another company with the header', async () => {
    const res = await http()
      .get('/api/v1/projects')
      .auth(aliceToken, { type: 'bearer' })
      .set('X-Tenant-Id', globex.tenantId)
      .expect(403);
    expect(res.body.code).toBe('TENANT_FORBIDDEN');
  });

  it('gets the same answer for an unknown company, so companies can not be discovered', async () => {
    const res = await http()
      .get('/api/v1/projects')
      .auth(aliceToken, { type: 'bearer' })
      .set('X-Tenant-Id', randomUUID())
      .expect(403);
    expect(res.body.code).toBe('TENANT_FORBIDDEN');
  });

  it('rejects a malformed company id', async () => {
    await http().get('/api/v1/projects').auth(aliceToken, { type: 'bearer' }).set('X-Tenant-Id', "x' OR 1=1").expect(400);
  });

  it('gets "not found" for another company\'s project, even with its exact id', async () => {
    await http().get(`/api/v1/projects/${globex.projectIds[0]}`).auth(aliceToken, { type: 'bearer' }).expect(404);
  });

  it('can read its own project by id', async () => {
    await http().get(`/api/v1/projects/${acme.projectIds[0]}`).auth(aliceToken, { type: 'bearer' }).expect(200);
  });

  it('can not read another company\'s settings', async () => {
    await http().get('/api/v1/tenant').auth(bobToken, { type: 'bearer' }).set('X-Tenant-Id', acme.tenantId).expect(403);
    const own = await http().get('/api/v1/tenant').auth(bobToken, { type: 'bearer' }).expect(200);
    expect(own.body.id).toBe(globex.tenantId);
  });
});

describe('a person in several companies (US-104)', () => {
  it('lists every company they belong to', async () => {
    const res = await http().get('/api/v1/me').auth(carolToken, { type: 'bearer' }).expect(200);
    expect(res.body.tenants).toHaveLength(3);
  });

  it('must choose a company explicitly', async () => {
    const res = await http().get('/api/v1/projects').auth(carolToken, { type: 'bearer' }).expect(400);
    expect(res.body.code).toBe('TENANT_REQUIRED');
  });

  it('sees only the chosen company\'s data', async () => {
    const inAcme = await http()
      .get('/api/v1/projects')
      .auth(carolToken, { type: 'bearer' })
      .set('X-Tenant-Id', acme.tenantId)
      .expect(200);
    const inGlobex = await http()
      .get('/api/v1/projects')
      .auth(carolToken, { type: 'bearer' })
      .set('X-Tenant-Id', globex.tenantId)
      .expect(200);
    expect(inAcme.body.map((p: { id: string }) => p.id).sort()).toEqual([...acme.projectIds].sort());
    expect(inGlobex.body.map((p: { id: string }) => p.id)).toEqual(globex.projectIds);
  });

  it('loses access when deactivated in a company', async () => {
    const dave = await createCompany(owner, 'Dave', []);
    await addMember(owner, acme.tenantId, dave.adminUserId, 'deactivated');
    const token = await issuer.token({ sub: randomUUID(), email: dave.adminEmail });
    await http().get('/api/v1/projects').auth(token, { type: 'bearer' }).set('X-Tenant-Id', acme.tenantId).expect(403);
  });
});

describe('under concurrent load', () => {
  it('never mixes up companies between parallel requests', async () => {
    const calls = Array.from({ length: 40 }, (_, i) => {
      const asAlice = i % 2 === 0;
      return http()
        .get('/api/v1/projects')
        .auth(asAlice ? aliceToken : bobToken, { type: 'bearer' })
        .then((res) => ({ asAlice, ids: res.body.map((p: { id: string }) => p.id).sort() }));
    });
    for (const { asAlice, ids } of await Promise.all(calls)) {
      expect(ids).toEqual(asAlice ? [...acme.projectIds].sort() : globex.projectIds);
    }
  });
});
