/** US-112 audit log, US-113 language preference, US-114 company settings. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let adminToken: string;
let globexAdminToken: string;
let rita: Awaited<ReturnType<typeof createPerson>>;

const http = () => request(app.getHttpServer());
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdminToken = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  rita = await createPerson(owner, issuer, acme.tenantId, 'Rita');
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('audit log (US-112)', () => {
  beforeAll(async () => {
    // Three things happen: a project, a role change, a refused attempt.
    const project = await http()
      .post('/api/v1/projects')
      .set(bearer(adminToken))
      .send({ key: 'AUD', name: 'Audit test', projectAdminUserId: acme.adminUserId })
      .expect(201);
    await http()
      .put(`/api/v1/projects/${project.body.id}/members/${rita.userId}`)
      .set(bearer(adminToken))
      .send({ roles: ['developer'] })
      .expect(200);
    await http().post('/api/v1/projects').set(bearer(rita.token)).send({ key: 'NO', name: 'x', projectAdminUserId: rita.userId }).expect(403);
  });

  it('shows a tenant admin who did what and when, newest first', async () => {
    const res = await http().get('/api/v1/audit-events').set(bearer(adminToken)).expect(200);
    const actions = res.body.events.map((e: { action: string }) => e.action);
    expect(actions.slice(0, 3)).toEqual(['permission.denied', 'project.member.added', 'project.created']);
    expect(res.body.events[0]).toMatchObject({ outcome: 'denied', actor: { id: rita.userId, displayName: 'Rita' } });
  });

  it('filters by person, record and date', async () => {
    const byRita = await http().get(`/api/v1/audit-events?actorUserId=${rita.userId}`).set(bearer(adminToken)).expect(200);
    expect(byRita.body.events.every((e: { actorUserId: string }) => e.actorUserId === rita.userId)).toBe(true);

    const projects = await http().get('/api/v1/audit-events?recordType=Project').set(bearer(adminToken)).expect(200);
    expect(projects.body.events.every((e: { recordType: string }) => e.recordType === 'Project')).toBe(true);

    const today = new Date().toISOString().slice(0, 10);
    const todays = await http().get(`/api/v1/audit-events?from=${today}&to=${today}`).set(bearer(adminToken)).expect(200);
    expect(todays.body.events.length).toBeGreaterThan(0);
    const past = await http().get('/api/v1/audit-events?to=2020-01-01').set(bearer(adminToken)).expect(200);
    expect(past.body.events).toEqual([]);

    await http().get('/api/v1/audit-events?from=yesterday').set(bearer(adminToken)).expect(400);
  });

  it('pages through events without gaps or repeats', async () => {
    const first = await http().get('/api/v1/audit-events?limit=2').set(bearer(adminToken)).expect(200);
    const second = await http().get(`/api/v1/audit-events?limit=2&cursor=${first.body.nextCursor}`).set(bearer(adminToken)).expect(200);
    const all = await http().get('/api/v1/audit-events?limit=4').set(bearer(adminToken)).expect(200);
    expect([...first.body.events, ...second.body.events].map((e: { id: string }) => e.id)).toEqual(
      all.body.events.map((e: { id: string }) => e.id),
    );
  });

  it('is for tenant admins only, and only for their own company', async () => {
    await http().get('/api/v1/audit-events').set(bearer(rita.token)).expect(403);
    await http().get('/api/v1/audit-events').set(bearer(globexAdminToken)).set('X-Tenant-Id', acme.tenantId).expect(403);
    const own = await http().get('/api/v1/audit-events').set(bearer(globexAdminToken)).expect(200);
    expect(own.body.events.every((e: { actor: { id: string } | null }) => e.actor?.id !== rita.userId)).toBe(true);
  });

  it('has no way to change or delete an event', async () => {
    const res = await http().get('/api/v1/audit-events?limit=1').set(bearer(adminToken)).expect(200);
    const id = res.body.events[0].id;
    await http().put(`/api/v1/audit-events/${id}`).set(bearer(adminToken)).send({}).expect(404);
    await http().delete(`/api/v1/audit-events/${id}`).set(bearer(adminToken)).expect(404);
  });
});

describe('language preference (US-113)', () => {
  it('saves the person\'s language and returns it on the next sign-in', async () => {
    await http().put('/api/v1/me/preferences').set(bearer(rita.token)).send({ preferredLanguage: 'fr' }).expect(200);
    const me = await http().get('/api/v1/me').set(bearer(rita.token)).expect(200);
    expect(me.body.user.preferredLanguage).toBe('fr');
  });

  it('refuses a language the platform does not offer', async () => {
    await http().put('/api/v1/me/preferences').set(bearer(rita.token)).send({ preferredLanguage: 'de' }).expect(400);
  });
});

describe('company settings (US-114)', () => {
  const settings = { productName: 'Plateforme Projets', logoUrl: 'https://cdn.acme.example/logo.svg', defaultLanguage: 'fr' };

  it('a tenant admin sets the product name, logo and default language, and it is audited', async () => {
    await http().put('/api/v1/tenant/settings').set(bearer(adminToken)).send(settings).expect(200);
    const tenant = await http().get('/api/v1/tenant').set(bearer(rita.token)).expect(200);
    expect(tenant.body.settings).toMatchObject(settings);
    const audit = await http().get('/api/v1/audit-events?action=tenant.settings_changed').set(bearer(adminToken)).expect(200);
    expect(audit.body.events[0].details.changed.sort()).toEqual(['defaultLanguage', 'logoUrl', 'productName']);
  });

  it('only accepts https logo links', async () => {
    for (const logoUrl of ['http://cdn.acme.example/logo.svg', 'javascript:alert(1)', 'not a url']) {
      await http().put('/api/v1/tenant/settings').set(bearer(adminToken)).send({ ...settings, logoUrl }).expect(400);
    }
  });

  it('a member who is not tenant admin can not change them', async () => {
    await http().put('/api/v1/tenant/settings').set(bearer(rita.token)).send(settings).expect(403);
  });

  it('does not change another company', async () => {
    const globexTenant = await http().get('/api/v1/tenant').set(bearer(globexAdminToken)).expect(200);
    expect(globexTenant.body.settings.productName).toBe('Delivery Platform (pilot)');
  });
});
