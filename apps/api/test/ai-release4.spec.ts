/**
 * Release 4, F17.4 AI help on the last stages: stage notes and related
 * approved items for stages 10 to 12 (US-1707), release notes drafted from
 * the release's approved stories, implementation records and test runs
 * (US-1708), and a read-only test run summary (US-1709).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { COMPLETION_FIELDS } from '../src/ai/drafting/drafting.service.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import { PromptLibrary } from '../src/ai/prompts.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, FakeFileStore, FakeMailer, FakeProvisioner, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
const provider = new FakeAiProvider();
let app: INestApplication;
let acme: Company;
let mob: string;
type Person = { userId: string; token: string };
let paula: Person;
let tom: Person;
let quinn: Person;
let rita: Person;
let dev: Person;
type Ref = { id: string; code: string };
let feature: Ref;
let story: Ref;
let plan: Ref;
let record: Ref;
let tech: Ref;
let strategy: Ref;
let run: Ref;
let release: Ref;
let other: Ref;

const http = () => request(app.getHttpServer());
const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    return fn(tx);
  });
const ai = (id: string, path: string) => `/api/v1/projects/${mob}/items/${id}/ai/${path}`;
const lastAsk = () => provider.asked[provider.asked.length - 1]!;

async function createItem(who: Person, stage: string, title: string, parentId?: string) {
  const res = await http().post(`/api/v1/projects/${mob}/items`).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}
const setData = (id: string, data: Record<string, unknown>) =>
  asOwner(async (tx) => {
    const current = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, select: { data: true } });
    await tx.itemVersion.updateMany({ where: { itemId: id }, data: { data: { ...(current.data as object), ...data } as object } });
  });
const approveWith = async (id: string, data: Record<string, unknown>) => {
  await setData(id, data);
  await asOwner(async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });
};

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), provider);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  [mob] = acme.projectIds;
  const adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  const person = async (name: string, roles: string[]) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [mob], roles);
    return p;
  };
  paula = await person('Paula Owner', ['product_owner', 'requester', 'business_analyst']);
  tom = await person('Tom Lead', ['tech_lead', 'developer']);
  quinn = await person('Quinn Tester', ['qa_engineer']);
  rita = await person('Rita Release', ['release_owner']);
  dev = await person('Dev Eloper', ['devops_engineer']);

  const br = await createItem(paula, 'business_request', 'Open accounts online');
  await approveWith(br.id, { problem: 'Customers must visit a branch.' });
  const epic = await createItem(paula, 'epic', 'Digital onboarding', br.id);
  await approveWith(epic.id, { objective: 'Open an account without a branch visit.' });
  feature = await createItem(paula, 'feature', 'Identity check', epic.id);
  await approveWith(feature.id, { description: 'Customers prove who they are with an ID card photo.' });
  story = await createItem(paula, 'user_story', 'Upload my ID card', feature.id);
  await approveWith(story.id, { acceptance_criteria: [{ text: 'An expired card is refused' }] });
  tech = await createItem(tom, 'technical_spec', 'Identity check design', feature.id);
  await approveWith(tech.id, { components: [{ id: 'CMP-01', component: 'Upload API', responsibility: 'Takes the photo' }] });
  plan = await createItem(tom, 'development_preparation', 'Plan', story.id);
  await approveWith(plan.id, { approach: 'Add the upload endpoint.' });
  record = await createItem(tom, 'implementation', 'Built', plan.id);
  await approveWith(record.id, { summary: 'The upload endpoint reads the card with the OCR service.' });
  strategy = await createItem(quinn, 'test_strategy', 'Identity check tests', feature.id);
  await approveWith(strategy.id, {
    test_cases: [
      { id: 'TC-01', title: 'Valid card is read', story: story.code },
      { id: 'TC-02', title: 'Expired card is refused', story: story.code },
    ],
  });
  run = await createItem(quinn, 'qa_validation', 'Run 1', strategy.id);
  await setData(run.id, {
    results: [
      { case: 'TC-01', result: 'passed' },
      { case: 'TC-02', result: 'failed', notes: 'Accepted a card expired in 2024' },
    ],
    defects: [{ id: 'DEF-01', title: 'Expired card is accepted', severity: 'major', case: 'TC-02', status: 'accepted' }],
  });
  other = await createItem(paula, 'feature', 'Address check', epic.id);
  await approveWith(other.id, { description: 'Not in this release.' });
  release = await createItem(rita, 'acceptance_release', 'Release 1');

  await http().put('/api/v1/tenant/ai').set(as({ userId: '', token: adminToken })).send({ enabled: true, termsVersion: '1' }).expect(200);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('stage notes and related items for stages 10 to 12 (US-1707)', () => {
  it('has notes for each, and completion fields where people may add entries', () => {
    const library = PromptLibrary.load();
    expect(library.systemText('stage-implementation')).toMatch(/^About an implementation record/);
    expect(library.systemText('stage-qa-validation')).toMatch(/^About a QA validation/);
    expect(library.systemText('stage-acceptance-release')).toMatch(/^About an acceptance and release/);
    expect(COMPLETION_FIELDS.implementation).toEqual(['known_issues']);
    expect(COMPLETION_FIELDS.qa_validation).toEqual([]);
    expect(COMPLETION_FIELDS.acceptance_release).toEqual(['communication']);
  });

  it('drafts an implementation record from its plan, story and the Feature’s technical specification', async () => {
    const draft = await createItem(tom, 'implementation', 'Second record', plan.id);
    const res = await http().post(ai(draft.id, 'draft')).set(as(tom)).send({ fields: ['summary'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const ask = lastAsk();
    expect(ask.system).toContain('About an implementation record');
    for (const code of [plan.code, story.code, tech.code]) expect(ask.user).toContain(code);
  });

  it('drafts a test run from its strategy and the Feature’s stories', async () => {
    const draft = await createItem(quinn, 'qa_validation', 'Run 2', strategy.id);
    const res = await http().post(ai(draft.id, 'draft')).set(as(quinn)).send({ fields: ['summary'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const ask = lastAsk();
    expect(ask.system).toContain('About a QA validation');
    expect(ask.user).toContain(strategy.code);
    expect(ask.user).toContain('An expired card is refused');
  });
});

describe('release notes drafted by AI (US-1708)', () => {
  it('writes from the approved stories, records and test runs of the chosen Features only, as a suggestion with its sources', async () => {
    await approveWith(run.id, {});
    await setData(release.id, { version: 'Mobile onboarding 1.0', features: [feature.code], known_issues: [{ defect: `${run.code}/DEF-01`, workaround: 'Check the date by hand' }] });
    const before = await asOwner((tx) => tx.itemVersion.findFirstOrThrow({ where: { itemId: release.id }, select: { data: true } }));
    const res = await http().post(ai(release.id, 'draft')).set(as(rita)).send({ fields: ['release_notes'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ kind: 'draft', fieldKeys: ['release_notes'], status: 'open' });
    expect(res.body.proposed.release_notes).toBeTruthy();
    const codes = res.body.sources.map((s: { code?: string }) => s.code);
    for (const code of [feature.code, story.code, record.code, run.code, release.code]) expect(codes).toContain(code);
    expect(codes).not.toContain(other.code);
    const ask = lastAsk();
    expect(ask.system).toContain('About an acceptance and release');
    expect(ask.user).toContain('The upload endpoint reads the card');
    expect(ask.user).toContain('Check the date by hand');
    // Nothing changes until it is accepted.
    const after = await asOwner((tx) => tx.itemVersion.findFirstOrThrow({ where: { itemId: release.id }, select: { data: true } }));
    expect(after.data).toEqual(before.data);
  });
});

describe('test run summary (US-1709)', () => {
  it('summarises what failed, the stories at risk and what to retest, keeping only the run’s own labels', async () => {
    provider.reply({
      text: JSON.stringify({
        summary: '1 of 2 cases passed. TC-02 failed with a major defect.',
        failed: [{ case: 'TC-02', defect: 'DEF-01', text: 'An expired card is accepted.' }, { case: 'TC-09', text: 'Invented.' }],
        atRisk: [{ story: story.code, text: 'Its expired-card case fails.' }, { story: 'US-9999', text: 'Invented.' }],
        retest: [{ case: 'TC-02', text: 'After DEF-01 is fixed.' }, { case: 'TC-01', defect: 'DEF-77', text: 'Same screen.' }],
      }),
    });
    const before = await asOwner((tx) => tx.itemVersion.findFirstOrThrow({ where: { itemId: run.id }, select: { data: true, status: true } }));
    const res = await http().post(ai(run.id, 'test-run-summary')).set(as(dev)).send({ language: 'en' }).expect(200);
    expect(res.body).toMatchObject({
      summary: '1 of 2 cases passed. TC-02 failed with a major defect.',
      failed: [{ case: 'TC-02', defect: 'DEF-01', text: 'An expired card is accepted.' }],
      atRisk: [{ story: story.code, text: 'Its expired-card case fails.' }],
      retest: [
        { case: 'TC-02', text: 'After DEF-01 is fixed.' },
        { case: 'TC-01', text: 'Same screen.' },
      ],
    });
    const ask = lastAsk();
    expect(ask.user).toContain(`TC-02 [${story.code}] Expired card is refused: failed (Accepted a card expired in 2024)`);
    expect(ask.user).toContain('DEF-01 major accepted on TC-02: Expired card is accepted');
    const after = await asOwner((tx) => tx.itemVersion.findFirstOrThrow({ where: { itemId: run.id }, select: { data: true, status: true } }));
    expect(after).toEqual(before);
    const request = await asOwner((tx) => tx.aiRequest.findFirstOrThrow({ orderBy: { createdAt: 'desc' } }));
    expect(request).toMatchObject({ purpose: 'summarise_test_run', promptId: 'summarise-test-run' });
  });

  it('is for test runs with results only', async () => {
    expect((await http().post(ai(strategy.id, 'test-run-summary')).set(as(quinn)).send({})).body.code).toBe('NOT_A_TEST_RUN');
    const empty = await createItem(quinn, 'qa_validation', 'Run 3', strategy.id);
    expect((await http().post(ai(empty.id, 'test-run-summary')).set(as(quinn)).send({})).body.code).toBe('NO_RESULTS');
  });
});
