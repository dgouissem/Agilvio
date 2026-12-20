/**
 * US-108, US-109, US-110 through the real API: forbidden actions are tried
 * directly, without the screen.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';
import { randomUUID } from 'node:crypto';

const owner = ownerPrisma();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let adminToken: string; // tenant admin of Acme
let pat: Awaited<ReturnType<typeof createPerson>>; // will be project admin
let rita: Awaited<ReturnType<typeof createPerson>>; // plain member of Acme
let globexAdminToken: string;

const http = () => request(app.getHttpServer());
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['OLD']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdminToken = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  pat = await createPerson(owner, issuer, acme.tenantId, 'Pat');
  rita = await createPerson(owner, issuer, acme.tenantId, 'Rita');
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('creating projects (US-108)', () => {
  let projectId: string;

  it('a tenant admin creates a project and names its project admin', async () => {
    const res = await http()
      .post('/api/v1/projects')
      .set(bearer(adminToken))
      .send({ key: 'MOB', name: 'Mobile onboarding', projectAdminUserId: pat.userId })
      .expect(201);
    projectId = res.body.id;
    const members = await http().get(`/api/v1/projects/${projectId}/members`).set(bearer(pat.token)).expect(200);
    expect(members.body).toEqual([expect.objectContaining({ id: pat.userId, projectAdmin: true, roles: [] })]);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.some((e) => e.action === 'project.created' && e.recordId === projectId)).toBe(true);
  });

  it('the project appears only for its members', async () => {
    const forRita = await http().get('/api/v1/projects').set(bearer(rita.token)).expect(200);
    expect(forRita.body.map((p: { id: string }) => p.id)).not.toContain(projectId);
    await http().get(`/api/v1/projects/${projectId}`).set(bearer(rita.token)).expect(404);
    const forPat = await http().get('/api/v1/projects').set(bearer(pat.token)).expect(200);
    expect(forPat.body.map((p: { id: string }) => p.id)).toContain(projectId);
  });

  it('a person who is not tenant admin can not create a project, and the attempt is audited', async () => {
    const res = await http()
      .post('/api/v1/projects')
      .set(bearer(pat.token))
      .send({ key: 'NOPE', name: 'x', projectAdminUserId: pat.userId })
      .expect(403);
    expect(res.body).toEqual({ code: 'FORBIDDEN', reason: 'ADMIN_ONLY' });
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.find((e) => e.action === 'permission.denied')).toMatchObject({ outcome: 'denied', actorUserId: pat.userId });
  });

  it('refuses a duplicate key, a bad key and a project admin from another company', async () => {
    await http().post('/api/v1/projects').set(bearer(adminToken)).send({ key: 'MOB', name: 'x', projectAdminUserId: pat.userId }).expect(409);
    await http().post('/api/v1/projects').set(bearer(adminToken)).send({ key: 'bad key', name: 'x', projectAdminUserId: pat.userId }).expect(400);
    await http()
      .post('/api/v1/projects')
      .set(bearer(adminToken))
      .send({ key: 'XCO', name: 'x', projectAdminUserId: globex.adminUserId })
      .expect(400, { code: 'PROJECT_ADMIN_NOT_IN_COMPANY' });
  });
});

describe('project roles (US-109)', () => {
  let projectId: string;
  beforeAll(async () => {
    const res = await http()
      .post('/api/v1/projects')
      .set(bearer(adminToken))
      .send({ key: 'PAY', name: 'Instant payments', projectAdminUserId: pat.userId });
    projectId = res.body.id;
  });

  it('a project admin gives a member several roles, and it takes effect at once', async () => {
    await http()
      .put(`/api/v1/projects/${projectId}/members/${rita.userId}`)
      .set(bearer(pat.token))
      .send({ roles: ['business_analyst', 'requester'] })
      .expect(200);
    const project = await http().get(`/api/v1/projects/${projectId}`).set(bearer(rita.token)).expect(200);
    expect(project.body.permissions.stages.functional_spec).toContain('create');
    expect(project.body.permissions.stages.epic).not.toContain('create');
    expect(project.body.permissions.project).not.toContain('administer');
  });

  it('audits who changed which roles', async () => {
    await http()
      .put(`/api/v1/projects/${projectId}/members/${rita.userId}`)
      .set(bearer(pat.token))
      .send({ roles: ['business_analyst'] })
      .expect(200);
    const events = await auditEvents(owner, acme.tenantId);
    const change = events.find((e) => e.action === 'project.member.changed');
    expect(change).toMatchObject({ actorUserId: pat.userId });
    expect(change?.details).toMatchObject({ rolesBefore: ['business_analyst', 'requester'], rolesAfter: ['business_analyst'] });
  });

  it('refuses unknown roles', async () => {
    await http()
      .put(`/api/v1/projects/${projectId}/members/${rita.userId}`)
      .set(bearer(pat.token))
      .send({ roles: ['superuser'] })
      .expect(400);
  });

  it('a plain member can not change roles, even calling the API directly', async () => {
    await http()
      .put(`/api/v1/projects/${projectId}/members/${rita.userId}`)
      .set(bearer(rita.token))
      .send({ roles: ['product_owner'], projectAdmin: true })
      .expect(403, { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' });
  });

  it('can not add someone from another company', async () => {
    await http()
      .put(`/api/v1/projects/${projectId}/members/${globex.adminUserId}`)
      .set(bearer(pat.token))
      .send({ roles: ['developer'] })
      .expect(400, { code: 'NOT_IN_COMPANY' });
  });

  it('keeps at least one project admin', async () => {
    await http()
      .put(`/api/v1/projects/${projectId}/members/${pat.userId}`)
      .set(bearer(pat.token))
      .send({ roles: [], projectAdmin: false })
      .expect(409, { code: 'LAST_PROJECT_ADMIN' });
    await http().delete(`/api/v1/projects/${projectId}/members/${pat.userId}`).set(bearer(pat.token)).expect(409);
  });

  it('removes a member, who then loses the project', async () => {
    await http().delete(`/api/v1/projects/${projectId}/members/${rita.userId}`).set(bearer(pat.token)).expect(204);
    await http().get(`/api/v1/projects/${projectId}`).set(bearer(rita.token)).expect(404);
  });

  it('the database itself refuses unknown role keys', async () => {
    await expect(addToProjects(owner, acme.tenantId, rita.userId, [projectId], ['superuser'])).rejects.toThrow(/known_roles/);
  });
});

describe('across companies', () => {
  it('an admin of another company can not touch this company\'s project', async () => {
    await http()
      .put(`/api/v1/projects/${acme.projectIds[0]}/members/${globex.adminUserId}`)
      .set(bearer(globexAdminToken))
      .send({ roles: ['developer'] })
      .expect(404);
    await http()
      .put(`/api/v1/projects/${acme.projectIds[0]}/members/${globex.adminUserId}`)
      .set(bearer(globexAdminToken))
      .set('X-Tenant-Id', acme.tenantId)
      .send({ roles: ['developer'] })
      .expect(403);
  });

  it('company people are listed for admins only, and never across companies', async () => {
    const people = await http().get('/api/v1/tenant/members').set(bearer(adminToken)).expect(200);
    const ids = people.body.map((p: { id: string }) => p.id);
    expect(ids).toContain(rita.userId);
    expect(ids).not.toContain(globex.adminUserId);
    await http().get('/api/v1/tenant/members').set(bearer(rita.token)).expect(403);
  });
});
