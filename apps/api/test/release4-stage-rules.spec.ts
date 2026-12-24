/** Release 4, F17.1: approval rules and writers for stages 10 to 12 (US-1701, US-1702). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { decide, type PermissionFacts } from '../src/access/permissions.js';
import { CODE_PREFIX } from '../src/forms/registry.js';
import { LIFECYCLE } from '../src/work/work.service.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const LAST_STAGES = ['implementation', 'qa_validation', 'acceptance_release'] as const;

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let admin: string;
let people: Record<'paula' | 'sam' | 'arnaud' | 'tom' | 'dev' | 'quinn' | 'rita', { userId: string; token: string }>;
let project: string;

const http = () => request(app.getHttpServer());
const as = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': acme.tenantId });
const member = (roles: string[]): PermissionFacts => ({ roles, isProjectMember: true, projectAdmin: false, tenantAdmin: false, supportAccess: false });

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  project = acme.projectIds[0];
  admin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  const person = async (name: string, roles: string[]) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], roles);
    return p;
  };
  people = {
    paula: await person('Paula', ['product_owner']),
    sam: await person('Sam', ['sponsor']),
    arnaud: await person('Arnaud', ['solution_architect']),
    tom: await person('Tom', ['tech_lead']),
    dev: await person('Dev', ['developer']),
    quinn: await person('Quinn', ['qa_engineer']),
    rita: await person('Rita', ['release_owner']),
  };
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('the twelve stages (US-1701)', () => {
  it('the lifecycle is now the stages themselves, with codes IM, QA and RL for the last three', () => {
    expect(LIFECYCLE.slice(-3)).toEqual([...LAST_STAGES]);
    expect(LIFECYCLE).toHaveLength(12);
    expect(LAST_STAGES.map((s) => CODE_PREFIX[s])).toEqual(['IM', 'QA', 'RL']);
  });

  it('Developers write stage 10, QA Engineers stage 11, the Release Owner or Product Owner stage 12', () => {
    const writes = (roles: string[], stage: (typeof LAST_STAGES)[number]) => decide(member(roles), 'create', stage).allowed;
    expect(writes(['developer'], 'implementation')).toBe(true);
    expect(writes(['tech_lead'], 'implementation')).toBe(true);
    expect(writes(['qa_engineer'], 'qa_validation')).toBe(true);
    expect(writes(['release_owner'], 'acceptance_release')).toBe(true);
    expect(writes(['product_owner'], 'acceptance_release')).toBe(true);
    expect(writes(['developer'], 'qa_validation')).toBe(false);
    expect(writes(['qa_engineer'], 'acceptance_release')).toBe(false);
    expect(writes(['release_owner'], 'implementation')).toBe(false);
  });

  it('a Developer or Release Owner comments on their own stage, and still only views the others', () => {
    expect(decide(member(['developer']), 'comment', 'implementation').allowed).toBe(true);
    expect(decide(member(['release_owner']), 'comment', 'acceptance_release').allowed).toBe(true);
    expect(decide(member(['developer']), 'comment', 'feature')).toEqual({ allowed: false, reason: 'ROLE_NOT_ALLOWED' });
  });

  it('nothing can be started in a stage whose form is not built yet, and the project page does not offer it', async () => {
    // Stages 10 and 11 have their forms since F14.1 and F15.1; stage 12 is next.
    const res = await http().post(`/api/v1/projects/${project}/items`).set(as(people.rita.token)).send({ stage: 'acceptance_release', title: 'Release 1' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('FORM_NOT_AVAILABLE');
    const page = await http().get(`/api/v1/projects/${project}`).set(as(people.rita.token)).expect(200);
    expect(page.body.permissions.stages.acceptance_release).toEqual(expect.arrayContaining(['view', 'comment']));
    expect(page.body.permissions.stages.acceptance_release).not.toContain('create');
  });

  it('the dashboard shows the stages whose form is not built yet as coming later', async () => {
    const res = await http().get(`/api/v1/projects/${project}/dashboard`).set(as(people.paula.token)).expect(200);
    expect(res.body.navigator.slice(-1)).toEqual([{ stage: 'acceptance_release', number: 12, later: true }]);
    expect(res.body.navigator[9]).toMatchObject({ stage: 'implementation', number: 10, later: false });
    expect(res.body.navigator[10]).toMatchObject({ stage: 'qa_validation', number: 11, later: false });
  });
});

describe('default approvers of stages 10 to 12 (decision Q5 A)', () => {
  const tryAs = async (authorId: string) => {
    const res = await http().post('/api/v1/approval-rules/try').set(as(admin)).send({ projectId: project, authorId, rules: 'published' }).expect(200);
    return (stage: string) =>
      res.body.stages
        .find((s: { stage: string }) => s.stage === stage)
        .steps.map((st: { approvers: { displayName: string }[] }) => st.approvers.map((a) => a.displayName).sort());
  };

  it('implementation: the Tech Lead, or the architect when the Tech Lead wrote it', async () => {
    expect((await tryAs(people.dev.userId))('implementation')).toEqual([['Tom']]);
    expect((await tryAs(people.tom.userId))('implementation')).toEqual([['Arnaud']]);
  });

  it('QA validation: the Product Owner', async () => {
    expect((await tryAs(people.quinn.userId))('qa_validation')).toEqual([['Acme', 'Paula']]);
  });

  it('acceptance and release: the Product Owner and the Sponsor, both', async () => {
    expect((await tryAs(people.rita.userId))('acceptance_release')).toEqual([['Acme', 'Paula'], ['Sam']]);
  });

  it('the project page does not flag the stages people can not create items in yet', async () => {
    const res = await http().get(`/api/v1/projects/${project}/approval-check`).set(as(admin)).expect(200);
    expect(res.body.missingStages).toEqual([]);
    expect(res.body.stages.map((s: { stage: string }) => s.stage)).not.toEqual(expect.arrayContaining(['implementation']));
  });
});
