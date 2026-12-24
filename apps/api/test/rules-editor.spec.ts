/** Epic 3, F3.2: the approval-rules editor (US-306 to US-310). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { STAGES } from '../src/access/permissions.js';
import { DEFAULT_STEPS } from '../src/approvals/default-template.js';
import { addToProjects, auditEvents, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let globex: Company;
let admin: string;
let globexAdmin: string;
let ba: { userId: string; token: string };
let po: { userId: string; token: string };
let project: string;

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const rules = '/api/v1/approval-rules';

const SETTINGS = { reasonToReject: true, reasonForChanges: true, reasonToApprove: false, reviewDays: 5 };
const roleStep = (role: string, extra: Record<string, unknown> = {}) => ({ role, minCount: 1, ...extra });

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

async function submittedItem(token: string, ownerId: string) {
  const item = await http().post(`/api/v1/projects/${project}/items`).set(as(token)).send({ stage: 'business_request', title: 'Mobile account opening' }).expect(201);
  const id = item.body.id as string;
  await http()
    .put(`/api/v1/projects/${project}/items/${id}/draft`)
    .set(as(token))
    .send({ revision: 1, title: 'Mobile account opening', ownerId, contentLanguage: 'en', data: COMPLETE(ownerId) })
    .expect(200);
  return id;
}

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['CLM']);
  project = acme.projectIds[0];
  admin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  ba = await createPerson(owner, issuer, acme.tenantId, 'Bea');
  po = await createPerson(owner, issuer, acme.tenantId, 'Paula');
  await addToProjects(owner, acme.tenantId, ba.userId, [project], ['business_analyst']);
  await addToProjects(owner, acme.tenantId, po.userId, [project], ['product_owner']);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('overview (US-306)', () => {
  it('a new company sees every stage as Default, and the template matches the database', async () => {
    const res = await http().get(rules).set(as(admin)).expect(200);
    expect(res.body.stages.map((s: { isDefault: boolean }) => s.isDefault)).toEqual(STAGES.map(() => true));
    expect(res.body.missingStages).toEqual([]);
    for (const stage of STAGES) {
      const steps = res.body.stages.find((s: { stage: string }) => s.stage === stage).steps;
      expect(steps.map(({ stage: _s, ...rest }: Record<string, unknown>) => rest)).toEqual(DEFAULT_STEPS[stage]);
    }
  });

  it('there is no draft until an admin starts editing', async () => {
    const res = await http().get(`${rules}/draft`).set(as(admin)).expect(200);
    expect(res.body).toEqual({});
  });

  it('people who are not tenant admins can not edit', async () => {
    await http().post(`${rules}/draft`).set(as(ba.token)).expect(403);
    await http().put(`${rules}/draft/stages/epic`).set(as(po.token)).send({ ...SETTINGS, steps: [roleStep('sponsor')] }).expect(403);
    await http().post(`${rules}/draft/publish`).set(as(ba.token)).send({ note: 'x' }).expect(403);
  });
});

describe('editing a stage (US-307)', () => {
  it('saving a stage starts a draft copied from the rules in force; the rules in force stay the same', async () => {
    const res = await http()
      .put(`${rules}/draft/stages/feature`)
      .set(as(admin))
      .send({ ...SETTINGS, reasonToApprove: true, steps: [roleStep('product_owner', { standInRole: 'sponsor' }), roleStep('tech_lead', { afterPrevious: true })] })
      .expect(200);
    expect(res.body).toMatchObject({ version: 2, status: 'draft' });
    const feature = res.body.stages.find((s: { stage: string }) => s.stage === 'feature');
    expect(feature).toMatchObject({ isDefault: false, reasonToApprove: true });
    expect(feature.steps.map((s: { position: number; role: string; afterPrevious: boolean }) => [s.position, s.role, s.afterPrevious])).toEqual([
      [1, 'product_owner', false],
      [2, 'tech_lead', true],
    ]);
    expect(res.body.stages.filter((s: { isDefault: boolean }) => s.isDefault)).toHaveLength(STAGES.length - 1);

    const inForce = await http().get(rules).set(as(admin)).expect(200);
    expect(inForce.body.version).toBe(1);
    expect(inForce.body.stages.every((s: { isDefault: boolean }) => s.isDefault)).toBe(true);
  });

  it('the first step never waits for a previous one, and steps can be reordered', async () => {
    const res = await http()
      .put(`${rules}/draft/stages/feature`)
      .set(as(admin))
      .send({ ...SETTINGS, steps: [roleStep('tech_lead', { afterPrevious: true }), roleStep('product_owner')] })
      .expect(200);
    const steps = res.body.stages.find((s: { stage: string }) => s.stage === 'feature').steps;
    expect(steps.map((s: { role: string; afterPrevious: boolean }) => [s.role, s.afterPrevious])).toEqual([
      ['tech_lead', false],
      ['product_owner', false],
    ]);
  });

  it('a stage with no step is refused: every stage needs an approver (locked rule)', async () => {
    const res = await http().put(`${rules}/draft/stages/epic`).set(as(admin)).send({ ...SETTINGS, steps: [] }).expect(422);
    expect(res.body).toMatchObject({ code: 'STAGE_NEEDS_APPROVER', stages: ['epic'] });
    await http().put(`${rules}/draft/stages/epic`).set(as(admin)).send({ ...SETTINGS, steps: [roleStep('sponsor', { minCount: 0 })] }).expect(400);
  });

  it('a step names a role or one person, never both, and unknown stages or roles are refused', async () => {
    await http().put(`${rules}/draft/stages/epic`).set(as(admin)).send({ ...SETTINGS, steps: [{ role: 'sponsor', userId: po.userId }] }).expect(400);
    await http().put(`${rules}/draft/stages/epic`).set(as(admin)).send({ ...SETTINGS, steps: [{ role: 'chief' }] }).expect(400);
    await http().put(`${rules}/draft/stages/deployment`).set(as(admin)).send({ ...SETTINGS, steps: [roleStep('sponsor')] }).expect(400);
  });

  it('a named person must belong to the company', async () => {
    const stranger = await createPerson(owner, await createIssuer(), globex.tenantId, 'Gus');
    const res = await http().put(`${rules}/draft/stages/epic`).set(as(admin)).send({ ...SETTINGS, steps: [{ userId: stranger.userId }] }).expect(422);
    expect(res.body.code).toBe('NOT_A_MEMBER');
    const ok = await http().put(`${rules}/draft/stages/epic`).set(as(admin)).send({ ...SETTINGS, steps: [{ userId: po.userId }] }).expect(200);
    expect(ok.body.people[po.userId]).toBe('Paula');
  });
});

describe('Try it (US-308)', () => {
  it('shows who would be asked with the draft, and warns about stages the project can not meet', async () => {
    const res = await http().post(`${rules}/try`).set(as(admin)).send({ projectId: project, authorId: ba.userId }).expect(200);
    expect(res.body).toMatchObject({ ruleSetVersion: 2, status: 'draft', author: 'Bea' });
    const feature = res.body.stages.find((s: { stage: string }) => s.stage === 'feature');
    expect(feature.problems).toEqual([{ position: 1, role: 'tech_lead', userId: null, reason: 'NOBODY' }]);
    const epic = res.body.stages.find((s: { stage: string }) => s.stage === 'epic');
    expect(epic.steps[0].approvers.map((a: { displayName: string }) => a.displayName)).toEqual(['Paula']);

    const published = await http().post(`${rules}/try`).set(as(admin)).send({ projectId: project, authorId: po.userId, rules: 'published' }).expect(200);
    expect(published.body.ruleSetVersion).toBe(1);
    // Paula wrote it, so the company admin (also a Product Owner) approves.
    const br = published.body.stages.find((s: { stage: string }) => s.stage === 'business_request');
    expect(br.steps[0].approvers.map((a: { displayName: string }) => a.displayName)).toEqual(['Acme']);
  });

  it('another company’s project is not found', async () => {
    await http().post(`${rules}/try`).set(as(admin)).send({ projectId: globex.projectIds[0], authorId: ba.userId }).expect(404);
  });
});

describe('publish and history (US-309)', () => {
  it('a note is required', async () => {
    await http().post(`${rules}/draft/publish`).set(as(admin)).send({ note: '  ' }).expect(400);
  });

  it('items in review keep the rules they were submitted under', async () => {
    // Back to a stage the project can meet before publishing.
    await http().put(`${rules}/draft/stages/feature`).set(as(admin)).send({ ...SETTINGS, steps: [roleStep('product_owner'), roleStep('sponsor', { afterPrevious: true })] }).expect(200);
    await http().put(`${rules}/draft/stages/business_request`).set(as(admin)).send({ ...SETTINGS, steps: [roleStep('solution_architect')] }).expect(200);

    const itemId = await submittedItem(po.token, po.userId);
    await http().post(`/api/v1/projects/${project}/items/${itemId}/submit`).set(as(po.token)).send({ revision: 2, acceptWarnings: true }).expect(201);

    const res = await http().post(`${rules}/draft/publish`).set(as(admin)).send({ note: 'Architects approve requests; Sponsors sign off Features' }).expect(201);
    expect(res.body).toMatchObject({ version: 2, status: 'published', note: 'Architects approve requests; Sponsors sign off Features' });

    const inReview = await http().get(`/api/v1/projects/${project}/items/${itemId}/approvers`).set(as(po.token)).expect(200);
    expect(inReview.body.ruleSetVersion).toBe(1);
    expect(inReview.body.problems).toEqual([]);

    // A new submission uses version 2, and nobody on the project is an architect.
    const next = await submittedItem(po.token, po.userId);
    const refused = await http().post(`/api/v1/projects/${project}/items/${next}/submit`).set(as(po.token)).send({ revision: 2, acceptWarnings: true }).expect(409);
    expect(refused.body).toMatchObject({ code: 'NO_ELIGIBLE_APPROVER', stage: 'business_request' });
  });

  it('the history lists every version with who published it and what changed', async () => {
    const res = await http().get(`${rules}/history`).set(as(admin)).expect(200);
    expect(res.body).toEqual([
      expect.objectContaining({ version: 2, publishedBy: 'Acme', changedStages: ['business_request', 'epic', 'feature'] }),
      expect.objectContaining({ version: 1, note: 'Default template', changedStages: [] }),
    ]);
    const v1 = await http().get(`${rules}/versions/1`).set(as(admin)).expect(200);
    expect(v1.body.stages.every((s: { isDefault: boolean }) => s.isDefault)).toBe(true);
    const audit = (await auditEvents(owner, acme.tenantId)).filter((e) => e.action.startsWith('approval_rules.'));
    expect(new Set(audit.map((a) => a.action))).toEqual(new Set(['approval_rules.draft_started', 'approval_rules.stage_saved', 'approval_rules.published']));
  });

  it('publishing a draft with no change is refused', async () => {
    await http().post(`${rules}/draft`).set(as(admin)).expect(201);
    const res = await http().post(`${rules}/draft/publish`).set(as(admin)).send({ note: 'Nothing' }).expect(409);
    expect(res.body.code).toBe('NOTHING_TO_PUBLISH');
    await http().delete(`${rules}/draft`).set(as(admin)).expect(204);
    await http().delete(`${rules}/draft`).set(as(admin)).expect(404);
  });
});

describe('reset to default (US-310)', () => {
  it('reset creates a new draft with that stage back to the template', async () => {
    const res = await http().post(`${rules}/draft/stages/business_request/reset`).set(as(admin)).expect(201);
    expect(res.body).toMatchObject({ version: 3, status: 'draft' });
    const isDefault = Object.fromEntries(res.body.stages.map((s: { stage: string; isDefault: boolean }) => [s.stage, s.isDefault]));
    expect(isDefault).toEqual({
      business_request: true,
      epic: false,
      feature: false,
      functional_spec: true,
      user_story: true,
      ux_ui_design: true,
      technical_spec: true,
      development_preparation: true,
      test_strategy: true,
      implementation: true,
      qa_validation: true,
      acceptance_release: true,
    });
    await http().post(`${rules}/draft/publish`).set(as(admin)).send({ note: 'Back to the Product Owner' }).expect(201);
    const history = await http().get(`${rules}/history`).set(as(admin)).expect(200);
    expect(history.body[0]).toMatchObject({ version: 3, changedStages: ['business_request'] });
  });
});

describe('companies stay apart', () => {
  it('another company’s rules, drafts and history are untouched', async () => {
    const res = await http().get(`${rules}/history`).set(as(globexAdmin, globex.tenantId)).expect(200);
    expect(res.body.map((v: { version: number }) => v.version)).toEqual([1]);
    await http().get(`${rules}/draft`).set(as(admin, globex.tenantId)).expect(403);
  });
});
