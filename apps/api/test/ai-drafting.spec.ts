/**
 * Epic 5, F5.2 Drafting help: explain a stage or field (US-505), draft from
 * approved parents (US-506), improve a text (US-507), the suggestion panel's
 * choices (US-508) and the company's writing style (US-509).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { KNOWLEDGE } from '../src/ai/generated/knowledge.js';
import { extractKnowledge } from '../src/ai/knowledge.js';
import { draftableFields, readDraftAnswer, shapeFor, valueText } from '../src/ai/drafting/fields.js';
import { readStyle, styleText } from '../src/ai/drafting/style.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import { FEATURE_V1 } from '../src/forms/definitions/feature.js';
import { allForms } from '../src/forms/registry.js';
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
let crm: string;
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
  [mob, crm] = acme.projectIds;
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

describe('US-505 explain what a stage or field needs', () => {
  it('answers from the knowledge centre text, in the language asked, for any member', async () => {
    provider.reply({ text: 'Une Feature est une capacité visible.' });
    const res = await http().post(`/api/v1/projects/${mob}/ai/explain`).set(as(dev.token)).send({ stage: 'feature', field: 'user_value', language: 'fr' }).expect(200);
    expect(res.body.text).toBe('Une Feature est une capacité visible.');
    const ask = provider.asked.at(-1)!;
    expect(ask.system).toContain('Write in French');
    expect(ask.user).toContain(KNOWLEDGE.fr.feature.guide.purpose);
    expect(ask.user).toContain(KNOWLEDGE.fr.feature.fields.user_value.help);
    expect(ask.user).toContain(KNOWLEDGE.fr.feature.fields.user_value.example);
    const logged = await lastRequest();
    expect(logged).toMatchObject({ purpose: 'explain', promptId: 'explain-stage', projectId: mob, userId: dev.userId, sources: [{ kind: 'knowledge_centre', code: 'feature.user_value' }] });
  });

  it('passes the question as data and refuses unknown fields', async () => {
    await http().post(`/api/v1/projects/${mob}/ai/explain`).set(as(paula.token)).send({ stage: 'epic', question: 'Who approves this?', language: 'en' }).expect(200);
    expect(provider.asked.at(-1)!.user).toContain('<question>\nWho approves this?\n</question>');
    const bad = await http().post(`/api/v1/projects/${mob}/ai/explain`).set(as(paula.token)).send({ stage: 'epic', field: 'nope', language: 'en' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('UNKNOWN_FIELD');
  });
});

describe('US-506 first draft from approved parents', () => {
  it('drafts the empty text fields from the approved Epic and its business request', async () => {
    const res = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({}).expect(201);
    const ask = provider.asked.at(-1)!;
    // Only text fields: people, links and choices stay the person's.
    const keys = draftableFields(FEATURE_V1).map((f) => f.key);
    expect(keys).toEqual(['description', 'user_value', 'in_scope', 'out_of_scope', 'business_rules', 'acceptance_conditions', 'open_questions']);
    expect(res.body.fieldKeys).toEqual(keys);
    expect(ask.system).toContain('"user_value": "…"');
    expect(ask.system).not.toContain('product_owner');
    expect(ask.user).toContain(`${epic.code} (approved version 1): Digital onboarding`);
    expect(ask.user).toContain('Let new customers open an account without a branch visit.');
    expect(ask.user).toContain(`${br.code} (approved version 1): Open accounts online`);
    expect(ask.user).toContain('Customers must visit a branch');
    // The fake answers in the shape asked; it becomes an open suggestion.
    expect(res.body).toMatchObject({ kind: 'draft', status: 'open', versionNumber: 1, proposed: { description: '[fake] description', in_scope: ['[fake] in_scope'] } });
    // Only the question: who to ask and the answer are for people.
    expect(res.body.proposed.open_questions).toEqual([{ question: '[fake] open_questions question' }]);
    expect(res.body.openQuestions).toEqual(['[fake] What is still unknown?']);
    expect(res.body.sources.map((s: { code: string; kind: string }) => [s.kind, s.code])).toEqual([
      ['item_version', epic.code],
      ['item_version', br.code],
      ['item_draft', expect.stringMatching(/^FE-/)],
    ]);
    const logged = await lastRequest();
    expect(logged).toMatchObject({ purpose: 'draft', promptId: 'draft-item', itemId: feature, outcome: 'ok' });
    expect(res.body.aiRequestId).toBe(logged.id);
    // Nothing was written to the item.
    expect(await savedData(feature)).toEqual({ parent_epic: epic.id });
  });

  it('drafts one field when asked, even a filled one, and refuses fields the AI may not fill', async () => {
    const res = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({ fields: ['user_value'] }).expect(201);
    expect(res.body.fieldKeys).toEqual(['user_value']);
    for (const field of ['priority', 'product_owner', 'parent_epic', 'target_release', 'nope']) {
      const bad = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({ fields: [field] });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('NOT_DRAFTABLE');
    }
  });

  it('never uses a parent that is not approved', async () => {
    const before = provider.asked.length;
    const res = await http().post(`${itemUrl(orphan)}/ai/draft`).set(as(paula.token)).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_APPROVED_PARENT');
    expect(provider.asked.length).toBe(before);
  });

  it('is for the people who may change the item', async () => {
    const devRes = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(dev.token)).send({});
    expect(devRes.status).toBe(403);
    const beaRes = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(bea.token)).send({});
    expect(beaRes.status).toBe(403);
    expect(beaRes.body.code).toBe('NOT_AN_EDITOR');
  });

  it('reports an answer it can not use or a refusal, and logs both', async () => {
    provider.reply({ text: 'Sorry, here is some prose instead of JSON.' });
    const bad = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({ fields: ['description'] });
    expect(bad.status).toBe(502);
    expect(bad.body.code).toBe('AI_UNREADABLE_ANSWER');
    expect(bad.body.requestId).toBe((await lastRequest()).id);
    provider.reply({ text: '', finish: 'refused' });
    const refused = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({ fields: ['description'] });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('AI_REFUSED');
    expect((await lastRequest()).outcome).toBe('refused');
  });
});

describe('US-507 improve a text', () => {
  it('rewrites the text on screen and keeps the original next to it', async () => {
    provider.reply({ text: '"Customers prove who they are in two minutes."' });
    const text = 'Basically the customer will be able to more or less prove who they are quite fast, etc.';
    const res = await http().post(`${itemUrl(feature)}/ai/improve`).set(as(paula.token)).send({ field: 'user_value', text, mode: 'more_precise' }).expect(201);
    expect(res.body).toMatchObject({
      kind: 'improve',
      mode: 'more_precise',
      fieldKeys: ['user_value'],
      original: { user_value: text },
      proposed: { user_value: 'Customers prove who they are in two minutes.' },
    });
    const ask = provider.asked.at(-1)!;
    expect(ask.system).toContain('more precise');
    expect(ask.user).toContain(`<material>\n${text}\n</material>`);
  });

  it('works on text fields only, and not on planning values', async () => {
    for (const field of ['in_scope', 'target_release']) {
      const res = await http().post(`${itemUrl(feature)}/ai/improve`).set(as(paula.token)).send({ field, text: 'x', mode: 'clearer' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('NOT_IMPROVABLE');
    }
  });
});

describe('US-508 suggestion panel choices', () => {
  const draft = async (fields: string[], replaces?: string) =>
    (await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({ fields, ...(replaces ? { replaces } : {}) }).expect(201)).body;
  const decide = (id: string, body: object, token = paula.token) =>
    http().post(`${itemUrl(feature)}/ai/suggestions/${id}/decision`).set(as(token)).send(body);

  it('accepts part of a suggestion, edited, and logs the choice without writing the item', async () => {
    const s = await draft(['description', 'user_value', 'in_scope']);
    const res = await decide(s.id, { decision: 'accept', fields: ['description', 'in_scope'], values: { in_scope: ['  French ID cards ', 'Passports'] } }).expect(200);
    expect(res.body).toEqual({
      id: s.id,
      status: 'partly_accepted',
      acceptedFields: ['description', 'in_scope'],
      edited: true,
      applied: { description: '[fake] description', in_scope: ['French ID cards', 'Passports'] },
    });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'ai_suggestion.decided', recordType: 'AiSuggestion', recordId: s.id, actorUserId: paula.userId });
    expect(event.details).toMatchObject({ kind: 'draft', status: 'partly_accepted', fields: ['description', 'in_scope'], edited: true });
    // The person's own draft save applies it; the decision does not.
    expect(await savedData(feature)).toEqual({ parent_epic: epic.id });
    const again = await decide(s.id, { decision: 'reject' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_DECIDED');
  });

  it('accepts all, rejects, and asks again', async () => {
    const all = await draft(['description']);
    expect((await decide(all.id, { decision: 'accept' }).expect(200)).body).toMatchObject({ status: 'accepted', edited: false });
    const first = await draft(['user_value']);
    const second = await draft(['user_value'], first.id);
    const open = (await http().get(`${itemUrl(feature)}/ai/suggestions`).set(as(paula.token)).expect(200)).body;
    expect(open.map((x: { id: string }) => x.id)).toContain(second.id);
    expect(open.map((x: { id: string }) => x.id)).not.toContain(first.id);
    const replaced = await asOwner((tx) => tx.aiSuggestion.findUniqueOrThrow({ where: { id: first.id } }));
    expect(replaced).toMatchObject({ status: 'replaced', replacedById: second.id });
    expect((await decide(second.id, { decision: 'reject' }).expect(200)).body).toMatchObject({ status: 'rejected', applied: null });
  });

  it("refuses fields that were not suggested, wrong shapes, and other people's suggestions", async () => {
    const s = await draft(['description']);
    expect((await decide(s.id, { decision: 'accept', fields: ['user_value'] })).body.code).toBe('NOT_IN_SUGGESTION');
    expect((await decide(s.id, { decision: 'accept', values: { description: { not: 'text' } } })).body.code).toBe('VALIDATION_FAILED');
    expect((await decide(s.id, { decision: 'reject' }, bea.token)).status).toBe(404);
    expect((await http().get(`${itemUrl(feature)}/ai/suggestions`).set(as(bea.token)).expect(200)).body).toEqual([]);
  });

  it('keeps a decided suggestion as it is, in the database too', async () => {
    const s = await draft(['description']);
    await decide(s.id, { decision: 'reject' }).expect(200);
    await expect(asOwner((tx) => tx.aiSuggestion.update({ where: { id: s.id }, data: { status: 'accepted' } }))).rejects.toThrow(/already decided/);
    const open = await draft(['description']);
    await expect(asOwner((tx) => tx.aiSuggestion.update({ where: { id: open.id }, data: { proposed: { description: 'changed' } } }))).rejects.toThrow(/only the decision/);
  });
});

describe('US-509 company writing style', () => {
  it('lets tenant admins set tone, detail and glossary, audited, and every prompt uses them', async () => {
    const style = { tone: 'formal', detail: 'brief', glossary: [{ term: 'KYC', meaning: 'Know your customer checks' }, { term: 'Customer', meaning: '' }] };
    const saved = { ...style, glossary: style.glossary.map((g) => ({ ...g, translation: '' })) };
    expect((await http().put('/api/v1/tenant/ai/style').set(as(adminToken)).send(style).expect(200)).body).toEqual(saved);
    expect((await http().get('/api/v1/tenant/ai').set(as(adminToken)).expect(200)).body.style).toEqual(saved);
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'tenant.ai_style_changed', details: { tone: 'formal', detail: 'brief', glossaryTerms: 2, glossaryTermsBefore: 0 } });

    await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({ fields: ['description'] }).expect(201);
    expect(provider.asked.at(-1)!.system).toContain('- KYC: Know your customer checks');
    expect(provider.asked.at(-1)!.system).toContain('formal and precise');
    await http().post(`/api/v1/projects/${mob}/ai/explain`).set(as(paula.token)).send({ stage: 'feature', language: 'en' }).expect(200);
    expect(provider.asked.at(-1)!.system).toContain('- Customer\n');
  });

  it('refuses bad styles and people who are not tenant admins', async () => {
    const dup = await http().put('/api/v1/tenant/ai/style').set(as(adminToken)).send({ tone: 'plain', detail: 'standard', glossary: [{ term: 'KYC', meaning: '' }, { term: 'kyc', meaning: '' }] });
    expect(dup.status).toBe(400);
    const loud = await http().put('/api/v1/tenant/ai/style').set(as(adminToken)).send({ tone: 'loud', detail: 'standard', glossary: [] });
    expect(loud.status).toBe(400);
    expect((await http().put('/api/v1/tenant/ai/style').set(as(paula.token)).send({ tone: 'plain', detail: 'standard', glossary: [] })).status).toBe(403);
  });

  it('reads defaults for a company that never set a style', () => {
    expect(readStyle({})).toEqual({ tone: 'plain', detail: 'standard', glossary: [] });
    expect(readStyle({ tone: 'weird' })).toEqual({ tone: 'plain', detail: 'standard', glossary: [] });
    expect(styleText(readStyle({}))).not.toContain('glossary');
  });
});

describe('where AI help is offered', () => {
  it('tells the item page whether AI is available in the project, and why not', async () => {
    expect((await http().get(`/api/v1/projects/${mob}/ai`).set(as(dev.token)).expect(200)).body).toMatchObject({ available: true, reason: null });
    await http().put(`/api/v1/projects/${mob}/ai`).set(as(adminToken)).send({ enabled: false }).expect(200);
    expect((await http().get(`/api/v1/projects/${mob}/ai`).set(as(dev.token)).expect(200)).body).toMatchObject({ available: false, reason: 'AI_OFF_FOR_PROJECT' });
    const res = await http().post(`${itemUrl(feature)}/ai/draft`).set(as(paula.token)).send({});
    expect(res.body.code).toBe('AI_OFF_FOR_PROJECT');
    await http().put(`/api/v1/projects/${mob}/ai`).set(as(adminToken)).send({ enabled: true }).expect(200);
    expect((await http().get(`/api/v1/projects/${crm}/ai`).set(as(dev.token))).status).toBe(404);
  });
});

describe('knowledge centre text for the AI', () => {
  const i18n = join(import.meta.dirname, '..', '..', 'web', 'public', 'i18n');
  const read = (lang: string) => JSON.parse(readFileSync(join(i18n, `${lang}.json`), 'utf8'));

  it('is the text the app shows today', () => {
    // When this fails, run `npm run ai:knowledge -w apps/api`.
    expect(KNOWLEDGE).toEqual({ en: extractKnowledge(read('en')), fr: extractKnowledge(read('fr')) });
  });

  it.each(['en', 'fr'] as const)('has a guide and help for every field of every form in %s', (lang) => {
    for (const form of allForms()) {
      const k = KNOWLEDGE[lang][form.key];
      expect(k.guide.purpose, form.key).toBeTruthy();
      for (const f of form.fields) expect(k.fields[f.key]?.help, `${form.key}.${f.key}`).toBeTruthy();
    }
  });
});

describe('reading the AI draft', () => {
  const fields = draftableFields(FEATURE_V1);

  it('keeps only the fields asked for, in their shape, and trims and clips', () => {
    const answer = readDraftAnswer(
      'Here you go:\n' +
        JSON.stringify({
          fields: {
            description: '  Checks identity.  ',
            in_scope: ['A', '', 42, 'B'],
            open_questions: [{ question: 'Q?', state: 'answered', blocking: true }, 'nope'],
            priority: '1',
            target_release: 'x',
            user_value: 'y'.repeat(30_000),
          },
          openQuestions: ['Who signs?'],
          sources: ['EP-0001'],
        }),
      fields,
    );
    expect(answer).toEqual({
      values: { description: 'Checks identity.', user_value: 'y'.repeat(20_000), in_scope: ['A', 'B'], open_questions: [{ question: 'Q?' }] },
      openQuestions: ['Who signs?'],
      sources: ['EP-0001'],
    });
  });

  it('returns null when there is no JSON', () => {
    expect(readDraftAnswer('no json here', fields)).toBeNull();
    expect(readDraftAnswer('{ broken', fields)).toBeNull();
    expect(readDraftAnswer('[1,2]', fields)).toBeNull();
  });

  it('describes the shape and writes saved values as text, without ids', () => {
    expect(JSON.parse(shapeFor(fields)).fields.open_questions).toEqual([{ question: '…' }]);
    expect(valueText(['a', 'b'])).toBe('- a\n- b');
    expect(valueText('11111111-1111-4111-8111-111111111111')).toBe('');
    expect(valueText([{ measure: 'Time', owner: '11111111-1111-4111-8111-111111111111' }])).toBe('- measure: Time');
  });
});
