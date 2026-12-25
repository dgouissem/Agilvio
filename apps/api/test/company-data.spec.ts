/**
 * US-419: a pilot company's data is exportable in a documented format and
 * deletable on request. The deletion is tested here: every row of the
 * company goes, from every table, and nothing of another company does.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { companyTables, deletionOrder, eraseCompany, exportCompany, type CompanyFiles, type CompanyIdentity, type CompanyIntegrations } from '../src/company-data/company-data.js';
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

/**
 * Release 2 data (US-805): connections to Azure DevOps (with a secret) and
 * GitHub, mappings, sent and published items, sync jobs, a proposal, a code
 * link and an AI request, as the integrations write them.
 */
async function populateRelease2(company: Company, person: Person, installationId: number) {
  const projectId = company.projectIds[0]!;
  await owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${company.tenantId}, true)`;
    const item = await tx.item.findFirstOrThrow({ where: { projectId }, orderBy: { code: 'asc' } });
    const by = { createdById: person.userId, updatedById: person.userId };
    const ado = await tx.integrationConnection.create({
      data: { tenantId: company.tenantId, kind: 'azure_devops', status: 'active', settings: { organizationUrl: 'https://dev.azure.com/acme', authMethod: 'pat' }, secretRef: `t-${company.tenantId}-azure-devops`, ...by },
    });
    const gh = await tx.integrationConnection.create({
      data: { tenantId: company.tenantId, kind: 'github', status: 'active', settings: { installationId, account: 'acme-bank', accountType: 'Organization', repositorySelection: 'selected', repositories: [{ id: 901, fullName: 'acme-bank/delivery-docs' }] }, ...by },
    });
    // Release 5 (US-2204): Jira with its keys, GitHub Issues without a secret, and what was sent there.
    await tx.integrationConnection.create({
      data: { tenantId: company.tenantId, kind: 'jira', status: 'disconnected', settings: { site: { id: 's', name: 'acme', url: 'https://acme.atlassian.net' }, sites: [], approvedAt: '2026-12-25T00:00:00Z' }, ...by },
    });
    await tx.integrationConnection.create({ data: { tenantId: company.tenantId, kind: 'github_issues', status: 'active', settings: { installationId, account: 'acme-bank', site: 'https://github.com/acme-bank', boards: true }, ...by } });
    const sent = { tenantId: company.tenantId, projectId, url: 'https://acme.atlassian.net/browse/MOB-1', externalProject: '10000', sentAt: new Date() };
    await tx.toolTask.create({ data: { ...sent, planId: item.id, system: 'jira', taskKey: 'TSK-01', title: 'Build', ticketId: 'MOB-1', sentVersion: 1 } });
    await tx.toolDefect.create({ data: { ...sent, runId: item.id, system: 'github_issues', defectKey: 'DEF-01', title: 'Wrong', ticketId: '7', sentHash: 'h' } });
    await tx.toolUsage.create({ data: { tenantId: company.tenantId, system: 'jira', hour: new Date('2026-12-25T07:00:00Z'), calls: 3, points: 9, refused: 0 } });
    await tx.toolMapping.create({ data: { tenantId: company.tenantId, projectId, system: 'azure_devops', connectionId: ado.id, externalProjectId: 'p-1', externalProjectName: 'Mobile', area: 'Mobile', process: 'agile', processName: 'Agile', types: {}, ...by } });
    await tx.gitHubProjectMapping.create({ data: { tenantId: company.tenantId, projectId, connectionId: gh.id, repositoryId: 901n, repositoryFullName: 'acme-bank/delivery-docs', branch: 'main', folder: 'docs/projects/mob', ...by } });
    await tx.externalReference.create({ data: { tenantId: company.tenantId, projectId, itemId: item.id, system: 'azure_devops', externalProject: 'p-1', externalId: '101', url: 'https://dev.azure.com/acme/Mobile/_workitems/edit/101' } });
    await tx.externalReference.create({ data: { tenantId: company.tenantId, projectId, itemId: item.id, system: 'github', externalProject: 'acme-bank/delivery-docs', externalId: `docs/projects/mob/01-business-request/${item.code}.md`, url: 'https://github.com/acme-bank/delivery-docs/blob/main/x.md' } });
    await tx.syncJob.create({ data: { tenantId: company.tenantId, projectId, itemId: item.id, kind: 'push_item', dedupeKey: `push:${item.id}`, status: 'succeeded', createdById: person.userId } });
    await tx.toolProposal.create({ data: { tenantId: company.tenantId, projectId, itemId: item.id, system: 'azure_devops', ticketId: '101', boardRev: 3, approvedVersion: 1, fields: { title: { sent: 'a', now: 'b' } } } });
    await tx.codeLink.create({ data: { tenantId: company.tenantId, projectId, itemId: item.id, repositoryId: 902n, repositoryFullName: 'acme-bank/mobile-app', kind: 'pull', branch: 'feature/x', number: 7, url: 'https://github.com/acme-bank/mobile-app/pull/7', state: 'open', source: 'auto' } });
    await tx.aiRequest.create({ data: { tenantId: company.tenantId, userId: person.userId, projectId, itemId: item.id, purpose: 'draft', promptId: 'draft-field', promptVersion: 1, provider: 'fake', model: 'fake', outcome: 'ok' } });
  });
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
  await populateRelease2(acme, rita, 4242);
  await populateRelease2(globex, gus, 5151);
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
    for (const t of [
      'items', 'item_versions', 'item_history', 'item_files', 'comments', 'reviews', 'notifications', 'project_records', 'item_links', 'exports', 'audit_events', 'approval_rule_sets',
      // Release 2 (US-805): AI logs, sync records, what was sent or published, and code links.
      'integration_connections', 'tool_project_mappings', 'github_project_mappings', 'external_references', 'sync_jobs', 'tool_proposals', 'code_links', 'ai_requests',
      // Release 5 (US-2204)
      'tool_tasks', 'tool_defects', 'tool_usage',
    ]) {
      expect(data.manifest.tables[t], t).toBeGreaterThan(0);
    }
    expect(JSON.stringify(data.tables, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain(globex.tenantId);
    expect(data.users.map((u) => u.id).sort()).toEqual([acme.adminUserId, rita.userId, paula.userId].sort());
    expect(Object.keys(data.users[0]!).sort()).toEqual(['created_at', 'display_name', 'email', 'id', 'preferred_language']);
    // A secret's name is exported, never its value (the database holds none).
    expect(data.manifest.secrets).toBe('not_exported');
    expect(data.tables.integration_connections!.find((c) => c.kind === 'azure_devops')).toMatchObject({ secret_ref: `t-${acme.tenantId}-azure-devops` });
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

    const secrets: string[] = [];
    const uninstalled: number[] = [];
    const integrations: CompanyIntegrations = { removeSecret: async (n) => void secrets.push(n), uninstallGitHub: async (i) => void uninstalled.push(i) };

    const receipt = await eraseCompany(owner, acme.slug, { files, identity, integrations, backupRetentionDays: 35 });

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
    // US-805: the integration secret and the GitHub App installation go; what the company's own tools hold is reported.
    // The Jira keys go even when a disconnect should have removed them already.
    expect(secrets).toEqual([`t-${acme.tenantId}-azure-devops`, `t-${acme.tenantId}-jira`]);
    expect(uninstalled).toEqual([4242]);
    expect(receipt).toMatchObject({
      secretsRemoved: secrets,
      gitHubInstallationsRemoved: [4242],
      notDone: [],
      leftInCompanyTools: { toolTickets: 3, toolTicketsIn: { azure_devops: 1, github_issues: 1, jira: 1 }, jiraSites: ['https://acme.atlassian.net'], gitHubFiles: 1, gitHubRepositories: ['acme-bank/delivery-docs'] },
    });
    for (const t of ['integration_connections', 'external_references', 'sync_jobs', 'tool_proposals', 'code_links', 'ai_requests']) expect(receipt.tables[t], t).toBeGreaterThan(0);

    // Globex still works for Paula and Gus.
    await http().get(`/api/v1/projects/${globex.projectIds[0]}/items`).set(as(paula, globex.tenantId)).expect(200);
    await http().get(`/api/v1/projects/${globex.projectIds[0]}/items`).set(as(gus, globex.tenantId)).expect(200);
  });

  it('goes on when a step outside the database fails, and names what is left to do by hand', async () => {
    const other = await createCompany(owner, 'Initech', ['INI']);
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${other.tenantId}, true)`;
      const by = { tenantId: other.tenantId, status: 'active', createdById: other.adminUserId, updatedById: other.adminUserId };
      await tx.integrationConnection.create({ data: { ...by, kind: 'jira', settings: {}, secretRef: `t-${other.tenantId}-jira` } });
      await tx.integrationConnection.create({ data: { ...by, kind: 'azure_devops', settings: {}, secretRef: `t-${other.tenantId}-azure-devops` } });
    });
    const removeSecret = async (n: string) => {
      if (n.endsWith('azure-devops')) throw new Error('vault is busy');
    };
    const receipt = await eraseCompany(owner, other.slug, { integrations: { removeSecret, uninstallGitHub: async () => undefined }, backupRetentionDays: 35 });
    expect(receipt.secretsRemoved).toEqual([`t-${other.tenantId}-jira`]);
    expect(receipt.notDone).toEqual([`secret t-${other.tenantId}-azure-devops: vault is busy`]);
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
