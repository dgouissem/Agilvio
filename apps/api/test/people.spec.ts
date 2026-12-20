/** US-106: invite people by email, deactivate and reactivate them. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addMember, auditEvents, createCompany, createIssuer, createPerson, createTestApp, FakeProvisioner, ownerPrisma, unique, type Company } from './helpers.js';

const owner = ownerPrisma();
const keycloak = new FakeProvisioner();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let adminToken: string;
let globexAdminToken: string;

const http = () => request(app.getHttpServer());
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const invite = (token: string, body: object) => http().post('/api/v1/tenant/people/invitations').set(bearer(token)).send(body);

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, keycloak);
  acme = await createCompany(owner, 'Acme', []);
  globex = await createCompany(owner, 'Globex', []);
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdminToken = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('inviting a person', () => {
  const email = `${unique('nina')}@acme.example`;

  it('creates the account, sends the email and lists the person as invited', async () => {
    const res = await invite(adminToken, { email: email.toUpperCase(), displayName: 'Nina Petit' }).expect(201);
    expect(res.body).toMatchObject({ email, status: 'invited' });
    expect(keycloak.accounts.get(email)).toMatchObject({ enabled: true, invitations: 1 });

    const people = await http().get('/api/v1/tenant/people').set(bearer(adminToken)).expect(200);
    expect(people.body.find((p: { email: string }) => p.email === email)).toMatchObject({ status: 'invited', hasSignedIn: false });
    const events = await auditEvents(owner, acme.tenantId);
    expect(events[0]).toMatchObject({ action: 'person.invited', actorUserId: acme.adminUserId });
  });

  it('an invited person has no access until they sign in with the verified email', async () => {
    const subject = keycloak.accounts.get(email)!.subject;
    const unverified = await issuer.token({ sub: subject, email, email_verified: false });
    await http().get('/api/v1/projects').set(bearer(unverified)).expect(403);

    const verified = await issuer.token({ sub: subject, email, email_verified: true });
    await http().get('/api/v1/projects').set(bearer(verified)).expect(200);
    const people = await http().get('/api/v1/tenant/people').set(bearer(adminToken)).expect(200);
    expect(people.body.find((p: { email: string }) => p.email === email)).toMatchObject({ status: 'active', hasSignedIn: true });
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.some((e) => e.action === 'person.joined')).toBe(true);
  });

  it('refuses to invite someone twice', async () => {
    await invite(adminToken, { email, displayName: 'Nina' }).expect(409);
  });

  it('can resend an invitation that was not used yet', async () => {
    const other = `${unique('omar')}@acme.example`;
    const res = await invite(adminToken, { email: other, displayName: 'Omar' }).expect(201);
    await http().post(`/api/v1/tenant/people/${res.body.id}/invitation`).set(bearer(adminToken)).expect(201);
    expect(keycloak.accounts.get(other)?.invitations).toBe(2);
  });

  it('says so when the sign-in service is down, and saves nothing', async () => {
    const other = `${unique('down')}@acme.example`;
    keycloak.failNext = true;
    await invite(adminToken, { email: other, displayName: 'Down' }).expect(502, { code: 'SIGN_IN_SERVICE_FAILED' });
    const people = await http().get('/api/v1/tenant/people').set(bearer(adminToken)).expect(200);
    expect(people.body.some((p: { email: string }) => p.email === other)).toBe(false);
  });

  it('is for tenant admins only', async () => {
    const member = await createPerson(owner, issuer, acme.tenantId, 'Member');
    await invite(member.token, { email: 'x@acme.example', displayName: 'X' }).expect(403);
    await http().get('/api/v1/tenant/people').set(bearer(member.token)).expect(403);
  });

  it('a person can be invited by two companies, and keeps one account', async () => {
    const shared = `${unique('sam')}@consulting.example`;
    await invite(adminToken, { email: shared, displayName: 'Sam' }).expect(201);
    await invite(globexAdminToken, { email: shared, displayName: 'Sam' }).expect(201);
    expect(keycloak.accounts.get(shared)?.invitations).toBe(2);
    const globexPeople = await http().get('/api/v1/tenant/people').set(bearer(globexAdminToken)).expect(200);
    expect(globexPeople.body.some((p: { email: string }) => p.email === shared)).toBe(true);
    // Neither company sees the other's people.
    expect(globexPeople.body.some((p: { email: string }) => p.email === acme.adminEmail)).toBe(false);
  });
});

describe('deactivating a person', () => {
  it('blocks access to the company at once and disables sign-in when no company is left', async () => {
    const email = `${unique('leo')}@acme.example`;
    const res = await invite(adminToken, { email, displayName: 'Leo' }).expect(201);
    const subject = keycloak.accounts.get(email)!.subject;
    const token = await issuer.token({ sub: subject, email });
    await http().get('/api/v1/projects').set(bearer(token)).expect(200);

    await http().put(`/api/v1/tenant/people/${res.body.id}/status`).set(bearer(adminToken)).send({ status: 'deactivated' }).expect(200);
    await http().get('/api/v1/projects').set(bearer(token)).expect(403);
    expect(keycloak.accounts.get(email)?.enabled).toBe(false);

    await http().put(`/api/v1/tenant/people/${res.body.id}/status`).set(bearer(adminToken)).send({ status: 'active' }).expect(200);
    await http().get('/api/v1/projects').set(bearer(token)).expect(200);
    expect(keycloak.accounts.get(email)?.enabled).toBe(true);
  });

  it('keeps sign-in enabled when the person still works for another company', async () => {
    const email = `${unique('kim')}@consulting.example`;
    const inAcme = await invite(adminToken, { email, displayName: 'Kim' }).expect(201);
    const subject = keycloak.accounts.get(email)!.subject;
    await addMember(owner, globex.tenantId, inAcme.body.id);
    const token = await issuer.token({ sub: subject, email });
    await http().get('/api/v1/me').set(bearer(token)).expect(200); // accepts the Acme invitation

    await http().put(`/api/v1/tenant/people/${inAcme.body.id}/status`).set(bearer(adminToken)).send({ status: 'deactivated' }).expect(200);
    expect(keycloak.accounts.get(email)?.enabled).toBe(true);
    await http().get('/api/v1/projects').set(bearer(token)).set('X-Tenant-Id', acme.tenantId).expect(403);
    await http().get('/api/v1/projects').set(bearer(token)).set('X-Tenant-Id', globex.tenantId).expect(200);
  });

  it('a tenant admin can not deactivate themselves, so a company always keeps one', async () => {
    await http().put(`/api/v1/tenant/people/${acme.adminUserId}/status`).set(bearer(adminToken)).send({ status: 'deactivated' }).expect(409, { code: 'CANNOT_CHANGE_SELF' });
  });

  it('can not touch a person of another company', async () => {
    await http().put(`/api/v1/tenant/people/${globex.adminUserId}/status`).set(bearer(adminToken)).send({ status: 'deactivated' }).expect(404);
  });
});
