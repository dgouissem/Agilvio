/**
 * Release 3, F13.5 readiness (US-1311): the items of stages 6 to 9 and the
 * tables release 3 added (link_checks, tool_tasks) stay inside their company,
 * through the API and in the database itself; the records of what was sent
 * to Azure DevOps can't be deleted by the API; and every new setting is
 * audited. See docs/security-review-release3.md.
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
const ROLES = ['product_owner', 'requester', 'business_analyst', 'ux_designer', 'tech_lead', 'qa_engineer'];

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
  const spec = await create('functional_spec', 'Identity check spec', items.feature);
  await asOwner(acme.tenantId, (tx) => tx.itemVersion.updateMany({ where: { itemId: spec }, data: { data: { features: [items.feature] } } }));
  await approve(spec);
  await approve(await create('technical_spec', 'Identity check design', items.feature));
  await create('ux_ui_design', 'Identity check screens', items.feature);
  await create('development_preparation', 'Upload ID plan', items.user_story);
  await create('test_strategy', 'Identity check tests', items.feature);

  // Rows of the release 3 tables, as the platform writes them.
  await asOwner(acme.tenantId, async (tx) => {
    await tx.linkCheck.create({ data: { tenantId: acme.tenantId, itemId: items.ux_ui_design, url: 'https://design.example/acme', ok: true, checkedById: alice.userId } });
    await tx.toolTask.create({
      data: {
        tenantId: acme.tenantId,
        projectId: mob,
        planId: items.development_preparation,
        system: 'azure_devops',
        taskKey: 'TSK-01',
        title: 'Add the upload endpoint',
        workItemId: 501,
        url: 'https://dev.azure.com/acme/_workitems/edit/501',
        externalProject: 'Mobile Banking',
        sentVersion: 1,
        sentAt: new Date(),
      },
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-1311 the new stages stay inside their company', () => {
  const NEW = ['ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy'];
  const READS = ['', '/options', '/trace', '/link-checks', '/copyable-test-cases', '/azure-devops', '/github', '/ai/suggestions'];

  it("another company's person gets \"not found\" for every read of a new-stage item, even through their own project", async () => {
    const [mob] = acme.projectIds;
    const [glx] = globex.projectIds;
    for (const stage of NEW) {
      for (const path of READS) {
        // Own company header, Acme's project and item ids.
        const direct = await http().get(`/api/v1/projects/${mob}/items/${items[stage]}${path}`).set(as(gina, globex.tenantId));
        expect(direct.status, `${stage}${path}`).toBe(404);
        // Their own project with Acme's item id.
        const smuggled = await http().get(`/api/v1/projects/${glx}/items/${items[stage]}${path}`).set(as(gina, globex.tenantId));
        expect([404, 409], `${stage}${path} via own project: ${smuggled.status}`).toContain(smuggled.status);
        expect(JSON.stringify(smuggled.body)).not.toContain('Identity check');
      }
      // Acme's company header is refused: Gina is not a member.
      const header = await http().get(`/api/v1/projects/${mob}/items/${items[stage]}`).set(as(gina, acme.tenantId));
      expect([403, 404], stage).toContain(header.status);
    }
  });

  it("can't start, check links or ask AI on another company's item", async () => {
    const [glx] = globex.projectIds;
    const writes: [string, string, object][] = [
      ['post', `/api/v1/projects/${glx}/items`, { stage: 'test_strategy', title: 'Stolen', parentId: items.feature }],
      ['post', `/api/v1/projects/${glx}/items/${items.ux_ui_design}/link-checks`, {}],
      ['post', `/api/v1/projects/${glx}/items/${items.test_strategy}/ai/test-cases`, {}],
    ];
    for (const [, url, body] of writes) {
      const res = await http().post(url).set(as(gina, globex.tenantId)).send(body);
      expect(res.status, url).toBeGreaterThanOrEqual(400);
      expect(res.status, url).not.toBe(500);
    }
    // Nothing was created in Globex from Acme's Feature.
    const created = await asOwner(globex.tenantId, (tx) => tx.item.count({ where: { stage: 'test_strategy' } }));
    expect(created).toBe(0);
  });

  it("the search and dashboard of another company never show the new stages' items", async () => {
    const [glx] = globex.projectIds;
    const search = await http().get(`/api/v1/projects/${glx}/items/search?q=Identity`).set(as(gina, globex.tenantId));
    expect(JSON.stringify(search.body)).not.toContain('Identity check');
    const board = await http().get(`/api/v1/projects/${glx}/dashboard`).set(as(gina, globex.tenantId));
    expect(JSON.stringify(board.body)).not.toContain('Identity check');
  });
});

describe('US-1311 release 3 tables in the database', () => {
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

  it('shows each company only its own link checks and Azure DevOps tasks', async () => {
    for (const table of ['link_checks', 'tool_tasks']) {
      const mine = await inTenant(acme.tenantId, () => db.query(`SELECT count(*)::int AS n FROM ${table}`));
      expect(mine.rows[0].n, table).toBe(1);
      const theirs = await inTenant(globex.tenantId, () => db.query(`SELECT count(*)::int AS n FROM ${table}`));
      expect(theirs.rows[0].n, table).toBe(0);
    }
  });

  it("refuses to write a row for another company, or to change another company's row", async () => {
    await expect(
      inTenant(globex.tenantId, () =>
        db.query(`INSERT INTO link_checks (tenant_id, item_id, url, ok, checked_by) VALUES ($1, $2, 'https://x.example', true, $3)`, [
          acme.tenantId,
          items.ux_ui_design,
          gina.userId,
        ]),
      ),
    ).rejects.toThrow(/row-level security/);
    const changed = await inTenant(globex.tenantId, () => db.query(`UPDATE tool_tasks SET title = 'Hijacked' WHERE task_key = 'TSK-01'`));
    expect(changed.rowCount).toBe(0);
  });

  it("refuses everything without a company chosen", async () => {
    await db.query('BEGIN');
    try {
      await expect(db.query('SELECT count(*) FROM tool_tasks')).rejects.toThrow();
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it("the API's role cannot delete the record of the tasks it sent", async () => {
    const [{ allowed }] = (await db.query(`SELECT has_table_privilege(current_user, 'tool_tasks', 'DELETE') AS allowed`)).rows;
    expect(allowed).toBe(false);
  });
});

describe('US-1311 new settings are audited', () => {
  const src = join(import.meta.dirname, '../src');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? (n === 'generated' ? [] : files(join(dir, n))) : n.endsWith('.ts') ? [join(dir, n)] : []));
  const source = files(src).map((f) => readFileSync(f, 'utf8')).join('\n');

  it('records changes to the branch pattern, rule sets with new stages, tasks sent or removed, and AI decisions', () => {
    for (const action of ['tenant.branch_pattern_changed', 'approval_rules.stages_added', 'plan.tasks_sent_to_ado', 'ado_task.removed', 'ai_suggestion.decided']) {
      expect(source.includes(`'${action}'`), action).toBe(true);
    }
  });
});
