/** US-107: a company signs its staff in with its own Microsoft Entra ID. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { auditEvents, createCompany, createIssuer, createTestApp, FakeProvisioner, ownerPrisma, unique, type Company } from './helpers.js';

const owner = ownerPrisma();
const keycloak = new FakeProvisioner();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let acmeAdmin: string;
let globexAdmin: string;
let acmeDomain: string;
let globexDomain: string;

const http = () => request(app.getHttpServer());
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const save = (token: string, body: object) => http().put('/api/v1/tenant/sso').set(bearer(token)).send(body);
const entra = (domains: string[], secret: string | undefined = 'a-long-secret') => ({
  directoryId: randomUUID(),
  clientId: randomUUID(),
  clientSecret: secret,
  domains,
});

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, keycloak);
  acme = await createCompany(owner, 'Acme', []);
  globex = await createCompany(owner, 'Globex', []);
  acmeAdmin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  acmeDomain = `${unique('acme')}.example`;
  globexDomain = `${unique('globex')}.example`;
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('connecting Entra ID', () => {
  it('shows the redirect URI before anything is connected', async () => {
    const res = await http().get('/api/v1/tenant/sso').set(bearer(acmeAdmin)).expect(200);
    expect(res.body).toEqual({ redirectUri: expect.stringContaining(`entra-${acme.slug}`), connection: null });
  });

  it('saves the connection, sets up the provider and audits it without the secret', async () => {
    const body = entra([acmeDomain.toUpperCase()]);
    const res = await save(acmeAdmin, body).expect(200);
    expect(res.body.connection).toMatchObject({ directoryId: body.directoryId, clientId: body.clientId, domains: [acmeDomain], enabled: true });
    expect(JSON.stringify(res.body)).not.toContain('a-long-secret');
    expect(keycloak.providers.get(`entra-${acme.slug}`)).toMatchObject({ directoryId: body.directoryId, clientSecret: 'a-long-secret' });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'sso.saved', recordType: 'SsoConnection' });
    expect(JSON.stringify(event.details)).not.toContain('a-long-secret');
  });

  it('keeps the stored secret when none is sent', async () => {
    await save(acmeAdmin, entra([acmeDomain], undefined)).expect(200);
    expect(keycloak.providers.get(`entra-${acme.slug}`)?.clientSecret).toBe('a-long-secret');
  });

  it('refuses public email domains and malformed input', async () => {
    await save(acmeAdmin, entra(['gmail.com'])).expect(400);
    await save(acmeAdmin, entra(['not a domain'])).expect(400);
    await save(acmeAdmin, { ...entra([acmeDomain]), directoryId: '' }).expect(400);
  });

  it('refuses a domain another company already uses', async () => {
    await save(globexAdmin, entra([acmeDomain])).expect(409);
    expect(keycloak.providers.has(`entra-${globex.slug}`)).toBe(false);
    await save(globexAdmin, entra([globexDomain])).expect(200);
  });

  it('says so when the sign-in service is down', async () => {
    keycloak.failNext = true;
    await save(acmeAdmin, entra([acmeDomain])).expect(502, { code: 'ENTRA_SETUP_FAILED' });
  });

  it('is for company admins only', async () => {
    const memberEmail = `${unique('member')}@example.test`;
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      const user = await tx.user.create({ data: { email: memberEmail, displayName: 'Member' } });
      await tx.tenantMembership.create({ data: { tenantId: acme.tenantId, userId: user.id } });
    });
    const member = await issuer.token({ sub: randomUUID(), email: memberEmail });
    await http().get('/api/v1/tenant/sso').set(bearer(member)).expect(403);
    await save(member, entra([`${unique('x')}.example`])).expect(403);
  });
});

describe('finding the sign-in for an email', () => {
  it('returns the provider for a connected domain and nothing else', async () => {
    const res = await http().get('/api/v1/sso/discover').query({ email: `Jo@${acmeDomain.toUpperCase()}` }).expect(200);
    expect(res.body).toEqual({ alias: `entra-${acme.slug}` });
    await http().get('/api/v1/sso/discover').query({ email: 'jo@unknown.example' }).expect(200, { alias: null });
    await http().get('/api/v1/sso/discover').query({ email: 'nonsense' }).expect(200, { alias: null });
  });
});

describe('signing in through Entra ID', () => {
  it('a new person from the company domain joins the company as a member', async () => {
    const email = `${unique('lea')}@${acmeDomain}`;
    const token = await issuer.token({ sub: randomUUID(), email, idp: `entra-${acme.slug}` });
    const me = await http().get('/api/v1/me').set(bearer(token)).expect(200);
    expect(JSON.stringify(me.body)).toContain(acme.tenantId);
    await http().get('/api/v1/projects').set(bearer(token)).set('X-Tenant-Id', acme.tenantId).expect(200);
    await http().get('/api/v1/tenant/sso').set(bearer(token)).set('X-Tenant-Id', acme.tenantId).expect(403);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.some((e) => e.action === 'person.joined_via_sso')).toBe(true);
  });

  it("refuses an email from another company's domain", async () => {
    const email = `${unique('spy')}@${globexDomain}`;
    const token = await issuer.token({ sub: randomUUID(), email, idp: `entra-${acme.slug}` });
    await http().get('/api/v1/me').set(bearer(token)).expect(403, { code: 'SSO_DOMAIN_NOT_ALLOWED' });
    const users = await owner.user.count({ where: { email } });
    expect(users).toBe(0);
  });

  it('refuses an email outside every connected domain, and an unknown provider', async () => {
    const outside = await issuer.token({ sub: randomUUID(), email: `x@${unique('o')}.example`, idp: `entra-${acme.slug}` });
    await http().get('/api/v1/me').set(bearer(outside)).expect(403);
    const unknown = await issuer.token({ sub: randomUUID(), email: `y@${acmeDomain}`, idp: 'entra-nobody' });
    await http().get('/api/v1/me').set(bearer(unknown)).expect(403);
  });

  it('a deactivated person stays out', async () => {
    const email = `${unique('gone')}@${acmeDomain}`;
    const sub = randomUUID();
    const token = await issuer.token({ sub, email, idp: `entra-${acme.slug}` });
    await http().get('/api/v1/me').set(bearer(token)).expect(200);
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      const user = await tx.user.findUniqueOrThrow({ where: { email } });
      await tx.tenantMembership.update({ where: { tenantId_userId: { tenantId: acme.tenantId, userId: user.id } }, data: { status: 'deactivated' } });
    });
    await http().get('/api/v1/projects').set(bearer(token)).set('X-Tenant-Id', acme.tenantId).expect(403);
  });

  it('after removal the provider is gone and its sign-ins are refused', async () => {
    await http().delete('/api/v1/tenant/sso').set(bearer(acmeAdmin)).expect(204);
    expect(keycloak.providers.has(`entra-${acme.slug}`)).toBe(false);
    const token = await issuer.token({ sub: randomUUID(), email: `z@${acmeDomain}`, idp: `entra-${acme.slug}` });
    await http().get('/api/v1/me').set(bearer(token)).expect(403);
    await http().get('/api/v1/sso/discover').query({ email: `z@${acmeDomain}` }).expect(200, { alias: null });
    const events = await auditEvents(owner, acme.tenantId);
    expect(events[0]).toMatchObject({ action: 'sso.removed' });
  });
});
