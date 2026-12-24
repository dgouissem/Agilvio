/** Release 3, F13.1: approval rules and writers for stages 6 to 9 (US-1301, US-1302). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { decide, type PermissionFacts } from '../src/access/permissions.js';
import { ApprovalsService } from '../src/approvals/approvals.service.js';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { latestForm } from '../src/forms/registry.js';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const NEW_STAGES = ['ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy'] as const;
/** Stages a company whose rules predate release 3 lacks: 6 to 9, and release 4's 10 to 12. */
const LATER = [...NEW_STAGES, 'implementation', 'qa_validation', 'acceptance_release'] as const;

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let older: Company;
let admin: string;
let olderAdmin: string;
let people: Record<'paula' | 'arnaud' | 'tom' | 'theo' | 'una' | 'quinn', { userId: string; token: string }>;
let project: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const rules = '/api/v1/approval-rules';

const member = (roles: string[]): PermissionFacts => ({ roles, isProjectMember: true, projectAdmin: false, tenantAdmin: false, supportAccess: false });

/**
 * A company whose rules in force were published before release 3: only the
 * first five stages. Built as the owner, with the publish check paused in
 * the same short transaction, since the database now asks for all nine.
 */
async function publishWithoutNewStages(company: Company) {
  await http().post(`${rules}/draft`).set(as(olderAdmin, company.tenantId)).expect(201);
  await owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${company.tenantId}, true)`;
    const draft = await tx.approvalRuleSet.findFirstOrThrow({ where: { status: 'draft' }, select: { id: true } });
    await tx.approvalStep.deleteMany({ where: { ruleSetId: draft.id, stage: { in: [...LATER] } } });
    await tx.approvalStageRule.deleteMany({ where: { ruleSetId: draft.id, stage: { in: [...LATER] } } });
    await tx.$executeRawUnsafe('ALTER TABLE approval_rule_sets DISABLE TRIGGER approval_rule_sets_publish');
    await tx.$executeRaw`UPDATE approval_rule_sets SET status = 'published', published_at = now(), note = 'Before release 3' WHERE id = ${draft.id}::uuid`;
    await tx.$executeRawUnsafe('ALTER TABLE approval_rule_sets ENABLE TRIGGER approval_rule_sets_publish');
  });
}

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  older = await createCompany(owner, 'Older', ['OLD']);
  project = acme.projectIds[0];
  admin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  olderAdmin = await issuer.token({ sub: randomUUID(), email: older.adminEmail });
  const person = async (name: string, roles: string[]) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], roles);
    return p;
  };
  people = {
    paula: await person('Paula', ['product_owner']),
    arnaud: await person('Arnaud', ['solution_architect']),
    tom: await person('Tom', ['tech_lead']),
    theo: await person('Theo', ['tech_lead']),
    una: await person('Una', ['ux_designer']),
    quinn: await person('Quinn', ['qa_engineer']),
  };
  await publishWithoutNewStages(older);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('who writes stages 6 to 9 (US-1301)', () => {
  it('each new stage has its usual owner as writer (spec v0.8 table 4.1)', () => {
    const writes = (roles: string[], stage: (typeof NEW_STAGES)[number]) => decide(member(roles), 'create', stage).allowed;
    expect(writes(['ux_designer'], 'ux_ui_design')).toBe(true);
    expect(writes(['solution_architect'], 'technical_spec')).toBe(true);
    expect(writes(['tech_lead'], 'technical_spec')).toBe(true);
    expect(writes(['tech_lead'], 'development_preparation')).toBe(true);
    expect(writes(['qa_engineer'], 'test_strategy')).toBe(true);
    // Not the writer of another stage.
    expect(writes(['qa_engineer'], 'ux_ui_design')).toBe(false);
    expect(writes(['product_owner'], 'development_preparation')).toBe(false);
    expect(writes(['developer'], 'test_strategy')).toBe(false);
    // A role never approves by itself: the approval rules decide.
    expect(decide(member(['solution_architect']), 'approve', 'technical_spec')).toEqual({ allowed: false, reason: 'APPROVAL_RULES_DECIDE' });
  });

  it('every new stage has its form now, the last being the test strategy (US-1201)', async () => {
    const res = await http().post(`/api/v1/projects/${project}/items`).set(as(people.quinn.token)).send({ stage: 'test_strategy', title: 'ID check tests' }).expect(201);
    expect(res.body.code).toMatch(/^TP-\d{4}$/);
    for (const stage of NEW_STAGES) expect(latestForm(stage), stage).toBeDefined();
  });
});

describe('default approvers of stages 6 to 9 (decision Q5 A)', () => {
  const tryAs = async (authorId: string) => {
    const res = await http().post(`${rules}/try`).set(as(admin)).send({ projectId: project, authorId, rules: 'published' }).expect(200);
    const names = (stage: string) =>
      res.body.stages
        .find((s: { stage: string }) => s.stage === stage)
        .steps.map((st: { approvers: { displayName: string }[] }) => st.approvers.map((a) => a.displayName).sort());
    return names;
  };

  it('design: the Product Owner', async () => {
    expect((await tryAs(people.una.userId))('ux_ui_design')).toEqual([['Acme', 'Paula']]);
  });

  it('technical specification: the architect, or the Tech Leads when the architect wrote it', async () => {
    expect((await tryAs(people.tom.userId))('technical_spec')).toEqual([['Arnaud']]);
    expect((await tryAs(people.arnaud.userId))('technical_spec')).toEqual([['Theo', 'Tom']]);
  });

  it('development preparation: the architect, or another Tech Lead', async () => {
    expect((await tryAs(people.tom.userId))('development_preparation')).toEqual([['Arnaud']]);
  });

  it('test strategy: the Product Owner and a Tech Lead, both', async () => {
    expect((await tryAs(people.quinn.userId))('test_strategy')).toEqual([['Acme', 'Paula'], ['Theo', 'Tom']]);
  });

  it('the project page only flags stages people can create items in', async () => {
    const res = await http().get(`/api/v1/projects/${project}/approval-check`).set(as(admin)).expect(200);
    expect(res.body.missingStages).toEqual([]);
    // Nobody is Sponsor here, so stage 2 and stage 12 (Product Owner and Sponsor, release 4) are flagged.
    expect(res.body.stages.map((s: { stage: string }) => s.stage)).toEqual(['epic', 'acceptance_release']);
  });
});

describe('a company whose rules predate release 3 (US-1302)', () => {
  const ctxOf = (company: Company): TenantContext => ({
    tenantId: company.tenantId,
    tenantAdmin: true,
    userId: company.adminUserId,
    email: '',
    platformOperator: false,
    correlationId: randomUUID(),
  });

  it('its rules in force show the new stages as missing, and nothing else changes', async () => {
    const res = await http().get(rules).set(as(olderAdmin, older.tenantId)).expect(200);
    expect(res.body).toMatchObject({ version: 2, note: 'Before release 3', missingStages: [...LATER] });
    const missing = res.body.stages.filter((s: { missing: boolean }) => s.missing).map((s: { stage: string }) => s.stage);
    expect(missing).toEqual([...LATER]);
    expect(res.body.stages.find((s: { stage: string }) => s.stage === 'ux_ui_design')).toMatchObject({ steps: [], isDefault: false });
    const check = await http().get(`/api/v1/projects/${older.projectIds[0]}/approval-check`).set(as(olderAdmin, older.tenantId)).expect(200);
    expect(check.body.missingStages).toEqual([...LATER]);
  });

  it('Submit in a missing stage is refused with a plain reason and who to ask', async () => {
    const approvals = app.get(ApprovalsService);
    const attempt = app
      .get(TenantDb)
      .withTenant(ctxOf(older), (tx) => approvals.assertSatisfiable(tx, older.projectIds[0], 'technical_spec', [older.adminUserId]));
    await expect(attempt).rejects.toMatchObject({ response: { code: 'APPROVAL_RULES_MISSING_STAGE', stage: 'technical_spec', askNames: ['Older'] } });
  });

  it('its next draft gets the default rules for the new stages; publishing applies them', async () => {
    const draft = await http().post(`${rules}/draft`).set(as(olderAdmin, older.tenantId)).expect(201);
    expect(draft.body).toMatchObject({ version: 3, status: 'draft', missingStages: [] });
    for (const stage of NEW_STAGES) {
      expect(draft.body.stages.find((s: { stage: string }) => s.stage === stage)).toMatchObject({ isDefault: true, missing: false });
    }
    const added = (await auditEvents(owner, older.tenantId)).find((e) => e.action === 'approval_rules.stages_added');
    expect(added?.details).toEqual({ stages: [...LATER] });

    // The rules in force don't change until a tenant admin publishes.
    const inForce = await http().get(rules).set(as(olderAdmin, older.tenantId)).expect(200);
    expect(inForce.body).toMatchObject({ version: 2, missingStages: [...LATER] });

    await http().post(`${rules}/draft/publish`).set(as(olderAdmin, older.tenantId)).send({ note: 'Stages 6 to 9' }).expect(201);
    const after = await http().get(rules).set(as(olderAdmin, older.tenantId)).expect(200);
    expect(after.body).toMatchObject({ version: 3, missingStages: [] });
    const history = await http().get(`${rules}/history`).set(as(olderAdmin, older.tenantId)).expect(200);
    expect(history.body[0].changedStages).toEqual([...LATER]);
  });

  it('a new stage with no approver can not be published (locked rule)', async () => {
    await http().post(`${rules}/draft`).set(as(admin)).expect(201);
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      const draft = await tx.approvalRuleSet.findFirstOrThrow({ where: { status: 'draft' }, select: { id: true } });
      await tx.approvalStep.deleteMany({ where: { ruleSetId: draft.id, stage: 'test_strategy' } });
    });
    const res = await http().post(`${rules}/draft/publish`).set(as(admin)).send({ note: 'No test approver' }).expect(422);
    expect(res.body).toMatchObject({ code: 'STAGE_NEEDS_APPROVER', stages: ['test_strategy'] });
    await http().delete(`${rules}/draft`).set(as(admin)).expect(204);
  });
});
