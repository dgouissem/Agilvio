/**
 * Release 3, F13.4 AI help on the new forms: stage notes and related
 * approved items for stages 6 to 9 (US-1307), the quality review there
 * (US-1308) and test cases proposed from acceptance criteria, accepted row
 * by row (US-1309).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import { PromptLibrary } from '../src/ai/prompts.js';
import {
  addToProjects,
  auditEvents,
  createCompany,
  createIssuer,
  createPerson,
  createTestApp,
  FakeFileStore,
  FakeMailer,
  FakeProvisioner,
  ownerPrisma,
  type Company,
} from './helpers.js';

const owner = ownerPrisma();
const provider = new FakeAiProvider();
let app: INestApplication;
let acme: Company;
let mob: string;
type Person = { userId: string; token: string };
let paula: Person; // product owner
let bea: Person; // business analyst
let uma: Person; // UX/UI designer
let tess: Person; // tech lead
let quinn: Person; // QA engineer
let dev: Person; // developer, reads only
let feature: { id: string; code: string };
let story: { id: string; code: string };
let other: { id: string; code: string }; // a story of the same Feature, no criteria
let spec: { id: string; code: string };
let tech: { id: string; code: string };
let strategy: { id: string; code: string };

const http = () => request(app.getHttpServer());
const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    return fn(tx);
  });
const itemUrl = (id: string) => `/api/v1/projects/${mob}/items/${id}`;
const ai = (id: string, path: string) => `${itemUrl(id)}/ai/${path}`;

async function createItem(who: Person, stage: string, title: string, parentId?: string) {
  const res = await http().post(`/api/v1/projects/${mob}/items`).set(as(who)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}

/** Fills a draft and stands in for a finished review. */
const approveWith = (id: string, data: Record<string, unknown>) =>
  asOwner(async (tx) => {
    const current = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, select: { data: true } });
    await tx.itemVersion.updateMany({ where: { itemId: id }, data: { data: { ...(current.data as object), ...data } as object } });
    await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });

const lastRequest = () => asOwner((tx) => tx.aiRequest.findFirstOrThrow({ orderBy: { createdAt: 'desc' } }));
const lastAsk = () => provider.asked[provider.asked.length - 1];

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
  paula = await person('Paula Owner', ['product_owner', 'requester']);
  bea = await person('Bea Analyst', ['business_analyst']);
  uma = await person('Uma Designer', ['ux_designer']);
  tess = await person('Tess Lead', ['tech_lead']);
  quinn = await person('Quinn Tester', ['qa_engineer']);
  dev = await person('Dev Eloper', ['developer']);

  const br = await createItem(paula, 'business_request', 'Open accounts online');
  await approveWith(br.id, { problem: 'Customers must visit a branch.' });
  const epic = await createItem(paula, 'epic', 'Digital onboarding', br.id);
  await approveWith(epic.id, { objective: 'Open an account without a branch visit.' });
  feature = await createItem(paula, 'feature', 'Identity check', epic.id);
  await approveWith(feature.id, { description: 'Customers prove who they are with an ID card photo.' });
  story = await createItem(bea, 'user_story', 'Upload my ID card', feature.id);
  await approveWith(story.id, {
    acceptance_criteria: [{ given: 'a valid card', when: 'I upload it', then: 'it is read' }, { text: 'An expired card is refused' }],
  });
  other = await createItem(bea, 'user_story', 'See my upload history', feature.id);
  await approveWith(other.id, {});
  spec = await createItem(bea, 'functional_spec', 'Identity check spec', feature.id);
  await approveWith(spec.id, { requirements: [{ id: 'FR-01', text: 'Read the name and birth date from the card', priority: 'must' }] });
  tech = await createItem(tess, 'technical_spec', 'Identity check design', feature.id);
  await approveWith(tech.id, {
    components: [{ id: 'CMP-01', component: 'Upload API', responsibility: 'Takes the photo', requirements: [`${spec.code}/FR-01`] }],
    performance: [{ measure: 'Upload time', target: '2 s' }],
  });
  strategy = await createItem(quinn, 'test_strategy', 'Identity check tests', feature.id);

  await http().put('/api/v1/tenant/ai').set(as({ userId: '', token: adminToken })).send({ enabled: true, termsVersion: '1' }).expect(200);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('stage notes for stages 6 to 9 (US-1307)', () => {
  it('has notes for each new stage, and none for stages 1 to 5', () => {
    const library = PromptLibrary.load();
    for (const stage of ['ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy']) {
      expect(library.systemText(`stage-${stage.replace(/_/g, '-')}`)).toMatch(/^About a /);
    }
    expect(library.all().some((p) => p.id === 'stage-feature')).toBe(false);
  });

  it('drafts a test strategy with its notes, from the Feature, its approved stories and technical specification', async () => {
    const res = await http().post(ai(strategy.id, 'draft')).set(as(quinn)).send({ fields: ['objectives'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.proposed.objectives).toContain('[fake]');
    const ask = lastAsk();
    expect(ask.system).toContain('About a test strategy');
    expect(ask.user).toContain(story.code);
    expect(ask.user).toContain('An expired card is refused');
    expect(ask.user).toContain(tech.code);
    // The functional specification itself is for the technical specification, not here.
    expect(ask.user).not.toContain('Read the name and birth date');
    const codes = (res.body.sources as { code?: string }[]).map((s) => s.code);
    expect(codes).toEqual(expect.arrayContaining([feature.code, story.code, other.code, tech.code, strategy.code]));
    expect(await lastRequest()).toMatchObject({ promptId: 'draft-item', promptVersion: 2, purpose: 'draft' });
  });

  it('gives a technical specification the functional specification of its Feature', async () => {
    const res = await http().post(ai(tech.id, 'draft')).set(as(tess)).send({ fields: ['context'] });
    // Approved: no draft to write into.
    expect(res.status).toBe(409);
    const next = await createItem(tess, 'technical_spec', 'Second design', feature.id);
    await http().post(ai(next.id, 'draft')).set(as(tess)).send({ fields: ['context'] }).expect(201);
    expect(lastAsk().system).toContain('About a technical specification');
    expect(lastAsk().user).toContain('Read the name and birth date from the card');
  });

  it('gives a development plan its story and the Feature\'s technical specification', async () => {
    const plan = await createItem(tess, 'development_preparation', 'Upload ID plan', story.id);
    const res = await http().post(ai(plan.id, 'complete')).set(as(tess)).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.fieldKeys).toEqual(['tasks', 'feature_flags']);
    expect(res.body.proposed.tasks).toEqual([{ task: '[fake] tasks task' }]);
    expect(lastAsk().system).toContain('About a development plan');
    expect(lastAsk().user).toContain('Upload API');
    expect(lastAsk().user).toContain(story.code);
    expect(await lastRequest()).toMatchObject({ promptId: 'suggest-completion', promptVersion: 2 });
  });

  it('keeps stages 1 to 5 without notes', async () => {
    const f2 = await createItem(paula, 'feature', 'Account choice', (await asOwner((tx) => tx.item.findFirstOrThrow({ where: { stage: 'epic' } }))).id);
    await http().post(ai(f2.id, 'draft')).set(as(paula)).send({ fields: ['description'] }).expect(201);
    expect(lastAsk().system).not.toContain('About a ');
  });
});

describe('quality review of a new-stage draft (US-1308)', () => {
  it('reviews a design with its notes, ties findings to fields and keeps dismissals', async () => {
    const design = await createItem(uma, 'ux_ui_design', 'Identity check screens', feature.id);
    provider.reply({
      text: JSON.stringify({
        findings: [
          { kind: 'missing', field: 'accessibility_notes', text: 'No accessibility notes.' },
          { kind: 'vague', field: 'not_a_field', text: 'Unknown field goes to the whole item.' },
        ],
      }),
    });
    const res = await http().post(ai(design.id, 'review')).set(as(uma)).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(lastAsk().system).toContain('About a UX/UI design');
    expect(await lastRequest()).toMatchObject({ promptId: 'quality-review', promptVersion: 2 });
    expect(res.body.findings.map((f: { field: string | null }) => f.field)).toEqual(['accessibility_notes', null]);
    const first = res.body.findings[0].id as string;
    await http().post(ai(design.id, `findings/${first}/dismiss`)).set(as(uma)).send({ reason: 'Written in the design file' }).expect(200);
    provider.reply({ text: JSON.stringify({ findings: [] }) });
    await http().post(ai(design.id, 'review')).set(as(uma)).send({}).expect(200);
    const kept = await asOwner((tx) => tx.aiFinding.findUniqueOrThrow({ where: { id: first } }));
    expect(kept).toMatchObject({ status: 'dismissed', dismissReason: 'Written in the design file' });
  });
});

describe('test cases proposed from acceptance criteria (US-1309)', () => {
  let suggestion: string;

  it('is for test strategies, written by their editors', async () => {
    expect((await http().post(ai(feature.id, 'test-cases')).set(as(paula)).send({})).status).toBe(409);
    const design = await createItem(uma, 'ux_ui_design', 'More screens', feature.id);
    expect((await http().post(ai(design.id, 'test-cases')).set(as(uma)).send({})).body.code).toBe('NOT_A_TEST_STRATEGY');
    expect((await http().post(ai(strategy.id, 'test-cases')).set(as(dev)).send({})).status).toBe(403);
    expect((await http().post(ai(strategy.id, 'test-cases')).set(as(quinn)).send({ story: 'US-9999' })).body.code).toBe('STORY_NOT_IN_FEATURE');
    expect((await http().post(ai(strategy.id, 'test-cases')).set(as(quinn)).send({ story: other.code })).body.code).toBe('NO_CRITERIA');
  });

  it('keeps only cases for offered criteria, and nothing reaches the form', async () => {
    provider.reply({
      text: JSON.stringify({
        cases: [
          { criterion: `${story.code}/AC-1`, title: 'Upload a valid card', kind: 'functional', steps: '1. Open\n2. Upload', expected: 'The card is read.', priority: 1 },
          { criterion: `${story.code}/AC-2`, title: 'Upload an expired card', kind: 'negative', steps: '1. Upload an expired card', expected: 'It is refused.', priority: 'high' },
          { criterion: `${story.code}/AC-9`, title: 'Made-up criterion', kind: 'edge', steps: 'x', expected: 'y' },
          { criterion: `${story.code}/AC-1`, title: 'No steps', kind: 'edge', steps: '', expected: 'y' },
          { criterion: `${story.code}/AC-1`, title: 'Odd kind', kind: 'happy', steps: '1. Upload twice', expected: 'One document.' },
        ],
        openQuestions: ['Which card types count as valid?'],
      }),
    });
    const res = await http().post(ai(strategy.id, 'test-cases')).set(as(quinn)).send({ story: story.code });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    suggestion = res.body.id;
    expect(res.body).toMatchObject({ kind: 'test_cases', fieldKeys: ['test_cases'], openQuestions: ['Which card types count as valid?'] });
    expect(res.body.proposed.test_cases).toEqual([
      { title: 'Upload a valid card', story: story.code, criterion: `${story.code}/AC-1`, kind: 'functional', steps: '1. Open\n2. Upload', expected: 'The card is read.', priority: '1' },
      { title: 'Upload an expired card', story: story.code, criterion: `${story.code}/AC-2`, kind: 'negative', steps: '1. Upload an expired card', expected: 'It is refused.' },
      { title: 'Odd kind', story: story.code, criterion: `${story.code}/AC-1`, kind: 'functional', steps: '1. Upload twice', expected: 'One document.' },
    ]);
    const ask = lastAsk();
    expect(ask.system).toContain('About a test strategy');
    expect(ask.user).toContain(`- ${story.code}/AC-2: An expired card is refused`);
    expect(await lastRequest()).toMatchObject({ promptId: 'propose-test-cases', promptVersion: 1, purpose: 'propose_test_cases' });
    const saved = await asOwner((tx) => tx.itemVersion.findFirstOrThrow({ where: { itemId: strategy.id }, select: { data: true } }));
    expect((saved.data as Record<string, unknown>).test_cases).toBeUndefined();
  });

  it('adds only the ticked cases, after the draft\'s own, audited', async () => {
    const decide = (body: object) => http().post(ai(strategy.id, `suggestions/${suggestion}/decision`)).set(as(quinn)).send(body);
    expect((await decide({ decision: 'accept' })).body.code).toBe('NOT_IN_SUGGESTION');
    expect((await decide({ decision: 'accept', rows: [7] })).body.code).toBe('NOT_IN_SUGGESTION');
    await asOwner((tx) =>
      tx.itemVersion.updateMany({ where: { itemId: strategy.id }, data: { data: { feature: feature.id, test_cases: [{ id: 'TC-01', title: 'Mine' }] } } }),
    );
    const res = await decide({ decision: 'accept', rows: [1] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('partly_accepted');
    expect(res.body.applied.test_cases.map((r: { title: string }) => r.title)).toEqual(['Mine', 'Upload an expired card']);
    const event = (await auditEvents(owner, acme.tenantId)).find((e) => e.action === 'ai_suggestion.decided');
    expect(event?.details).toMatchObject({ kind: 'test_cases', status: 'partly_accepted', rows: [1] });
    expect((await decide({ decision: 'accept', rows: [0] })).body.code).toBe('ALREADY_DECIDED');
  });
});
