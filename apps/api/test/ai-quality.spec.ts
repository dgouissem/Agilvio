/**
 * Epic 5, F5.3 AI quality checks: findings (US-510), suggested criteria
 * (US-511), comparison with the approved parent (US-512), review comment
 * summary (US-513) and check results in plain words (US-514).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { KNOWLEDGE } from '../src/ai/generated/knowledge.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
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
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let adminToken: string;
type Person = { userId: string; token: string };
let paula: Person; // product owner on MOB, writes the Feature
let bea: Person; // business analyst on MOB, not an editor of the Feature
let dev: Person; // developer on MOB (view only)
let mob: string;
let br: { id: string; code: string };
let epic: { id: string; code: string };
let feature: string;
let orphan: string; // a Feature whose Epic is not approved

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

const lastRequest = () => asOwner((tx) => tx.aiRequest.findFirstOrThrow({ orderBy: { createdAt: 'desc' } }));
const savedData = async (id: string) => (await http().get(itemUrl(id)).set(as(paula.token)).expect(200)).body.version.data;

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), provider);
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
  dev = await person('Dev Eloper', ['developer']);

  br = await createItem(paula.token, 'business_request', 'Open accounts online');
  await approveWith(br.id, { problem: 'Customers must visit a branch to open an account.', desired_outcome: 'Open an account from the phone in ten minutes.' });
  epic = await createItem(paula.token, 'epic', 'Digital onboarding', br.id);
  await approveWith(epic.id, {
    objective: 'Let new customers open an account without a branch visit.',
    capabilities: ['Identity check', 'Account choice'],
    in_scope: ['French ID cards'],
  });
  feature = (await createItem(paula.token, 'feature', 'Identity check', epic.id)).id;
  const draftEpic = await createItem(paula.token, 'epic', 'Not approved yet', br.id);
  await asOwner((tx) => tx.itemVersion.updateMany({ where: { itemId: draftEpic.id }, data: { data: { source_requests: [br.id], objective: 'SECRET DRAFT TEXT' } } }));
  // A Feature can only start from an approved Epic, so point an existing one at the draft Epic.
  orphan = (await createItem(paula.token, 'feature', 'Orphan', epic.id)).id;
  await asOwner((tx) => tx.itemVersion.updateMany({ where: { itemId: orphan }, data: { data: { parent_epic: draftEpic.id } } }));

  await http().put('/api/v1/tenant/ai').set(as(adminToken)).send({ enabled: true, termsVersion: '1' }).expect(200);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});


const ai = (id: string, path: string) => `${itemUrl(id)}/ai/${path}`;
const json = (v: unknown) => ({ text: JSON.stringify(v) });

describe('US-510 findings on weak requirements', () => {
  it('points each finding to its field, keeps only known kinds and fields, and any reader may ask', async () => {
    await asOwner((tx) => tx.itemVersion.updateMany({ where: { itemId: feature }, data: { data: { parent_epic: epic.id, description: 'The check must be quick and easy.' } } }));
    provider.reply(
      json({
        findings: [
          { kind: 'vague', field: 'description', text: '"quick and easy" can not be checked', suggestion: 'Say within 2 minutes.' },
          { kind: 'missing', field: 'acceptance_conditions', text: 'No acceptance condition.' },
          { kind: 'praise', field: 'description', text: 'Nice.' },
          { kind: 'duplicate', field: 'nope', text: 'Whole item duplicate.' },
        ],
      }),
    );
    const res = await http().post(ai(feature, 'review')).set(as(dev.token)).send({ language: 'en' }).expect(200);
    expect(res.body.findings.map((f: { kind: string; field: string | null }) => [f.kind, f.field])).toEqual([
      ['vague', 'description'],
      ['missing', 'acceptance_conditions'],
      ['duplicate', null],
    ]);
    expect(res.body.findings[0]).toMatchObject({ suggestion: 'Say within 2 minutes.', status: 'open', versionNumber: 1 });
    const ask = provider.asked.at(-1)!;
    expect(ask.user).toContain('Description [description]: The check must be quick and easy.');
    expect(ask.user).toContain('[acceptance_conditions]: (empty)');
    expect(ask.user).toContain('[parent_epic]: (filled in: a person or a linked item)');
    expect(await lastRequest()).toMatchObject({ purpose: 'quality_review', promptId: 'quality-review', itemId: feature, userId: dev.userId });
  });

  it('replaces the open findings of an earlier review', async () => {
    provider.reply(json({ findings: [{ kind: 'contradictory', field: 'description', text: 'Says both A and not A.' }] }));
    await http().post(ai(feature, 'review')).set(as(paula.token)).send({}).expect(200);
    const open = (await http().get(ai(feature, 'findings')).set(as(dev.token)).expect(200)).body;
    expect(open.map((f: { kind: string }) => f.kind)).toEqual(['contradictory']);
  });

  it('lets the owner dismiss a finding with a reason, audited; others may not', async () => {
    const [finding] = (await http().get(ai(feature, 'findings')).set(as(paula.token)).expect(200)).body;
    expect((await http().post(ai(feature, `findings/${finding.id}/dismiss`)).set(as(paula.token)).send({ reason: '' })).status).toBe(400);
    expect((await http().post(ai(feature, `findings/${finding.id}/dismiss`)).set(as(dev.token)).send({ reason: 'Not a problem' })).status).toBe(403);
    expect((await http().post(ai(feature, `findings/${finding.id}/dismiss`)).set(as(bea.token)).send({ reason: 'Not a problem' })).body.code).toBe('NOT_AN_EDITOR');
    await http().post(ai(feature, `findings/${finding.id}/dismiss`)).set(as(paula.token)).send({ reason: 'Both are true in different countries' }).expect(200);
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'ai_finding.dismissed', recordType: 'AiFinding', recordId: finding.id, details: { kind: 'contradictory', field: 'description', reason: 'Both are true in different countries' } });
    expect((await http().get(ai(feature, 'findings')).set(as(paula.token)).expect(200)).body).toEqual([]);
    expect((await http().post(ai(feature, `findings/${finding.id}/dismiss`)).set(as(paula.token)).send({ reason: 'again' })).body.code).toBe('FINDING_CLOSED');
    await expect(asOwner((tx) => tx.aiFinding.update({ where: { id: finding.id }, data: { text: 'changed' } }))).rejects.toThrow(/already closed/);
  });

  it('reports an answer it can not read', async () => {
    provider.reply({ text: 'Looks fine to me!' });
    const res = await http().post(ai(feature, 'review')).set(as(paula.token)).send({});
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('AI_UNREADABLE_ANSWER');
  });
});

describe('US-511 suggested acceptance criteria, dependencies and open questions', () => {
  it('suggests new Given/When/Then rows added after the existing ones, nothing written until accepted', async () => {
    const story = (await createItem(paula.token, 'user_story', 'Scan my ID')).id;
    const existing = [{ given: 'a valid card', when: 'I scan it', then: 'my name fills in' }];
    await asOwner((tx) => tx.itemVersion.updateMany({ where: { itemId: story }, data: { data: { acceptance_criteria: existing } } }));
    // A story with no parent Feature can't be completed from approved material.
    expect((await http().post(ai(story, 'complete')).set(as(paula.token)).send({})).body.code).toBe('NO_APPROVED_PARENT');

    const fe = await createItem(paula.token, 'feature', 'Identity check 2', epic.id);
    await approveWith(fe.id, { description: 'Customers prove who they are with their ID card.' });
    await asOwner((tx) => tx.itemVersion.updateMany({ where: { itemId: story }, data: { data: { parent_feature: fe.id, acceptance_criteria: existing } } }));
    provider.reply(
      json({
        fields: {
          acceptance_criteria: [
            { given: 'a valid card', when: 'I scan it', then: 'my name fills in' },
            { given: 'an expired card', when: 'I scan it', then: 'I am told it is expired' },
          ],
        },
        openQuestions: ['Depends on: the document check service'],
      }),
    );
    const res = await http().post(ai(story, 'complete')).set(as(paula.token)).send({}).expect(201);
    expect(res.body).toMatchObject({ kind: 'complete', fieldKeys: ['acceptance_criteria'], openQuestions: ['Depends on: the document check service'] });
    expect(res.body.proposed.acceptance_criteria).toEqual([...existing, { given: 'an expired card', when: 'I scan it', then: 'I am told it is expired' }]);
    expect(provider.asked.at(-1)!.system).toContain('Given … When … Then');
    expect(provider.asked.at(-1)!.user).toContain(`${fe.code} (approved version 1)`);
    expect((await savedData(story)).acceptance_criteria).toEqual(existing);
    await http().post(`${itemUrl(story)}/ai/suggestions/${res.body.id}/decision`).set(as(paula.token)).send({ decision: 'accept' }).expect(200);
  });
});

describe('US-512 compare with the approved parent', () => {
  it('lists what is not covered and what is not in the parent, for reviewers too', async () => {
    provider.reply(
      json({
        notCovered: [{ text: 'Account choice is not mentioned.', parentCode: epic.code }, { text: 'From nowhere.', parentCode: 'XX-1' }],
        notInParent: [{ text: 'Adds a 3-attempt limit.', field: 'business_rules' }],
      }),
    );
    const res = await http().post(ai(feature, 'compare')).set(as(dev.token)).send({ language: 'en' }).expect(200);
    expect(res.body.notCovered).toEqual([
      { text: 'Account choice is not mentioned.', parentCode: epic.code },
      { text: 'From nowhere.', parentCode: null },
    ]);
    expect(res.body.notInParent).toEqual([{ text: 'Adds a 3-attempt limit.', field: 'business_rules' }]);
    expect(res.body.sources.map((s: { code: string }) => s.code)).toEqual([epic.code, br.code, expect.stringMatching(/^FE-/)]);
    expect(provider.asked.at(-1)!.user).toContain('Let new customers open an account without a branch visit.');
  });

  it('needs an approved parent', async () => {
    expect((await http().post(ai(orphan, 'compare')).set(as(dev.token)).send({})).body.code).toBe('NO_APPROVED_PARENT');
    expect((await http().post(ai(br.id, 'compare')).set(as(dev.token)).send({})).body.code).toBe('NO_PARENT_STAGE');
  });
});

describe('US-513 summary of review comments', () => {
  it('summarises the open comments with links to them, and changes none', async () => {
    expect((await http().post(ai(feature, 'comments-summary')).set(as(paula.token)).send({})).body.code).toBe('NO_OPEN_COMMENTS');
    const add = async (body: object) => (await http().post(`${itemUrl(feature)}/comments`).set(as(bea.token)).send(body).expect(201)).body.id as string;
    const c1 = await add({ body: 'How fast is quick?', field: 'description' });
    const c2 = await add({ body: 'Agree, give a number.', parentId: c1 });
    const c3 = await add({ body: 'Old point', field: 'user_value' });
    await http().post(`${itemUrl(feature)}/comments/${c3}/resolve`).set(as(paula.token)).send({}).expect((r) => expect(r.status).toBeLessThan(300));
    provider.reply(json({ points: [{ text: 'Give a time for the check (description).', comments: ['C1', 'C2', 'C9'] }, { text: '' }] }));
    const res = await http().post(ai(feature, 'comments-summary')).set(as(paula.token)).send({ language: 'en' }).expect(200);
    expect(res.body).toMatchObject({ commentCount: 2, points: [{ text: 'Give a time for the check (description).', commentIds: [c1, c2] }] });
    const ask = provider.asked.at(-1)!;
    expect(ask.user).toContain('[C1] on Description [description]: How fast is quick?');
    expect(ask.user).toContain('[C2] reply to C1: Agree, give a number.');
    expect(ask.user).not.toContain('Old point');
    const comments = await asOwner((tx) => tx.comment.findMany({ where: { itemId: feature }, select: { body: true } }));
    expect(comments.map((c) => c.body).sort()).toEqual(['Agree, give a number.', 'How fast is quick?', 'Old point']);
  });
});

describe('US-514 check results in plain words', () => {
  it('explains each result next to it, from the check message and field help', async () => {
    provider.reply(json({ explanations: [{ n: 2, text: 'Name a Business Analyst.' }, { n: 1, text: 'Fill in the value for users.' }] }));
    const res = await http()
      .post(ai(feature, 'explain-checks'))
      .set(as(paula.token))
      .send({ language: 'fr', findings: [{ check: 'required', field: 'user_value', severity: 'error' }, { check: 'no_business_analyst', field: 'business_analyst', severity: 'warning' }, { check: 'size_xl', field: 'size' }] })
      .expect(200);
    expect(res.body.explanations).toEqual(['Fill in the value for users.', 'Name a Business Analyst.', null]);
    const ask = provider.asked.at(-1)!;
    expect(ask.system).toContain('Write in French');
    expect(ask.user).toContain(`1. Must fix. Field "${KNOWLEDGE.fr.feature.fields.user_value.label}"`);
    expect(ask.user).toContain(KNOWLEDGE.fr.feature.checks.no_business_analyst);
    expect(ask.user).toContain(KNOWLEDGE.fr.feature.checks.required);
  });
});
