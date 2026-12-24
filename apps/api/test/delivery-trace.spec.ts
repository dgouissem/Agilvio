/**
 * Release 4, F17.2: the dashboard and the trace reach the end of the
 * lifecycle (US-1703, US-1704). The trace runs from the business request
 * down to the implementation record, test run and release, and back up;
 * a Feature flags its stories not built yet, its test cases with no result
 * and whether any release covers it; the dashboard counts the same.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { casesWithoutResult, featuresInNoRelease, storiesWithoutImplementation, type DeliveryItem } from '../src/trace/delivery.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const it_ = (id: string, stage: string, status: string, data: Record<string, unknown> = {}): DeliveryItem => ({ id, code: id.toUpperCase(), title: `${id} title`, stage, status, data });

describe('delivery gaps (US-1704)', () => {
  const items = [
    it_('fe-1', 'feature', 'approved'),
    it_('fe-2', 'feature', 'approved'),
    it_('fe-3', 'feature', 'draft'),
    it_('us-1', 'user_story', 'approved', { parent_feature: 'fe-1' }),
    it_('us-2', 'user_story', 'approved', { parent_feature: 'fe-1' }),
    it_('us-3', 'user_story', 'draft', { parent_feature: 'fe-1' }),
    it_('us-4', 'user_story', 'approved', { parent_feature: 'fe-2' }),
    it_('dp-1', 'development_preparation', 'approved', { story: 'us-1' }),
    it_('dp-2', 'development_preparation', 'approved', { story: 'us-2' }),
    it_('im-1', 'implementation', 'approved', { plan: 'dp-1' }),
    it_('im-2', 'implementation', 'in_review', { plan: 'dp-2' }),
    it_('tp-1', 'test_strategy', 'approved', { feature: 'fe-1', test_cases: [{ id: 'TC-01', title: 'Valid card' }, { id: 'TC-02', title: 'Expired card' }, { id: 'TC-03', title: 'No card' }] }),
    it_('tp-2', 'test_strategy', 'approved', { feature: 'fe-2', test_cases: [{ id: 'TC-01', title: 'Main path' }] }),
    it_('qa-1', 'qa_validation', 'approved', { strategy: 'tp-1', results: [{ case: 'TC-01', result: 'passed' }, { case: 'TC-02', result: 'failed' }, { case: 'TC-03' }] }),
    it_('qa-2', 'qa_validation', 'draft', { strategy: 'tp-1', results: [{ case: 'TC-01', result: 'passed' }] }),
    it_('qa-0', 'qa_validation', 'rejected', { strategy: 'tp-2', results: [] }),
  ];

  it('lists approved stories whose plans have no approved implementation record', () => {
    expect(storiesWithoutImplementation(items).map((s) => s.code)).toEqual(['US-2', 'US-4']);
    expect(storiesWithoutImplementation(items, 'fe-1')).toEqual([{ id: 'us-2', code: 'US-2', title: 'us-2 title', featureId: 'fe-1' }]);
  });

  it('lists the cases with no result in the latest run of each strategy, and none before testing starts', () => {
    expect(casesWithoutResult(items).map((c) => `${c.runCode}/${c.caseId}`)).toEqual(['QA-2/TC-02', 'QA-2/TC-03']);
    expect(casesWithoutResult(items, { featureId: 'fe-2' })).toEqual([]);
    expect(casesWithoutResult(items, { runId: 'qa-1' })).toEqual([]);
    expect(casesWithoutResult(items, { runId: 'qa-2' }).map((c) => c.title)).toEqual(['Expired card', 'No card']);
  });

  it('lists the approved Features no release covers', () => {
    expect(featuresInNoRelease(items, new Set(['fe-1'])).map((f) => f.code)).toEqual(['FE-2']);
  });
});

describe('trace and dashboard to the release (US-1703, US-1704)', () => {
  const owner = ownerPrisma();
  let app: INestApplication;
  let acme: Company;
  let project: string;
  type Person = { userId: string; token: string };
  let paula: Person;
  let tom: Person;
  let quinn: Person;
  let rita: Person;
  const ids: Record<string, string> = {};
  const codes: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (who: Person) => ({ Authorization: `Bearer ${who.token}`, 'X-Tenant-Id': acme.tenantId });
  const url = (path = '') => `/api/v1/projects/${project}${path}`;
  const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return fn(tx);
    });
  const create = async (key: string, who: Person, stage: string, title: string, parentId?: string) => {
    const res = await http().post(url('/items')).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    ids[key] = res.body.id;
    codes[key] = res.body.code;
    return res.body.id as string;
  };
  const inReview = (id: string, data: Record<string, unknown>) =>
    asOwner(async (tx) => {
      const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
      await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
      await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE id = ${v.id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
    });
  const approve = async (id: string, data: Record<string, unknown> = {}) => {
    await inReview(id, data);
    const ctx: TenantContext = { tenantId: acme.tenantId, tenantAdmin: false, userId: paula.userId, email: '', platformOperator: false, correlationId: randomUUID() };
    await app.get(TenantDb).withTenant(ctx, async (tx) => {
      const loaded = await app.get(ItemsService).load(tx, project, id);
      await app.get(ItemMovesService).applyDecision(tx, ctx, loaded, 'approve');
    });
  };
  const trace = async (key: string) => (await http().get(url(`/items/${ids[key]}/trace`)).set(as(paula)).expect(200)).body;
  type T = { code: string; children: T[] };
  const flat = (t: T[]): string[] => t.flatMap((n) => [n.code, ...flat(n.children)]);

  beforeAll(async () => {
    const issuer = await createIssuer();
    app = await createTestApp(issuer.keys);
    acme = await createCompany(owner, 'Acme', ['MOB']);
    [project] = acme.projectIds;
    const person = async (name: string, roles: string[]) => {
      const p = await createPerson(owner, issuer, acme.tenantId, name);
      await addToProjects(owner, acme.tenantId, p.userId, [project], roles);
      return p;
    };
    paula = await person('Paula Owner', ['product_owner', 'requester', 'sponsor', 'business_analyst']);
    tom = await person('Tom Lead', ['tech_lead']);
    quinn = await person('Quinn QA', ['qa_engineer']);
    rita = await person('Rita Release', ['release_owner']);

    await approve(await create('br', paula, 'business_request', 'Open accounts online'));
    await approve(await create('epic', paula, 'epic', 'Digital onboarding', ids.br), { objective: 'Onboard online.' });
    await approve(await create('feature', paula, 'feature', 'Identity check', ids.epic));
    await approve(await create('story', paula, 'user_story', 'Upload my ID card', ids.feature));
    await approve(await create('story2', paula, 'user_story', 'Take a selfie', ids.feature));
    await approve(await create('plan', tom, 'development_preparation', 'Plan', ids.story));
    await approve(await create('record', tom, 'implementation', 'Built', ids.plan));
    await approve(await create('strategy', quinn, 'test_strategy', 'ID check tests', ids.feature), {
      test_cases: [
        { id: 'TC-01', title: 'Valid card' },
        { id: 'TC-02', title: 'Expired card' },
      ],
    });
    await create('run', quinn, 'qa_validation', 'Run 1', ids.strategy);
    await approve(ids.run, { results: [{ case: 'TC-01', result: 'passed' }] });
    await approve(await create('other', paula, 'feature', 'Address check', ids.epic));
  });

  afterAll(async () => {
    await app.close();
    await owner.$disconnect();
  });

  it('flags a Feature’s story not built, case without result and that no release covers it', async () => {
    const t = await trace('feature');
    expect(t.storiesWithoutImplementation.map((s: { code: string }) => s.code)).toEqual([codes.story2]);
    expect(t.casesWithoutResult.map((c: { runCode: string; caseId: string }) => `${c.runCode}/${c.caseId}`)).toEqual([`${codes.run}/TC-02`]);
    expect(t.inNoRelease).toBe(true);
    expect((await trace('run')).casesWithoutResult.map((c: { caseId: string }) => c.caseId)).toEqual(['TC-02']);
  });

  it('counts the same on the dashboard', async () => {
    const d = (await http().get(url('/dashboard')).set(as(paula)).expect(200)).body;
    expect(d.totals).toMatchObject({ featuresReleased: 0, featuresInNoRelease: 2, storiesWithoutImplementation: 1, casesWithoutResult: 1 });
    expect(d.featuresInNoRelease.map((f: { code: string }) => f.code)).toEqual([codes.feature, codes.other]);
    expect(d.storiesWithoutImplementation).toEqual([expect.objectContaining({ code: codes.story2, feature: { id: ids.feature, code: codes.feature } })]);
    expect(d.casesWithoutResult).toEqual([{ run: expect.objectContaining({ code: codes.run }), caseId: 'TC-02', title: 'Expired card' }]);
  });

  it('runs from the business request down to the record, the test run and the release, and back up', async () => {
    await create('release', rita, 'acceptance_release', 'Release 1');
    await approve(ids.release, { version: 'Mobile onboarding 1.0', features: [codes.feature], acceptance: [{ feature: codes.feature, accepted: true }] });

    const down = flat((await trace('br')).down);
    for (const key of ['epic', 'feature', 'story', 'plan', 'record', 'strategy', 'run', 'release']) expect(down, key).toContain(codes[key]);
    const fromRelease = (await trace('release')).up;
    expect(flat(fromRelease)).toEqual([codes.feature, codes.epic, codes.br]);
    expect(flat((await trace('record')).up)).toEqual([codes.plan, codes.story, codes.feature, codes.epic, codes.br]);
    expect((await trace('feature')).down.map((n: { code: string }) => n.code)).toContain(codes.release);

    const t = await trace('feature');
    expect(t.inNoRelease).toBe(false);
    const d = (await http().get(url('/dashboard')).set(as(paula)).expect(200)).body;
    expect(d.totals).toMatchObject({ featuresReleased: 1, featuresInNoRelease: 1 });
    expect(d.featuresInNoRelease.map((f: { code: string }) => f.code)).toEqual([codes.other]);
  });
});
