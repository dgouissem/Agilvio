/**
 * US-419: a pilot company's data is exportable in a documented format and
 * deletable on request. The deletion is tested here: every row of the
 * company goes, from every table, and nothing of another company does.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { companyTables, deletionOrder, eraseCompany, exportCompany, type CompanyFiles, type CompanyIdentity } from '../src/company-data/company-data.js';
import { addMember, addToProjects, apiRoleClient, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
type Person = { userId: string; token: string };
let rita: Person; // Acme requester
let paula: Person; // Acme Product Owner, also in Globex
let gus: Person; // Globex

const http = () => request(app.getHttpServer());
const as = (who: Person, tenantId: string) => ({ Authorization: `Bearer ${who.token}`, 'X-Tenant-Id': tenantId });

/** Fills a company the way people do: items, a file, comments, a Submit, links, records, an export. */
async function populate(company: Company, writer: Person, reviewer: Person) {
  const project = company.projectIds[0];
  const items = `/api/v1/projects/${project}/items`;
  const h = as(writer, company.tenantId);
  const a = (await http().post(items).set(h).send({ stage: 'business_request', title: 'Mobile account opening' }).expect(201)).body.id;
  const b = (await http().post(items).set(h).send({ stage: 'business_request', title: 'Branch closures' }).expect(201)).body.id;
  const d = (await http().get(`${items}/${a}`).set(h).expect(200)).body;
  await http().post(`${items}/${a}/files`).set(h).attach('file', Buffer.from('survey'), { filename: 'survey.pdf', contentType: 'application/pdf' }).expect(201);
  await http()
    .put(`${items}/${a}/draft`)
    .set(h)
    .send({
      revision: d.version.revision,
      title: d.item.title,
      ownerId: d.item.ownerId,
      contentLanguage: 'en',
      data: {
        description: 'Open an account from the phone.',
        problem: 'New customers wait five days and visit a branch to open an account today.',
        current_situation: 'Paper forms in branches.',
        desired_outcome: 'Accounts opened in under 10 minutes.',
        business_value: 'More customers.',
        impacted_groups: [{ group: 'New customers' }],
        in_scope: ['Mobile app'],
        urgency: 'medium',
        requester: writer.userId,
        business_owner: writer.userId,
      },
    })
    .expect(200);
  const thread = (await http().post(`${items}/${a}/comments`).set(h).send({ body: 'Who signs this off?', field: 'problem' }).expect(201)).body.id;
  await http().post(`${items}/${a}/comments`).set(as(reviewer, company.tenantId)).send({ body: 'The business owner.', parentId: thread }).expect(201);
  await http().post(`${items}/${a}/submit`).set(h).send({ revision: d.version.revision + 1 }).expect(201);
  await http().post(`${items}/${b}/links`).set(h).send({ toItemId: a, type: 'depends_on' }).expect(201);
  await http()
    .post(`${items}/${a}/records`)
    .set(as(reviewer, company.tenantId))
    .send({ kind: 'risk', title: 'Old phones', likelihood: 'medium', impact: 'high', ownerId: reviewer.userId, mitigation: 'Fallback' })
    .expect(201);
  await http().post(`/api/v1/projects/${project}/exports`).set(h).send({ itemId: a, language: 'en' }).expect(201);
}

/** Rows per company table for one company, read as the owner in its context. */
async function counts(tenantId: string) {
  return owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const out: Record<string, number> = {};
    for (const t of await companyTables(tx)) {
      const [{ n }] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${t}" WHERE tenant_id = $1::uuid`, tenantId);
      out[t] = n;
    }
    return out;
  });
}

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  rita = await createPerson(owner, issuer, acme.tenantId, 'Rita Requester');
  paula = await createPerson(owner, issuer, acme.tenantId, 'Paula Owner');
  await addToProjects(owner, acme.tenantId, rita.userId, [acme.projectIds[0]], ['requester']);
  await addToProjects(owner, acme.tenantId, paula.userId, [acme.projectIds[0]], ['product_owner']);
  await addMember(owner, globex.tenantId, paula.userId);
  await addToProjects(owner, globex.tenantId, paula.userId, [globex.projectIds[0]], ['product_owner']);
  gus = await createPerson(owner, issuer, globex.tenantId, 'Gus Globex');
  await addToProjects(owner, globex.tenantId, gus.userId, [globex.projectIds[0]], ['requester']);
  // Sign-in links a token to each person (keycloak_subject), as in real use.
  for (const [p, t] of [[rita, acme], [paula, acme], [gus, globex]] as const) await http().get('/api/v1/me').set(as(p, t.tenantId)).expect(200);

  await populate(acme, rita, paula);
  await populate(globex, gus, paula);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('company export (US-419)', () => {
  it('holds every company table, the company’s people and files, and nothing of another company', async () => {
    const files: CompanyFiles = {
      async *list(tenantId) {
        yield { path: `items/${tenantId}/survey.pdf`, data: Buffer.from('survey') };
      },
      removeAll: async () => undefined,
    };
    const data = await exportCompany(owner, acme.slug, files);
    expect(data.manifest).toMatchObject({ format: 'delivery-platform-company-export', formatVersion: 1, company: { id: acme.tenantId, slug: acme.slug }, files: 1 });
    expect(Object.keys(data.manifest.tables).sort()).toEqual((await companyTables(owner)).sort());
    expect(data.manifest.tables).toEqual(await counts(acme.tenantId));
    for (const t of ['items', 'item_versions', 'item_history', 'item_files', 'comments', 'reviews', 'notifications', 'project_records', 'item_links', 'exports', 'audit_events', 'approval_rule_sets']) {
      expect(data.manifest.tables[t], t).toBeGreaterThan(0);
    }
    expect(JSON.stringify(data.tables)).not.toContain(globex.tenantId);
    expect(data.users.map((u) => u.id).sort()).toEqual([acme.adminUserId, rita.userId, paula.userId].sort());
    expect(Object.keys(data.users[0]!).sort()).toEqual(['created_at', 'display_name', 'email', 'id', 'preferred_language']);
  });
});

describe('company erasure (US-419)', () => {
  it('can not be done by the API, whatever it sets', async () => {
    const db = await apiRoleClient();
    try {
      for (const sql of ['DELETE FROM audit_events', 'DELETE FROM item_history', `DELETE FROM approval_rule_sets WHERE status = 'published'`, 'DELETE FROM tenants']) {
        await db.query('BEGIN');
        await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [acme.tenantId]);
        await db.query(`SELECT set_config('app.erasing_tenant', $1, true)`, [acme.tenantId]);
        await expect(db.query(sql), sql).rejects.toThrow();
        await db.query('ROLLBACK');
      }
    } finally {
      await db.end();
    }
  });

  it('deletes every row of the company and its people, and leaves the other company whole', async () => {
    const globexBefore = await counts(globex.tenantId);
    const acmeBefore = await counts(acme.tenantId);
    const removed: string[] = [];
    const deleted: string[] = [];
    const files: CompanyFiles = { async *list() {}, removeAll: async (t) => void removed.push(t) };
    const identity: CompanyIdentity = { deleteAccount: async (s) => void deleted.push(s), removeProvider: async () => undefined };
    const subjects = await owner.user.findMany({ where: { id: { in: [rita.userId, paula.userId] } }, select: { id: true, keycloakSubject: true } });

    const receipt = await eraseCompany(owner, acme.slug, { files, identity, backupRetentionDays: 35 });

    expect(receipt.tables).toEqual(acmeBefore);
    expect(Object.values(await counts(acme.tenantId)).every((n) => n === 0)).toBe(true);
    expect(await counts(globex.tenantId)).toEqual(globexBefore);
    expect(await owner.tenant.findUnique({ where: { id: acme.tenantId } })).toBeNull();
    expect(await owner.tenant.findUnique({ where: { id: globex.tenantId } })).not.toBeNull();

    // Rita and the Acme admin were only in Acme; Paula is also in Globex.
    expect(await owner.user.findUnique({ where: { id: rita.userId } })).toBeNull();
    expect(await owner.user.findUnique({ where: { id: acme.adminUserId } })).toBeNull();
    expect(await owner.user.findUnique({ where: { id: paula.userId } })).not.toBeNull();
    expect(receipt).toMatchObject({ usersDeleted: 2, usersKept: 1, filesRemoved: true });
    expect(removed).toEqual([acme.tenantId]);
    const ritaSubject = subjects.find((s) => s.id === rita.userId)!.keycloakSubject!;
    expect(deleted).toContain(ritaSubject);
    expect(deleted).not.toContain(subjects.find((s) => s.id === paula.userId)!.keycloakSubject);
    expect(receipt.backupsExpireBy).toMatch(/^\d{4}-\d\d-\d\d$/);

    // Globex still works for Paula and Gus.
    await http().get(`/api/v1/projects/${globex.projectIds[0]}/items`).set(as(paula, globex.tenantId)).expect(200);
    await http().get(`/api/v1/projects/${globex.projectIds[0]}/items`).set(as(gus, globex.tenantId)).expect(200);
  });

  it('refuses a company that does not exist', async () => {
    await expect(eraseCompany(owner, randomUUID(), { backupRetentionDays: 35 })).rejects.toThrow(/No company/);
  });
});

describe('deletion order', () => {
  it('empties tables that point to a table before it, and refuses a loop', () => {
    expect(deletionOrder(['items', 'item_versions', 'projects'], [
      { child: 'items', parent: 'projects' },
      { child: 'item_versions', parent: 'items' },
    ])).toEqual(['item_versions', 'items', 'projects']);
    expect(() => deletionOrder(['a', 'b'], [{ child: 'a', parent: 'b' }, { child: 'b', parent: 'a' }])).toThrow(/cycle/);
  });
});
