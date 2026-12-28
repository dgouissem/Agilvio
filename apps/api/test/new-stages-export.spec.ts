/**
 * Release 3, F13.3: stages 6 to 9 export as Markdown in the project language,
 * with the release 1 header (US-1305). Template 6 prints the company lists
 * of the development and test stages by name.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LATEST_TEMPLATE, templateVersion } from '../src/exports/templates/index.js';
import { addToProjects, createCompany, createIssuer, createPerson, createTestApp, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let app: INestApplication;
let acme: Company;
let project: string;
type Person = { userId: string; token: string };
let tom: Person;
let quinn: Person;
let una: Person;

const http = () => request(app.getHttpServer());
const as = (p: Person) => ({ Authorization: `Bearer ${p.token}`, 'X-Tenant-Id': acme.tenantId });
const url = (path = '') => `/api/v1/projects/${project}/items${path}`;
const exportsUrl = `/api/v1/projects/${'{p}'}/exports`;
const create = async (who: Person, stage: string, title: string) => {
  const res = await http().post(url()).set(as(who)).send({ stage, title });
  expect(res.status).toBe(201);
  return { id: res.body.id as string, code: res.body.code as string };
};
const fill = (id: string, data: Record<string, unknown>) =>
  owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
    const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
    await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
  });
const exportItem = async (who: Person, itemId: string, language: 'en' | 'fr') =>
  (await http().post(exportsUrl.replace('{p}', project)).set(as(who)).send({ itemId, language }).expect(201)).body;

let design: { id: string; code: string };
let techSpec: { id: string; code: string };
let plan: { id: string; code: string };
let strategy: { id: string; code: string };

beforeAll(async () => {
  const issuer = await createIssuer();
  app = await createTestApp(issuer.keys);
  acme = await createCompany(owner, 'Acme', ['MOB']);
  [project] = acme.projectIds;
  const person = async (name: string, role: string) => {
    const p = await createPerson(owner, issuer, acme.tenantId, name);
    await addToProjects(owner, acme.tenantId, p.userId, [project], [role]);
    return p;
  };
  tom = await person('Tom Lead', 'tech_lead');
  quinn = await person('Quinn Tester', 'qa_engineer');
  una = await person('Una Designer', 'ux_designer');
  design = await create(una, 'ux_ui_design', 'Identity check screens');
  await fill(design.id, { responsive: ['phone', 'desktop'], screens: [{ id: 'SCR-01', screen: 'Scan', purpose: 'Scan the card', stories: ['US-0001'] }] });
  techSpec = await create(tom, 'technical_spec', 'ID check service');
  await fill(techSpec.id, { security: 'Cards are encrypted at rest.', risks: [{ risk: 'Provider down', impact: 'high', mitigation: 'Retry later' }] });
  plan = await create(tom, 'development_preparation', 'Plan for the ID upload');
  await fill(plan.id, {
    tasks: [{ id: 'TSK-01', task: 'Upload screen', kind: 'development', component: 'TS-0001/CMP-01', estimate: 12 }],
    environments: ['dev', 'staging'],
    definition_of_done: ['code_reviewed'],
  });
  strategy = await create(quinn, 'test_strategy', 'Identity check tests');
  await fill(strategy.id, {
    levels: ['unit', 'end_to_end'],
    test_cases: [{ id: 'TC-01', title: 'Expired card', criterion: 'US-0001/AC-2', kind: 'negative', priority: '2', automate: true, steps: 'Upload it', expected: 'Refused' }],
  });
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('exporting stages 6 to 9 (US-1305)', () => {
  it('uses a template from version 6 on, which knows the Definition of Done and environment names', () => {
    expect(LATEST_TEMPLATE.version).toBeGreaterThanOrEqual(6);
    expect(templateVersion(6)!.labels.en.lists.definition_of_done.code_reviewed).toBe('Code reviewed by another developer');
    // Template 5 never printed them, and still doesn't.
    expect(templateVersion(5)!.labels.en.lists.definition_of_done).toBeUndefined();
  });

  it('writes each new stage with the release 1 header and its own form words', async () => {
    for (const [item, who, title, heading] of [
      [design, una, 'Identity check screens', '## Screens'],
      [techSpec, tom, 'ID check service', '## Technical risks'],
      [plan, tom, 'Plan for the ID upload', '## Technical tasks'],
      [strategy, quinn, 'Identity check tests', '## Test cases'],
    ] as const) {
      const body = await exportItem(who, item.id, 'en');
      expect(body).toMatchObject({ scope: 'item', templateVersion: LATEST_TEMPLATE.version });
      expect(body.content).toContain(`# ${item.code} ${title}`);
      expect(body.content).toContain('| Version | 1 |');
      expect(body.content).toContain('| Document language | English (UK) |');
      expect(body.content).toContain(heading);
    }
  });

  it('prints choices and company lists by name, in the project language', async () => {
    const en = (await exportItem(tom, plan.id, 'en')).content;
    expect(en).toContain('- [x] Code reviewed by another developer');
    expect(en).toContain('- [ ] Unit tests written and passing');
    expect(en).toContain('- Development\n- Staging');
    expect(en).toContain('| TSK-01 | Upload screen | Development | TS-0001/CMP-01 | 12 |');
    const fr = (await exportItem(quinn, strategy.id, 'fr')).content;
    expect(fr).toContain('## Cas de test');
    expect(fr).toContain('- Unitaire\n- De bout en bout');
    expect(fr).toContain('| TC-01 | Expired card |  | US-0001/AC-2 | Négatif | Upload it | Refused | 2 Élevée | Oui |');
  });

  it('exports a whole new stage', async () => {
    const res = await http().post(exportsUrl.replace('{p}', project)).set(as(quinn)).send({ stage: 'test_strategy', language: 'en' }).expect(201);
    expect(res.body).toMatchObject({ scope: 'stage', stage: 'test_strategy' });
    expect(res.body.fileName).toMatch(/^MOB-TP-all-en-/);
    expect(res.body.content).toContain(strategy.code);
  });
});
