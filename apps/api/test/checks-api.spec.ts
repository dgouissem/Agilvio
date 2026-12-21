/** US-209: "Check my item" runs the checks on Submit against the saved draft. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let po: string;
let globexAdmin: string;
let requester: { userId: string; token: string };
let leaver: { userId: string; token: string };
let developer: { userId: string; token: string };
let project: string;
let itemId: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const item = () => `/api/v1/projects/${project}/items/${itemId}`;

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  po = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  requester = await createPerson(owner, issuer, acme.tenantId, 'Rita');
  leaver = await createPerson(owner, issuer, acme.tenantId, 'Leo');
  developer = await createPerson(owner, issuer, acme.tenantId, 'Dev');
  await addToProjects(owner, acme.tenantId, requester.userId, [project], ['requester']);
  await addToProjects(owner, acme.tenantId, leaver.userId, [project], ['requester']);
  await addToProjects(owner, acme.tenantId, developer.userId, [project], ['developer']);
  const created = await http()
    .post(`/api/v1/projects/${project}/items`)
    .set(as(requester.token))
    .send({ stage: 'business_request', title: 'Mobile account opening' })
    .expect(201);
  itemId = created.body.id;
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

const save = async (revision: number, data: Record<string, unknown>) =>
  (
    await http()
      .put(`${item()}/draft`)
      .set(as(requester.token))
      .send({ revision, title: 'Mobile account opening', ownerId: requester.userId, contentLanguage: 'en', data })
      .expect(200)
  ).body.revision as number;

describe('checking an item', () => {
  it('lists every empty required field of a new draft as an error', async () => {
    const res = await http().post(`${item()}/check`).set(as(requester.token)).expect(201);
    expect(res.body.revision).toBe(1);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual([
      'description',
      'problem',
      'current_situation',
      'desired_outcome',
      'business_value',
      'impacted_groups',
      'in_scope',
      'urgency',
      'requester',
      'business_owner',
    ]);
    expect(res.body.errors.every((e: { check: string }) => e.check === 'required')).toBe(true);
    expect(res.body.warnings).toEqual([{ check: 'no_measurable_outcome', field: 'success_measures' }]);
  });

  it('applies the declared checks, and an owner who left the company is no longer active', async () => {
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await save(1, {
      description: 'Open an account from the phone.',
      problem: 'see attached',
      current_situation: 'Paper forms.',
      desired_outcome: 'Happier customers.',
      business_value: 'More customers.',
      impacted_groups: [{ group: 'New customers' }],
      in_scope: ['Mobile app'],
      urgency: 'medium',
      requester: requester.userId,
      business_owner: leaver.userId,
      requested_by: soon,
    });
    let res = await http().post(`${item()}/check`).set(as(requester.token)).expect(201);
    expect(res.body).toMatchObject({
      revision: 2,
      errors: [{ check: 'problem_too_short', field: 'problem' }],
      warnings: [
        { check: 'no_measurable_outcome', field: 'success_measures' },
        { check: 'date_soon', field: 'requested_by' },
      ],
    });

    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      await tx.tenantMembership.update({
        where: { tenantId_userId: { tenantId: acme.tenantId, userId: leaver.userId } },
        data: { status: 'deactivated' },
      });
    });
    res = await http().post(`${item()}/check`).set(as(requester.token)).expect(201);
    expect(res.body.errors).toEqual([
      { check: 'problem_too_short', field: 'problem' },
      { check: 'business_owner_inactive', field: 'business_owner' },
    ]);
  });

  it('project members may check; other companies may not see the item', async () => {
    await http().post(`${item()}/check`).set(as(developer.token)).expect(201);
    await http().post(`${item()}/check`).set(as(po)).expect(201);
    await http()
      .post(`/api/v1/projects/${globex.projectIds[0]}/items/${itemId}/check`)
      .set(as(globexAdmin, globex.tenantId))
      .expect(404);
  });
});
