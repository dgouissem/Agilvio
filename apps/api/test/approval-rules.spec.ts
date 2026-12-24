/** Epic 3, F3.1: rule sets, the default template and the two locked rules (US-301 to US-305). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { addToProjects, apiRoleClient, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let admin: string;
let globexAdmin: string;
let po: { userId: string; token: string };
let ba: { userId: string; token: string };
let requester: { userId: string; token: string };
let project: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });

/** Runs SQL as the API's database role inside a company; rolled back after. */
async function asApiRole(tenantId: string, run: (q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<void>) {
  const db = await apiRoleClient();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await run((sql, params) => db.query(sql, params as unknown[]));
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
}

const COMPLETE = (by: string) => ({
  description: 'Open an account from the phone.',
  problem: 'New customers wait five days and visit a branch to open an account today.',
  current_situation: 'Paper forms in branches.',
  desired_outcome: 'Accounts opened in under 10 minutes.',
  business_value: 'More customers.',
  impacted_groups: [{ group: 'New customers' }],
  in_scope: ['Mobile app'],
  urgency: 'medium',
  requester: by,
  business_owner: by,
});

async function newDraft(token: string, ownerId: string) {
  const item = await http().post(`/api/v1/projects/${project}/items`).set(as(token)).send({ stage: 'business_request', title: 'Mobile account opening' }).expect(201);
  await http()
    .put(`/api/v1/projects/${project}/items/${item.body.id}/draft`)
    .set(as(token))
    .send({ revision: 1, title: 'Mobile account opening', ownerId, contentLanguage: 'en', data: COMPLETE(ownerId) })
    .expect(200);
  return item.body.id as string;
}

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  admin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  po = await createPerson(owner, issuer, acme.tenantId, 'Paula');
  ba = await createPerson(owner, issuer, acme.tenantId, 'Bea');
  requester = await createPerson(owner, issuer, acme.tenantId, 'Rita');
  await addToProjects(owner, acme.tenantId, po.userId, [project], ['product_owner']);
  await addToProjects(owner, acme.tenantId, ba.userId, [project], ['business_analyst']);
  await addToProjects(owner, acme.tenantId, requester.userId, [project], ['requester']);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('default template (US-301, US-302)', () => {
  it('a new company starts with version 1 of the default template, published', async () => {
    const res = await http().get('/api/v1/approval-rules').set(as(admin)).expect(200);
    expect(res.body).toMatchObject({ version: 1, note: 'Default template' });
    const summary = res.body.stages.map((s: { stage: string; steps: { role: string; standInRole: string | null }[] }) => [
      s.stage,
      s.steps.map((st) => `${st.role}${st.standInRole ? `/${st.standInRole}` : ''}`).join(' + '),
    ]);
    expect(summary).toEqual([
      ['business_request', 'product_owner/sponsor'],
      ['epic', 'sponsor'],
      ['feature', 'product_owner/sponsor'],
      ['functional_spec', 'product_owner/sponsor + solution_architect'],
      ['user_story', 'product_owner/sponsor'],
      // Release 3, decision Q5 A.
      ['ux_ui_design', 'product_owner/sponsor'],
      ['technical_spec', 'solution_architect/tech_lead'],
      ['development_preparation', 'solution_architect/tech_lead'],
      ['test_strategy', 'product_owner/sponsor + tech_lead/solution_architect'],
      // Release 4, decision Q5 A.
      ['implementation', 'tech_lead/solution_architect'],
      ['qa_validation', 'product_owner/sponsor'],
      ['acceptance_release', 'product_owner + sponsor'],
    ]);
    expect(res.body.stages[0]).toMatchObject({ reasonToReject: true, reasonForChanges: true, reasonToApprove: false, reviewDays: 5 });
  });

  it('each company sees only its own rules; members without admin rights do not see them', async () => {
    const globexRules = await http().get('/api/v1/approval-rules').set(as(globexAdmin, globex.tenantId)).expect(200);
    const acmeRules = await http().get('/api/v1/approval-rules').set(as(admin)).expect(200);
    expect(globexRules.body.id).not.toBe(acmeRules.body.id);
    await http().get('/api/v1/approval-rules').set(as(ba.token)).expect(403);
  });
});

describe('locked rules in the database (US-303, US-304)', () => {
  it('a published rule set can not be changed, even by the API role', async () => {
    await asApiRole(acme.tenantId, async (q) => {
      await expect(q(`UPDATE approval_steps SET min_count = 2`)).rejects.toThrow(/can not be changed/);
    });
    await asApiRole(acme.tenantId, async (q) => {
      await expect(q(`DELETE FROM approval_steps`)).rejects.toThrow(/can not be changed/);
    });
    await asApiRole(acme.tenantId, async (q) => {
      await expect(q(`UPDATE approval_rule_sets SET note = 'x'`)).rejects.toThrow(/can not be changed/);
    });
  });

  it('a step asking for zero people is refused', async () => {
    await asApiRole(acme.tenantId, async (q) => {
      const { rows } = await q(`INSERT INTO approval_rule_sets (id, tenant_id, version) VALUES (gen_random_uuid(), $1, 2) RETURNING id`, [acme.tenantId]);
      await q(`SELECT app.add_default_approval_rules($1, $2)`, [acme.tenantId, rows[0].id]);
      await expect(q(`UPDATE approval_steps SET min_count = 0 WHERE rule_set_id = $1`, [rows[0].id])).rejects.toThrow(/approval_steps_at_least_one/);
    });
  });

  it('a draft can not be published with a stage that has no step', async () => {
    await asApiRole(acme.tenantId, async (q) => {
      const { rows } = await q(`INSERT INTO approval_rule_sets (id, tenant_id, version) VALUES (gen_random_uuid(), $1, 2) RETURNING id`, [acme.tenantId]);
      await q(`SELECT app.add_default_approval_rules($1, $2)`, [acme.tenantId, rows[0].id]);
      await q(`DELETE FROM approval_steps WHERE rule_set_id = $1 AND stage = 'epic'`, [rows[0].id]);
      await expect(q(`UPDATE approval_rule_sets SET status = 'published', published_at = now() WHERE id = $1`, [rows[0].id])).rejects.toThrow(
        /every stage needs at least one approver; missing: epic/,
      );
    });
  });

  it('only one draft at a time, and published rule sets are never deleted', async () => {
    await asApiRole(acme.tenantId, async (q) => {
      await q(`INSERT INTO approval_rule_sets (id, tenant_id, version) VALUES (gen_random_uuid(), $1, 2)`, [acme.tenantId]);
      await expect(q(`INSERT INTO approval_rule_sets (id, tenant_id, version) VALUES (gen_random_uuid(), $1, 3)`, [acme.tenantId])).rejects.toThrow(/one_draft/);
    });
    await asApiRole(acme.tenantId, async (q) => {
      await expect(q(`DELETE FROM approval_rule_sets`)).rejects.toThrow(/published approval rules can not be deleted/);
    });
  });
});

describe('who approves an item (US-301, US-303)', () => {
  // The company admin is also a Product Owner of the project (createCompany).
  const names = (body: { steps: { approvers: { displayName: string; standIn: boolean }[] }[] }) =>
    body.steps[0].approvers.map((a) => `${a.displayName}${a.standIn ? '*' : ''}`).sort();
  const base = (ownerId: string) => ({ title: 'Mobile account opening', ownerId, contentLanguage: 'en', data: COMPLETE(ownerId) });
  const approvers = (itemId: string, token = requester.token) => http().get(`/api/v1/projects/${project}/items/${itemId}/approvers`).set(as(token)).expect(200);

  it('a business request written by the requester goes to the Product Owners', async () => {
    const itemId = await newDraft(requester.token, requester.userId);
    const res = await approvers(itemId);
    expect(res.body).toMatchObject({ ruleSetVersion: 1, problems: [], askNames: [] });
    expect(res.body.steps[0]).toMatchObject({ position: 1, role: 'product_owner', needed: 1, afterPrevious: false });
    expect(names(res.body)).toEqual(['Acme', 'Paula']);
  });

  it('a contributor who edited the version can not approve it', async () => {
    const itemId = await newDraft(requester.token, requester.userId);
    await http().put(`/api/v1/projects/${project}/items/${itemId}/draft`).set(as(requester.token)).send({ ...base(requester.userId), revision: 2, contributorIds: [po.userId] }).expect(200);
    // Listed as a contributor only: still asked.
    expect(names((await approvers(itemId)).body)).toEqual(['Acme', 'Paula']);
    await http().put(`/api/v1/projects/${project}/items/${itemId}/draft`).set(as(po.token)).send({ ...base(requester.userId), revision: 3, contributorIds: [po.userId] }).expect(200);
    expect(names((await approvers(itemId)).body)).toEqual(['Acme']);
  });

  it('when every Product Owner wrote it, Submit is refused until a Sponsor can stand in (US-305)', async () => {
    const itemId = await newDraft(po.token, po.userId);
    await http().put(`/api/v1/projects/${project}/items/${itemId}/draft`).set(as(po.token)).send({ ...base(po.userId), revision: 2, contributorIds: [acme.adminUserId] }).expect(200);
    await http().put(`/api/v1/projects/${project}/items/${itemId}/draft`).set(as(admin)).send({ ...base(po.userId), revision: 3, contributorIds: [acme.adminUserId] }).expect(200);
    expect((await approvers(itemId, po.token)).body.problems).toEqual([{ position: 1, role: 'product_owner', userId: null, reason: 'ONLY_AUTHORS' }]);

    const res = await http().post(`/api/v1/projects/${project}/items/${itemId}/submit`).set(as(po.token)).send({ revision: 4, acceptWarnings: true }).expect(409);
    expect(res.body).toMatchObject({
      code: 'NO_ELIGIBLE_APPROVER',
      stage: 'business_request',
      problems: [{ position: 1, role: 'product_owner', reason: 'ONLY_AUTHORS' }],
      askNames: ['Acme'],
    });

    const sponsor = await createPerson(owner, await createIssuer(), acme.tenantId, 'Sam');
    await addToProjects(owner, acme.tenantId, sponsor.userId, [project], ['sponsor']);
    await http().post(`/api/v1/projects/${project}/items/${itemId}/submit`).set(as(po.token)).send({ revision: 4, acceptWarnings: true }).expect(201);
    const after = await approvers(itemId, po.token);
    expect(names(after.body)).toEqual(['Sam*']);
    expect(after.body.ruleSetVersion).toBe(1);
  });

  it('the project page flags stages nobody on the project can approve (decision 3)', async () => {
    const res = await http().get(`/api/v1/projects/${project}/approval-check`).set(as(ba.token)).expect(200);
    expect(res.body.stages).toEqual([
      { stage: 'functional_spec', problems: [{ position: 2, role: 'solution_architect', userId: null, reason: 'NOBODY' }] },
      // Stages 7 to 9 have their forms since release 3 (F10.1, F11.1, F12.1), and nobody here is an architect or a Tech Lead.
      { stage: 'technical_spec', problems: [{ position: 1, role: 'solution_architect', userId: null, reason: 'NOBODY' }] },
      { stage: 'development_preparation', problems: [{ position: 1, role: 'solution_architect', userId: null, reason: 'NOBODY' }] },
      { stage: 'test_strategy', problems: [{ position: 2, role: 'tech_lead', userId: null, reason: 'NOBODY' }] },
      // Stage 10 has its form since release 4 (F14.1).
      { stage: 'implementation', problems: [{ position: 1, role: 'tech_lead', userId: null, reason: 'NOBODY' }] },
    ]);
    await http().get(`/api/v1/projects/${globex.projectIds[0]}/approval-check`).set(as(ba.token)).expect(404);
  });
});
