/**
 * US-420: performance budget on every build (spec v0.8 section 13): 95% of
 * typical reads answer within 500 ms and 95% of saves are acknowledged
 * within 1 s, on a project the size of a busy pilot (300 items).
 * CI machines are slower than production, so passing here leaves margin.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let project: string;
let paula: { userId: string; token: string };
let itemIds: string[] = [];

const ITEMS = 300;
const RUNS = 20;
const READ_BUDGET_MS = 500;
const SAVE_BUDGET_MS = 1000;

const http = () => request(app.getHttpServer());
const as = () => ({ Authorization: `Bearer ${paula.token}`, 'X-Tenant-Id': acme.tenantId });

/** The 95th percentile of RUNS timed calls. */
async function p95(call: (i: number) => Promise<unknown>) {
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    await call(i);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return Math.round(times[Math.ceil(0.95 * times.length) - 1]!);
}

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  project = acme.projectIds[0];
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula Owner');
  await addToProjects(owner, acme.tenantId, paula.userId, [project], ['product_owner', 'business_analyst']);
  const stages = ['business_request', 'epic', 'feature', 'functional_spec', 'user_story'];
  for (let i = 0; i < ITEMS; i++) {
    const res = await http().post(`/api/v1/projects/${project}/items`).set(as()).send({ stage: stages[i % stages.length], title: `Item ${i} about onboarding` }).expect(201);
    itemIds.push(res.body.id);
  }
}, 120_000);

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe(`performance budget, ${ITEMS} items`, () => {
  it.each([
    ['project items', () => `/api/v1/projects/${project}/items`],
    ['project dashboard', () => `/api/v1/projects/${project}/dashboard`],
    ['an item', (i: number) => `/api/v1/projects/${project}/items/${itemIds[i]}`],
    ['traceability', (i: number) => `/api/v1/projects/${project}/items/${itemIds[i]}/trace`],
    ['my work', () => `/api/v1/me/work`],
    ['search', () => `/api/v1/items/search?q=onboarding`],
  ] as const)(`reads: %s within ${READ_BUDGET_MS} ms (95%)`, async (_name, url) => {
    const ms = await p95((i) => http().get(url(i)).set(as()).expect(200));
    console.log(`${_name}: p95 ${ms} ms`);
    expect(ms).toBeLessThanOrEqual(READ_BUDGET_MS);
  });

  it(`saves: a draft save within ${SAVE_BUDGET_MS} ms (95%)`, async () => {
    const id = itemIds[0]!;
    const d = (await http().get(`/api/v1/projects/${project}/items/${id}`).set(as()).expect(200)).body;
    let revision = d.version.revision;
    const ms = await p95(async (i) => {
      const res = await http()
        .put(`/api/v1/projects/${project}/items/${id}/draft`)
        .set(as())
        .send({ revision, title: d.item.title, ownerId: d.item.ownerId, contentLanguage: 'en', data: { ...d.version.data, description: `Version ${i}` } })
        .expect(200);
      revision = res.body.revision ?? res.body.version?.revision ?? revision + 1;
    });
    console.log(`draft save: p95 ${ms} ms`);
    expect(ms).toBeLessThanOrEqual(SAVE_BUDGET_MS);
  });
});
