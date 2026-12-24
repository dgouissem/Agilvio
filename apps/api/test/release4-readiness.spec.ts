/**
 * Release 4, F17.5 readiness (US-1711): the items of stages 10 to 12 and the
 * tables release 4 added (tool_defects, item_releases) stay inside their
 * company, through the API and in the database itself; the records of the
 * Bugs sent to Azure DevOps can't be deleted and "released in" marks can't
 * be changed by the API; and every new action is audited. See
 * docs/security-review-release4.md.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import { addToProjects, apiRoleClient, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
type Person = { userId: string; token: string };
let alice: Person; // Acme: every writer role
let gina: Person; // Globex: the same roles in her own company
const items: Record<string, string> = {};

const http = () => request(app.getHttpServer());
const as = (p: Person, tenantId: string) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': tenantId });
const asOwner = <T>(tenantId: string, fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
const approve = (id: string) =>
  asOwner(acme.tenantId, async (tx) => {
    await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${id}::uuid`;
    await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${id}::uuid`;
  });
const ROLES = ['product_owner', 'requester', 'business_analyst', 'tech_lead', 'developer', 'qa_engineer', 'release_owner'];

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  alice = await createPerson(owner, issuer, acme.tenantId, 'Alice Writer');
  await addToProjects(owner, acme.tenantId, alice.userId, acme.projectIds, ROLES);
  gina = await createPerson(owner, issuer, globex.tenantId, 'Gina Globex');
  await addToProjects(owner, globex.tenantId, gina.userId, globex.projectIds, ROLES);

  const [mob] = acme.projectIds;
  const create = async (stage: string, title: string, parentId?: string) => {
    const res = await http().post(`/api/v1/projects/${mob}/items`).set(as(alice, acme.tenantId)).send({ stage, title, ...(parentId ? { parentId } : {}) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    items[stage] = res.body.id;
    return res.body.id as string;
  };
  await approve(await create('business_request', 'Open accounts online'));
  await approve(await create('epic', 'Digital onboarding', items.business_request));
  await approve(await create('feature', 'Identity check', items.epic));
  await approve(await create('user_story', 'Upload my ID card', items.feature));
  await approve(await create('development_preparation', 'Upload ID plan', items.user_story));
  await approve(await create('implementation', 'Identity check built', items.development_preparation));
  await approve(await create('test_strategy', 'Identity check tests', items.feature));
  await create('qa_validation', 'Identity check run', items.test_strategy);
  await create('acceptance_release', 'Identity check release');

  // Rows of the release 4 tables, as the platform writes them.
  await asOwner(acme.tenantId, async (tx) => {
    await tx.toolDefect.create({
      data: {
        tenantId: acme.tenantId,
        projectId: mob,
        runId: items.qa_validation,
        system: 'azure_devops',
        defectKey: 'DEF-01',
        title: 'Expired card is accepted',
        severity: 'major',
        workItemId: 601,
        url: 'https://dev.azure.com/acme/_workitems/edit/601',
        externalProject: 'Mobile Banking',
        sentHash: 'h1',
        sentAt: new Date(),
      },
    });
    await tx.itemRelease.create({
      data: { tenantId: acme.tenantId, projectId: mob, itemId: items.feature, releaseId: items.acceptance_release, releaseVersion: 1, releaseName: 'Identity check 1.0', releasedAt: new Date() },
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-1711 the last stages stay inside their company', () => {
  const NEW = ['implementation', 'qa_validation', 'acceptance_release'];
  const READS = ['', '/options', '/trace', '/azure-devops', '/github', '/ai/suggestions'];

  it("another company's person gets \"not found\" for every read of a stage 10 to 12 item, even through their own project", async () => {
    const [mob] = acme.projectIds;
    const [glx] = globex.projectIds;
    for (const stage of NEW) {
      for (const path of READS) {
        const direct = await http().get(`/api/v1/projects/${mob}/items/${items[stage]}${path}`).set(as(gina, globex.tenantId));
        expect(direct.status, `${stage}${path}`).toBe(404);
        const smuggled = await http().get(`/api/v1/projects/${glx}/items/${items[stage]}${path}`).set(as(gina, globex.tenantId));
        expect([404, 409], `${stage}${path} via own project: ${smuggled.status}`).toContain(smuggled.status);
        expect(JSON.stringify(smuggled.body)).not.toContain('Identity check');
      }
      const header = await http().get(`/api/v1/projects/${mob}/items/${items[stage]}`).set(as(gina, acme.tenantId));
      expect([403, 404], stage).toContain(header.status);
    }
  });

  it("can't start from, import results into, summarise or draft on another company's item", async () => {
    const [glx] = globex.projectIds;
    const xml = '<testsuite><testcase name="TC-01 works"/></testsuite>';
    const writes: [string, string | object, string?][] = [
      [`/api/v1/projects/${glx}/items`, { stage: 'implementation', title: 'Stolen', parentId: items.development_preparation }],
      [`/api/v1/projects/${glx}/items`, { stage: 'qa_validation', title: 'Stolen', parentId: items.test_strategy }],
      [`/api/v1/projects/${glx}/items/${items.qa_validation}/junit`, xml, 'application/xml'],
      [`/api/v1/projects/${glx}/items/${items.qa_validation}/ai/test-run-summary`, {}],
      [`/api/v1/projects/${glx}/items/${items.acceptance_release}/ai/draft`, { fields: ['release_notes'] }],
    ];
    for (const [url, body, type] of writes) {
      const req = http().post(url).set(as(gina, globex.tenantId));
      const res = type ? await req.set('Content-Type', type).send(body as string) : await req.send(body as object);
      expect(res.status, url).toBeGreaterThanOrEqual(400);
      expect(res.status, url).not.toBe(500);
      expect(JSON.stringify(res.body)).not.toContain('Identity check');
    }
    const created = await asOwner(globex.tenantId, (tx) => tx.item.count({ where: { stage: { in: NEW } } }));
    expect(created).toBe(0);
  });

  it("another company's search, dashboard and trace never show the last stages' items, defects or releases", async () => {
    const [glx] = globex.projectIds;
    const search = await http().get(`/api/v1/projects/${glx}/items/search?q=Identity`).set(as(gina, globex.tenantId));
    expect(JSON.stringify(search.body)).not.toContain('Identity check');
    const board = await http().get(`/api/v1/projects/${glx}/dashboard`).set(as(gina, globex.tenantId)).expect(200);
    expect(JSON.stringify(board.body)).not.toContain('Identity check');
    expect(board.body.releases).toEqual([]);
    expect(board.body.totals.openDefects?.total ?? 0).toBe(0);
  });
});

describe('US-1711 release 4 tables in the database', () => {
  let db: pg.Client;
  beforeAll(async () => {
    db = await apiRoleClient();
  });
  afterAll(() => db.end());

  const inTenant = async <T>(tenantId: string, fn: () => Promise<T>) => {
    await db.query('BEGIN');
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      return await fn();
    } finally {
      await db.query('ROLLBACK');
    }
  };

  it('shows each company only its own defects sent as Bugs and "released in" marks', async () => {
    for (const table of ['tool_defects', 'item_releases']) {
      const mine = await inTenant(acme.tenantId, () => db.query(`SELECT count(*)::int AS n FROM ${table}`));
      expect(mine.rows[0].n, table).toBe(1);
      const theirs = await inTenant(globex.tenantId, () => db.query(`SELECT count(*)::int AS n FROM ${table}`));
      expect(theirs.rows[0].n, table).toBe(0);
    }
  });

  it("refuses to write a row for another company, or to change another company's row", async () => {
    const [mob] = acme.projectIds;
    await expect(
      inTenant(globex.tenantId, () =>
        db.query(
          `INSERT INTO item_releases (id, tenant_id, project_id, item_id, release_id, release_version, release_name, released_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, 1, 'x', now())`,
          [acme.tenantId, mob, items.user_story, items.acceptance_release],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    const changed = await inTenant(globex.tenantId, () => db.query(`UPDATE tool_defects SET title = 'Hijacked' WHERE defect_key = 'DEF-01'`));
    expect(changed.rowCount).toBe(0);
  });

  it('refuses everything without a company chosen', async () => {
    for (const table of ['tool_defects', 'item_releases']) {
      await db.query('BEGIN');
      try {
        await expect(db.query(`SELECT count(*) FROM ${table}`), table).rejects.toThrow();
      } finally {
        await db.query('ROLLBACK');
      }
    }
  });

  it("the API's role cannot delete the Bugs it sent, nor change or delete a \"released in\" mark", async () => {
    const can = async (table: string, privilege: string) =>
      (await db.query(`SELECT has_table_privilege(current_user, $1, $2) AS allowed`, [table, privilege])).rows[0].allowed as boolean;
    expect(await can('tool_defects', 'DELETE')).toBe(false);
    expect(await can('item_releases', 'UPDATE')).toBe(false);
    expect(await can('item_releases', 'DELETE')).toBe(false);
  });
});

describe('US-1711 new actions are audited', () => {
  const src = join(import.meta.dirname, '../src');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? (n === 'generated' ? [] : files(join(dir, n))) : n.endsWith('.ts') ? [join(dir, n)] : []));
  const source = files(src).map((f) => readFileSync(f, 'utf8')).join('\n');

  it('records defects sent as Bugs, releases marking and tagging items, and draft GitHub releases', () => {
    for (const action of ['qa_validation.defects_sent_to_ado', 'release.items_marked', 'release.tagged_in_ado', 'release.github_draft_created']) {
      expect(source.includes(`'${action}'`), action).toBe(true);
    }
  });
});
