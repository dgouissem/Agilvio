/**
 * Epic 4, F4.4: Markdown export of an item or a whole stage (US-415), in the
 * language picked or inherited (US-416), with the template version stored
 * with each export (US-417).
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LATEST_TEMPLATE } from '../src/exports/templates/index.js';
import { addToProjects, apiRoleClient, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let project: string;
let otherProject: string;
type Person = { userId: string; token: string };
let paula: Person; // Product Owner and project admin
let olga: Person; // Product Owner who approves
let dev: Person; // Developer (view only)
let outsider: Person; // in Acme, not on the project
let gus: Person; // Globex

const http = () => request(app.getHttpServer());
const as = (who: Person, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${who.token}`, 'X-Tenant-Id': tenantId });
const items = (p = project) => `/api/v1/projects/${p}/items`;
const exportsUrl = (p = project) => `/api/v1/projects/${p}/exports`;

async function create(who: Person, stage: string, title: string) {
  const res = await http().post(items()).set(as(who)).send({ stage, title });
  expect(res.status).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
}

async function save(who: Person, id: string, data: Record<string, unknown>) {
  const d = (await http().get(`${items()}/${id}`).set(as(who)).expect(200)).body;
  await http()
    .put(`${items()}/${id}/draft`)
    .set(as(who))
    .send({ revision: d.version.revision, title: d.item.title, ownerId: d.item.ownerId, contentLanguage: 'en', data: { ...d.version.data, ...data } })
    .expect(200);
}

const asOwner = <T>(tenantId: string, fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });

/** Stands in for a finished review, with one approval by Olga: the reviews flow has its own tests. */
const approve = (id: string) =>
  asOwner(acme.tenantId, async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = '2026-12-20T09:00:00Z' WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`INSERT INTO reviews (id, tenant_id, item_id, version_number, round, kind, step_position, needed, user_id, status, asked_at)
      VALUES (gen_random_uuid(), ${acme.tenantId}::uuid, ${id}::uuid, 1, 1, 'approver', 1, 1, ${olga.userId}::uuid, 'pending', now())`;
    await tx.$executeRaw`UPDATE reviews SET status = 'approved', decided_at = '2026-12-21T10:00:00Z' WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = '2026-12-21T10:00:00Z' WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });

let approved: { id: string; code: string };
let draft: { id: string; code: string };

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB', 'CRM']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  [project, otherProject] = acme.projectIds;
  const person = async (name: string, role: string, admin = false) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], [role], admin);
    return p;
  };
  paula = await person('Paula Owner', 'product_owner', true);
  olga = await person('Olga Approver', 'product_owner');
  dev = await person('Dev Eloper', 'developer');
  outsider = await createPerson(owner, issuer, acme.tenantId, 'Otto Outsider');
  await addToProjects(owner, acme.tenantId, outsider.userId, [otherProject], ['product_owner']);
  gus = await createPerson(owner, issuer, globex.tenantId, 'Gus Globex');
  await addToProjects(owner, globex.tenantId, gus.userId, [globex.projectIds[0]], ['product_owner']);

  approved = await create(paula, 'business_request', 'Mobile account opening');
  await save(paula, approved.id, { problem: 'Customers wait | days for a branch appointment to open an account.', urgency: 'high', in_scope: ['Retail customers'] });
  await approve(approved.id);
  draft = await create(paula, 'business_request', 'Branch closures');
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('exporting an item (US-415)', () => {
  it('writes a Markdown file that states project, item, version, language, date and approval status', async () => {
    const res = await http().post(exportsUrl()).set(as(paula)).send({ itemId: approved.id, language: 'en' }).expect(201);
    const md: string = res.body.content;
    expect(res.body).toMatchObject({ scope: 'item', stage: 'business_request', itemId: approved.id, language: 'en', templateVersion: LATEST_TEMPLATE.version });
    expect(res.body.fileName).toBe(`${approved.code}-v1-en.md`);
    expect(md).toContain(`# ${approved.code} Mobile account opening`);
    expect(md).toContain(`| Project | MOB Acme MOB |`);
    expect(md).toContain('| Version | 1 |');
    expect(md).toContain('| Approval status | Approved · Decided 2026-12-21 · Approved by Olga Approver (2026-12-21) |');
    expect(md).toContain('| Document language | English (UK) |');
    expect(md).toMatch(/\| Exported \| \d{4}-\d\d-\d\d \d\d:\d\d UTC, Paula Owner \|/);
    expect(md).toContain('## Business problem or opportunity\n\nCustomers wait | days');
    expect(md).toContain('## Urgency\n\nHigh');
    expect(res.body.sources).toEqual([{ itemId: approved.id, code: approved.code, versionNumber: 1, status: 'approved', order: 0 }]);
  });

  it('lets anyone on the project export, including view-only roles', async () => {
    await http().post(exportsUrl()).set(as(dev)).send({ itemId: draft.id }).expect(201);
  });

  it('refuses people off the project and other companies', async () => {
    await http().post(exportsUrl()).set(as(outsider)).send({ itemId: draft.id }).expect(404);
    await http().post(exportsUrl()).set(as(gus, globex.tenantId)).send({ itemId: draft.id }).expect(404);
    await http().post(exportsUrl()).set(as(gus)).send({ itemId: draft.id }).expect(403);
    await http().post(exportsUrl(otherProject)).set(as(outsider)).send({ itemId: draft.id }).expect(404);
  });

  it('exports only an approved version when asked, and says when there is none', async () => {
    await http().post(exportsUrl()).set(as(paula)).send({ itemId: draft.id, approvedOnly: true }).expect(409, { code: 'NO_APPROVED_VERSION' });
    await http().post(exportsUrl()).set(as(paula)).send({}).expect(400);
    await http().post(exportsUrl()).set(as(paula)).send({ itemId: draft.id, stage: 'epic' }).expect(400);
  });
});

describe('exporting a whole stage (US-415)', () => {
  it('holds every item of the stage, in code order, each with its status', async () => {
    const res = await http().post(exportsUrl()).set(as(paula)).send({ stage: 'business_request', language: 'en' }).expect(201);
    const md: string = res.body.content;
    expect(res.body.fileName).toMatch(/^MOB-BR-all-en-\d{4}-\d\d-\d\d\.md$/);
    expect(md).toContain('# Business request: Acme MOB');
    expect(md).toContain('| Items | 2 |');
    expect(md.indexOf(`## ${approved.code}`)).toBeLessThan(md.indexOf(`## ${draft.code}`));
    expect(md).toContain('| Approval status | Draft |');
    expect(res.body.sources.map((s: { code: string }) => s.code)).toEqual([approved.code, draft.code]);
  });

  it('keeps only approved items when asked', async () => {
    const res = await http().post(exportsUrl()).set(as(paula)).send({ stage: 'business_request', approvedOnly: true, language: 'en' }).expect(201);
    expect(res.body.content).toContain('| Versions | Approved versions only |');
    expect(res.body.content).not.toContain(draft.code);
    const empty = await http().post(exportsUrl()).set(as(paula)).send({ stage: 'epic', language: 'en' }).expect(201);
    expect(empty.body.content).toContain('_No items._');
  });
});

describe('export language (US-416)', () => {
  const language = async (body: Record<string, unknown> = {}) =>
    (await http().post(exportsUrl()).set(as(paula)).send({ itemId: approved.id, ...body }).expect(201)).body.language;
  const setUser = (lang: 'en' | 'fr' | null) => owner.user.update({ where: { id: paula.userId }, data: { preferredLanguage: lang } });
  const setCompany = (lang: 'en' | 'fr') => asOwner(acme.tenantId, (tx) => tx.tenantSettings.update({ where: { tenantId: acme.tenantId }, data: { defaultLanguage: lang } }));

  it('follows: the pick, then the project, then the person, then the company, then English', async () => {
    await setUser(null);
    await setCompany('en');
    expect(await language()).toBe('en');
    await setCompany('fr');
    expect(await language()).toBe('fr');
    await setUser('en');
    expect(await language()).toBe('en');
    await http().patch(`/api/v1/projects/${project}`).set(as(paula)).send({ language: 'fr' }).expect(200);
    expect(await language()).toBe('fr');
    expect(await language({ language: 'en' })).toBe('en');
    await http().patch(`/api/v1/projects/${project}`).set(as(paula)).send({ language: null }).expect(200);
    await setCompany('en');
    await setUser(null);
  });

  it('writes the French document in French', async () => {
    const md = (await http().post(exportsUrl()).set(as(paula)).send({ itemId: approved.id, language: 'fr' }).expect(201)).body.content;
    expect(md).toContain('| Projet | MOB Acme MOB |');
    expect(md).toContain('| Statut d’approbation | Approuvé · Décidé le 2026-12-21 · Approuvé par Olga Approver (2026-12-21) |');
    expect(md).toContain('| Langue du document | Français |');
  });

  it('lets only a project admin set the project language', async () => {
    await http().patch(`/api/v1/projects/${project}`).set(as(dev)).send({ language: 'fr' }).expect(403);
    await http().patch(`/api/v1/projects/${project}`).set(as(paula)).send({ language: 'el' }).expect(400);
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.some((e) => e.action === 'project.settings.changed')).toBe(true);
  });
});

describe('kept exports (US-417)', () => {
  it('stores the template version and gives the same file back', async () => {
    const made = (await http().post(exportsUrl()).set(as(paula)).send({ itemId: approved.id, language: 'en' }).expect(201)).body;
    const again = (await http().get(`${exportsUrl()}/${made.id}`).set(as(dev)).expect(200)).body;
    expect(again.content).toBe(made.content);
    expect(again.templateVersion).toBe(LATEST_TEMPLATE.version);
    expect(again.sha256).toBe(createHash('sha256').update(made.content).digest('hex'));
    const list = (await http().get(`${exportsUrl()}?itemId=${approved.id}`).set(as(paula)).expect(200)).body;
    expect(list[0]).toMatchObject({ id: made.id, templateVersion: LATEST_TEMPLATE.version, createdByName: 'Paula Owner' });
    expect(list[0].content).toBeUndefined();
    await http().get(`${exportsUrl()}/${made.id}`).set(as(gus, globex.tenantId)).expect(404);
  });

  it('records each export in the audit log', async () => {
    const events = await auditEvents(owner, acme.tenantId);
    expect(events.find((e) => e.action === 'export.created')).toMatchObject({ recordType: 'Export', actorUserId: expect.any(String) });
  });

  it('can not be changed or removed by the API', async () => {
    const db = await apiRoleClient();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(db.query(`UPDATE exports SET content = 'x'`)).rejects.toThrow(/permission denied/);
      await db.query('ROLLBACK');
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
      await expect(db.query(`DELETE FROM exports`)).rejects.toThrow(/permission denied/);
      await db.query('ROLLBACK');
    } finally {
      await db.end();
    }
  });
});
