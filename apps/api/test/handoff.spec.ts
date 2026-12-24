/**
 * Epic 5, F5.6 Agent hand-off: a Markdown package made from an approved
 * item (US-520), given out through modes that are separate rights (US-521).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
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
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let adminToken: string;
type Person = { userId: string; token: string };
let paula: Person; // product owner on MOB
let bea: Person; // business analyst on MOB
let tina: Person; // tech lead on MOB
let sam: Person; // stakeholder on MOB: no hand-off role
let mob: string;
let epic: { id: string; code: string };
let feature: { id: string; code: string };
let spec: { id: string; code: string };
let story: { id: string; code: string };

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const asOwner = <T>(fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    return fn(tx);
  });
const itemUrl = (id: string) => `/api/v1/projects/${mob}/items/${id}`;

async function createItem(token: string, stage: string, title: string, parentId?: string) {
  const res = await http().post(`/api/v1/projects/${mob}/items`).set(as(token)).send({ stage, title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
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


beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer());
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  [mob] = acme.projectIds;
  adminToken = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  const person = async (name: string, roles: string[]) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [mob], roles);
    return p;
  };
  paula = await person('Paula Owner', ['product_owner', 'requester']);
  bea = await person('Bea Analyst', ['business_analyst']);
  tina = await person('Tina Lead', ['tech_lead']);
  sam = await person('Sam Stakeholder', ['stakeholder']);

  const br = await createItem(paula.token, 'business_request', 'Open accounts online');
  await approveWith(br.id, { problem: 'Customers must visit a branch to open an account.' });
  epic = await createItem(paula.token, 'epic', 'Digital onboarding', br.id);
  await approveWith(epic.id, { objective: 'Let new customers open an account without a branch visit.' });
  await http().post(`${itemUrl(epic.id)}/records`).set(as(paula.token)).send({ kind: 'decision', title: 'Selfie check moves to phase 2' }).expect(201);
  feature = await createItem(paula.token, 'feature', 'Identity check', epic.id);
  await approveWith(feature.id, {
    description: 'The customer proves who they are with an ID card.',
    business_rules: ['Only French ID cards in phase 1'],
    open_questions: [{ question: 'Do we accept damaged cards?', state: 'open', blocking: true }],
  });
  spec = await createItem(bea.token, 'functional_spec', 'Identity check spec', feature.id);
  await approveWith(spec.id, {
    requirements: [{ id: 'FR-01', text: 'Read the card number from the photo.', priority: 'must' }],
    data_items: [{ item: 'Card number', meaning: 'Number printed on the card', format: '12 digits', mandatory: true, personal: true }],
  });
  story = await createItem(paula.token, 'user_story', 'Scan my ID card', feature.id);
  await approveWith(story.id, {
    persona: 'New customer',
    need: 'to scan my ID card with my phone',
    benefit: 'I do not have to visit a branch',
    description: 'Approved text.',
    acceptance_criteria: [{ given: 'a readable card', when: 'I take a photo', then: 'the number is filled in' }],
  });
  // A newer draft after approval: never in the package.
  await http().post(`${itemUrl(story.id)}/reopen`).set(as(paula.token)).send({}).expect(201);
  await asOwner((tx) => tx.$executeRaw`UPDATE item_versions SET data = data || '{"description": "DRAFT TEXT"}'::jsonb WHERE item_id = ${story.id}::uuid AND number = 2`);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

const handoff = (id: string, token: string, body: object) => http().post(`${itemUrl(id)}/handoff`).set(as(token)).send(body);

describe('US-520 hand-off package', () => {
  it('holds the brief, context, requirements, data items, acceptance criteria and open questions of approved versions only', async () => {
    const res = await handoff(story.id, tina.token, { mode: 'export' }).expect(201);
    expect(res.body).toMatchObject({ mode: 'export', versionNumber: 1, language: 'en', packageVersion: 2, fileName: `${story.code}-v1-handoff-en.md`, createdByName: 'Tina Lead' });
    const md: string = res.body.content;
    const headings = md.split('\n').filter((l) => l.startsWith('## '));
    expect(headings).toEqual(['## Brief', '## Context', '## Requirements', '## Data items', '## Acceptance criteria', '## Development plan', '## Open questions', '## Other details', '## Rules for whoever starts from this package']);
    expect(md).toContain(`# ${story.code} Scan my ID card`);
    expect(md).toContain('As a New customer, I want to scan my ID card with my phone so that I do not have to visit a branch.');
    expect(md).toContain('Approved text.');
    expect(md).not.toContain('DRAFT TEXT');
    // Context: the approved parents, nearest first, and the Feature's approved spec.
    expect(md.indexOf(`### From ${feature.code} Identity check`)).toBeLessThan(md.indexOf(`### From ${epic.code} Digital onboarding`));
    expect(md).toContain('Only French ID cards in phase 1');
    expect(md).toContain('Read the card number from the photo.');
    expect(md).toContain('| Card number | Number printed on the card | 12 digits |');
    expect(md).toContain('Selfie check moves to phase 2');
    expect(md).toContain('| a readable card | I take a photo | the number is filled in |');
    expect(res.body.sources.map((s: { code: string }) => s.code)).toEqual([story.code, feature.code, epic.code, expect.any(String), spec.code]);

    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'agent_handoff.created', recordType: 'AgentHandoff', recordId: res.body.id, details: { mode: 'export', versionNumber: 1, code: story.code } });
    // The file is kept: downloading again gives the same bytes.
    const again = await http().get(`${itemUrl(story.id)}/handoff/${res.body.id}`).set(as(tina.token)).expect(200);
    expect(again.body.content).toBe(md);
    const listed = await http().get(`${itemUrl(story.id)}/handoff`).set(as(tina.token)).expect(200);
    expect(listed.body).toMatchObject({ modes: { export: true, prepare: true }, approvedVersion: 1, prepareReady: false });
    expect(listed.body.packages[0]).toMatchObject({ id: res.body.id, createdByName: 'Tina Lead' });
    expect(listed.body.packages[0].content).toBeUndefined();
  });

  it('package version 2 adds the story’s approved development plan; a draft plan stays out (US-1108)', async () => {
    const techSpec = await createItem(tina.token, 'technical_spec', 'ID check service', feature.id);
    await approveWith(techSpec.id, { components: [{ id: 'CMP-01', component: 'Card reader' }] });
    const plan = await createItem(tina.token, 'development_preparation', 'Plan for the card scan', story.id);
    await approveWith(plan.id, {
      approach: 'Read the card on the phone, then send the number.',
      tasks: [{ id: 'TSK-01', task: 'Card reader screen', kind: 'development', component: `${techSpec.code}/CMP-01`, estimate: 12 }],
      definition_of_done: ['code_reviewed'],
    });
    const draft = await createItem(tina.token, 'development_preparation', 'Draft plan', story.id);
    await asOwner((tx) => tx.$executeRaw`UPDATE item_versions SET data = data || '{"approach": "DRAFT PLAN"}'::jsonb WHERE item_id = ${draft.id}::uuid`);

    const res = await handoff(story.id, tina.token, { mode: 'export' }).expect(201);
    const md: string = res.body.content;
    const section = md.slice(md.indexOf('## Development plan'), md.indexOf('## Open questions'));
    expect(section).toContain(`### From ${plan.code} Plan for the card scan (Development plan, approved version 1)`);
    expect(section).toContain('Read the card on the phone, then send the number.');
    expect(section).toContain('Card reader screen');
    expect(md).not.toContain('DRAFT PLAN');
    expect(res.body.sources.map((x: { code: string }) => x.code)).toContain(plan.code);
    // Packages of other stages have no plan section.
    expect((await handoff(feature.id, paula.token, { mode: 'export' }).expect(201)).body.content).not.toContain('## Development plan');
  });

  it('shows open questions from the Feature itself, and writes French when asked', async () => {
    const res = await handoff(feature.id, paula.token, { mode: 'export', language: 'fr' }).expect(201);
    expect(res.body.content).toContain('## Questions ouvertes');
    expect(res.body.content).toContain('Do we accept damaged cards?');
    expect(res.body.content).toContain('## Règles pour qui part de ce dossier');
  });

  it('needs an approved version', async () => {
    const draft = await createItem(paula.token, 'feature', 'Account choice', epic.id);
    const res = await handoff(draft.id, tina.token, { mode: 'export' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_APPROVED_VERSION');
  });

  it('is never changed or removed', async () => {
    await expect(owner.$executeRawUnsafe(`SET ROLE dp_app; UPDATE agent_handoffs SET content = 'x'`)).rejects.toThrow();
    await owner.$executeRawUnsafe('RESET ROLE');
  });
});

describe('US-521 hand-off modes as separate rights', () => {
  it('lets only the roles the company chose use each mode', async () => {
    const refused = await handoff(story.id, sam.token, { mode: 'export' });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('HANDOFF_MODE_NOT_ALLOWED');
    expect((await http().get(`${itemUrl(story.id)}/handoff`).set(as(sam.token)).expect(200)).body.modes).toEqual({ export: false, prepare: false });
    // A product owner may export but not prepare by default.
    expect((await handoff(story.id, paula.token, { mode: 'prepare' })).status).toBe(403);
  });

  it('prepare waits for the GitHub connection', async () => {
    const res = await handoff(story.id, tina.token, { mode: 'prepare' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('GITHUB_NOT_CONNECTED');
  });

  it('a tenant admin changes the roles, logged; only roles the platform knows', async () => {
    expect((await http().get('/api/v1/tenant/handoff').set(as(adminToken)).expect(200)).body.prepare).toEqual(['tech_lead']);
    expect((await http().put('/api/v1/tenant/handoff').set(as(adminToken)).send({ export: ['stakeholder'], prepare: ['owner'] })).status).toBe(400);
    expect((await http().put('/api/v1/tenant/handoff').set(as(tina.token)).send({ export: [], prepare: [] })).status).toBe(403);
    const saved = await http().put('/api/v1/tenant/handoff').set(as(adminToken)).send({ export: ['stakeholder', 'tech_lead'], prepare: [] }).expect(200);
    expect(saved.body).toEqual({ export: ['stakeholder', 'tech_lead'], prepare: [] });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'tenant.handoff_roles_changed', details: { after: { prepare: [] } } });
    expect((await handoff(story.id, sam.token, { mode: 'export' })).status).toBe(201);
    expect((await handoff(story.id, tina.token, { mode: 'prepare' })).status).toBe(403);
  });

  it('is not open to people off the project', async () => {
    const crm = await createPerson(owner, issuer, acme.tenantId, 'Carl Other');
    await addToProjects(owner, acme.tenantId, crm.userId, [acme.projectIds[1]!], ['tech_lead']);
    expect((await http().get(`${itemUrl(story.id)}/handoff`).set(as(crm.token))).status).toBe(404);
    expect((await handoff(story.id, crm.token, { mode: 'export' })).status).toBe(404);
  });
});
