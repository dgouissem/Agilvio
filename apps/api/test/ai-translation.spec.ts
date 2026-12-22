/**
 * Epic 5, F5.4 Translation (US-515): the item's text in the other language
 * as a suggestion; glossary terms with no approved translation flagged;
 * saved into the open draft or as a new draft version of an approved item.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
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



const json = (v: unknown) => ({ text: JSON.stringify(v) });
const translate = (id: string, token: string, body: object) => http().post(`${itemUrl(id)}/ai/translate`).set(as(token)).send(body);
const decide = (id: string, sid: string, token: string, body: object) =>
  http().post(`${itemUrl(id)}/ai/suggestions/${sid}/decision`).set(as(token)).send(body);

const QUESTIONS = [
  { question: 'Do we accept damaged cards?', asked_of: 'Compliance', state: 'answered', blocking: false },
  { question: 'Which KYC level?', state: 'open', blocking: true },
];

beforeAll(async () => {
  await asOwner((tx) =>
    tx.itemVersion.updateMany({
      where: { itemId: feature },
      data: { data: { parent_epic: epic.id, description: 'The Customer scans the KYC document.', in_scope: ['ID cards', 'Passports'], open_questions: QUESTIONS } },
    }),
  );
  await http()
    .put('/api/v1/tenant/ai/style')
    .set(as(adminToken))
    .send({ tone: 'plain', detail: 'standard', glossary: [{ term: 'KYC', meaning: 'Know your customer' }, { term: 'Customer', meaning: '', translation: 'Client' }] })
    .expect(200);
});

describe('US-515 translation as a suggestion', () => {
  it('translates the text, keeps the other table columns, and flags terms with no approved translation', async () => {
    provider.reply(
      json({
        title: 'Vérification d’identité',
        fields: {
          description: 'Le Client scanne le document KYC.',
          in_scope: ['Cartes d’identité', 'Passeports'],
          open_questions: [
            { question: 'Acceptons-nous les cartes abîmées ?', asked_of: 'Conformité', answer: '' },
            { question: 'Quel niveau de KYC ?' },
          ],
        },
        unsureTerms: ['Liveness'],
      }),
    );
    // Anyone who may read the item can see a translation.
    const res = await translate(feature, dev.token, { to: 'fr' }).expect(201);
    expect(res.body).toMatchObject({ kind: 'translate', mode: 'fr', status: 'open', untranslated: [] });
    expect(res.body.proposed).toEqual({
      '@title': 'Vérification d’identité',
      description: 'Le Client scanne le document KYC.',
      in_scope: ['Cartes d’identité', 'Passeports'],
      open_questions: [
        { question: 'Acceptons-nous les cartes abîmées ?', asked_of: 'Conformité', state: 'answered', blocking: false },
        { question: 'Quel niveau de KYC ?', state: 'open', blocking: true },
      ],
    });
    expect(res.body.original['@title']).toBe('Identity check');
    expect(res.body.openQuestions).toEqual(['KYC', 'Liveness']);
    const ask = provider.asked.at(-1)!;
    expect(ask.system).toContain('from English into French');
    expect(ask.system).toContain('- Customer (approved translation: Client)');
    // Tables go out with their text columns only.
    expect(ask.user).toContain('"question":"Which KYC level?","asked_of":"","answer":""');
    expect(ask.user).not.toContain('blocking');
    expect(await lastRequest()).toMatchObject({ purpose: 'translate', promptId: 'translate-item', userId: dev.userId });
    // Reading is not changing: a developer can't save it into the item.
    expect((await decide(feature, res.body.id, dev.token, { decision: 'accept' })).status).toBe(403);
  });

  it('saves into the open draft only when the owner accepts, whole, never silently', async () => {
    provider.reply(json({ title: 'Vérification', fields: { description: 'Le Client scanne.', in_scope: ['Cartes'] } }));
    const res = await translate(feature, paula.token, { to: 'fr' }).expect(201);
    // A list that came back with fewer entries stays out rather than lose one.
    expect(res.body.untranslated).toEqual(['in_scope', 'open_questions']);
    expect(Object.keys(res.body.proposed).sort()).toEqual(['@title', 'description']);
    const before = await savedData(feature);
    const ok = await decide(feature, res.body.id, paula.token, { decision: 'accept', fields: ['description'], values: { description: 'Le Client scanne le document.' } }).expect(200);
    expect(ok.body).toMatchObject({
      status: 'accepted',
      acceptedFields: ['@title', 'description'],
      edited: true,
      contentLanguage: 'fr',
      newVersion: false,
      applied: { description: 'Le Client scanne le document.', '@title': 'Vérification' },
    });
    expect(await savedData(feature)).toEqual(before);
  });

  it('offers an approved item as a new draft version, for its owner only', async () => {
    const approvedFeature = await createItem(paula.token, 'feature', 'Account choice', epic.id);
    await approveWith(approvedFeature.id, { description: 'Customers pick an account.' });
    provider.reply(json({ title: 'Choix du compte', fields: { description: 'Les clients choisissent un compte.' } }));
    const mine = await translate(approvedFeature.id, paula.token, { to: 'fr' }).expect(201);
    expect((await decide(approvedFeature.id, mine.body.id, paula.token, { decision: 'accept' }).expect(200)).body).toMatchObject({ newVersion: true, contentLanguage: 'fr' });
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'ai_suggestion.decided', details: { kind: 'translate', newVersion: true } });

    provider.reply(json({ title: 'Choix', fields: { description: 'Choisir.' } }));
    const hers = await translate(approvedFeature.id, bea.token, { to: 'fr' }).expect(201);
    const refused = await decide(approvedFeature.id, hers.body.id, bea.token, { decision: 'accept' });
    expect(refused.status).toBe(403);
    expect((await decide(approvedFeature.id, hers.body.id, bea.token, { decision: 'reject' })).status).toBe(200);
  });

  it('refuses translating into the language it is already in', async () => {
    const res = await translate(feature, paula.token, { to: 'en' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SAME_LANGUAGE');
  });
});
