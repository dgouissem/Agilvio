/**
 * Epic 6, F6.1 Azure DevOps connection and mapping: the company's
 * organisation with its secret kept out of the database (US-601), where a
 * project's items land for Agile, Scrum and customised processes (US-602),
 * and the field-ownership table (US-603). Also one company never reaches
 * another's connection (US-613).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
import { defaultTypes } from '../src/integrations/azure-devops/model.js';
import {
  addToProjects,
  auditEvents,
  createCompany,
  createIssuer,
  createPerson,
  createTestApp,
  FakeFileStore,
  FakeMailer,
  FakeProvisioner,
  FakeSecretStore,
  ownerPrisma,
  type Company,
} from './helpers.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';

const owner = ownerPrisma();
const ado = new FakeAdoClient();
const secrets = new FakeSecretStore();
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createIssuer>>;
let acme: Company;
let globex: Company;
let acmeAdmin: string;
let globexAdmin: string;
let pam: { userId: string; token: string }; // project admin of MOB
let bea: { userId: string; token: string }; // member of MOB, not an admin
let mob: string;

const AGILE_ID = '11111111-1111-4111-8111-111111111111';
const SCRUM_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOM_ID = '33333333-3333-4333-8333-333333333333';
const SP = { organizationUrl: 'https://dev.azure.com/acme-bank', authMethod: 'service_principal', entraTenantId: randomUUID(), clientId: randomUUID(), secret: 'client-secret-value' };

const http = () => request(app.getHttpServer());
const as = (token: string, tenantId = acme.tenantId) => ({ Authorization: `Bearer ${token}`, 'X-Tenant-Id': tenantId });
const mappingUrl = () => `/api/v1/projects/${mob}/project-tool/mapping`;
const toolUrl = (id = mob) => `/api/v1/projects/${id}/project-tool`;

beforeAll(async () => {
  issuer = await createIssuer();
  app = await createTestApp(issuer.keys, new FakeProvisioner(), new FakeFileStore(), new FakeMailer(), new FakeAiProvider(), { secrets, ado });
  acme = await createCompany(owner, 'Acme', ['MOB']);
  globex = await createCompany(owner, 'Globex', ['GLX']);
  [mob] = acme.projectIds;
  acmeAdmin = await issuer.token({ sub: randomUUID(), email: acme.adminEmail });
  globexAdmin = await issuer.token({ sub: randomUUID(), email: globex.adminEmail });
  pam = await createPerson(owner, issuer, acme.tenantId, 'Pam Admin');
  await addToProjects(owner, acme.tenantId, pam.userId, [mob], ['scrum_master'], true);
  bea = await createPerson(owner, issuer, acme.tenantId, 'Bea Analyst');
  await addToProjects(owner, acme.tenantId, bea.userId, [mob], ['business_analyst']);
});

afterAll(async () => {
  await app.close();
  await owner.$disconnect();
});

describe('US-601 connecting the organisation', () => {
  it('needs a tenant admin and an Azure DevOps Services address', async () => {
    expect((await http().put('/api/v1/tenant/azure-devops').set(as(pam.token)).send(SP)).status).toBe(403);
    for (const organizationUrl of ['https://evil.example.com/acme', 'http://dev.azure.com/acme', 'https://dev.azure.com/acme/project', 'https://dev.azure.com.evil.com/x']) {
      const res = await http().put('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).send({ ...SP, organizationUrl });
      expect(res.status, organizationUrl).toBe(400);
    }
    expect((await http().put('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).send({ ...SP, secret: undefined })).body.fields).toEqual([{ field: 'secret', code: 'REQUIRED' }]);
    expect((await http().get('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).expect(200)).body).toEqual({ connection: null });
  });

  it('keeps the secret in the secret store, never in the database, the answer or the audit log', async () => {
    const res = await http().put('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).send({ ...SP, organizationUrl: 'https://acme-bank.visualstudio.com/' }).expect(200);
    expect(res.body).toMatchObject({ status: 'active', organizationUrl: 'https://dev.azure.com/acme-bank', authMethod: 'service_principal', clientId: SP.clientId, hasSecret: true, lastTestOk: null });
    expect(JSON.stringify(res.body)).not.toContain(SP.secret);
    expect(secrets.values.get(`t-${acme.tenantId}-azure-devops`)).toBe(SP.secret);
    const row = await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${acme.tenantId}, true)`;
      return tx.integrationConnection.findFirstOrThrow();
    });
    expect(JSON.stringify(row)).not.toContain(SP.secret);
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'integration.connected', recordType: 'IntegrationConnection', details: { secretChanged: true, authMethod: 'service_principal' } });
    expect(JSON.stringify(event)).not.toContain(SP.secret);
  });

  it('tests the connection and records the result', async () => {
    const ok = await http().post('/api/v1/tenant/azure-devops/test').set(as(acmeAdmin)).expect(200);
    expect(ok.body).toMatchObject({ ok: true, projects: 3 });
    expect(ado.calls.at(-1)).toEqual({ method: 'listProjects', organizationUrl: 'https://dev.azure.com/acme-bank', auth: 'service_principal' });
    // Changing the secret clears the last test; a refused one shows in plain words.
    await http().put('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).send({ ...SP, secret: 'bad-secret-value' }).expect(200);
    const bad = await http().post('/api/v1/tenant/azure-devops/test').set(as(acmeAdmin)).expect(200);
    expect(bad.body).toMatchObject({ ok: false, code: 'ADO_SIGN_IN_FAILED' });
    expect((await http().get('/api/v1/tenant/azure-devops').set(as(acmeAdmin))).body.connection).toMatchObject({ lastTestOk: false });
    // Same target without a secret keeps the stored one.
    await http().put('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).send({ ...SP, secret: 'good-secret-value' }).expect(200);
    await http().put('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).send({ ...SP, secret: undefined }).expect(200);
    expect(secrets.values.get(`t-${acme.tenantId}-azure-devops`)).toBe('good-secret-value');
    // A new sign-in method needs its own secret.
    const pat = await http().put('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).send({ organizationUrl: SP.organizationUrl, authMethod: 'pat' });
    expect(pat.status).toBe(400);
  });

  it('another company sees nothing and cannot use it', async () => {
    expect((await http().get('/api/v1/tenant/azure-devops').set(as(globexAdmin, globex.tenantId)).expect(200)).body).toEqual({ connection: null });
    const res = await http().post('/api/v1/tenant/azure-devops/test').set(as(globexAdmin, globex.tenantId));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_CONNECTED');
    expect((await http().get(mappingUrl()).set(as(globexAdmin, globex.tenantId))).status).toBe(404);
  });
});

describe('US-602 and US-603 project mapping', () => {
  it('is for project admins', async () => {
    expect((await http().get(mappingUrl()).set(as(bea.token))).status).toBe(403);
    expect((await http().put(mappingUrl()).set(as(bea.token)).send({ externalProjectId: AGILE_ID, area: 'Mobile Banking' })).status).toBe(403);
  });

  it('shows the field-ownership table and the organisation projects', async () => {
    const res = await http().get(mappingUrl()).set(as(pam.token)).expect(200);
    expect(res.body).toMatchObject({ connected: true, tool: 'azure_devops', site: 'https://dev.azure.com/acme-bank', mapping: null });
    expect(res.body.ownership.filter((f: { owner: string }) => f.owner === 'platform').map((f: { key: string }) => f.key)).toEqual(['title', 'description', 'acceptance_criteria', 'priority', 'business_value']);
    expect(res.body.ownership.filter((f: { owner: string }) => f.owner === 'tool').map((f: { key: string }) => f.key)).toEqual(['state', 'sprint', 'assignee', 'effort', 'remaining_work']);
    const projects = await http().get(`${toolUrl()}/projects`).set(as(pam.token)).expect(200);
    expect(projects.body.map((p: { name: string }) => p.name)).toEqual(['Mobile Banking', 'Core Platform', 'Bank Process']);
  });

  it('maps an Agile project with its ready-made mapping', async () => {
    const details = await http().get(`${toolUrl()}/projects/${AGILE_ID}`).set(as(pam.token)).expect(200);
    expect(details.body).toMatchObject({ process: 'agile', processName: 'Agile', check: { errors: [] } });
    expect(details.body.suggested.user_story.type).toBe('User Story');
    expect((await http().put(mappingUrl()).set(as(pam.token)).send({ externalProjectId: AGILE_ID, area: 'Mobile Banking\\Nowhere' })).body.errors).toEqual([{ stage: 'area', field: null, code: 'AREA_NOT_FOUND' }]);
    const saved = await http().put(mappingUrl()).set(as(pam.token)).send({ externalProjectId: AGILE_ID, area: 'mobile banking\\onboarding' }).expect(200);
    expect(saved.body.mapping).toMatchObject({ externalProjectName: 'Mobile Banking', area: 'Mobile Banking\\Onboarding', process: 'agile' });
    expect(saved.body.mapping.types.user_story.fields.effort).toBe('Microsoft.VSTS.Scheduling.StoryPoints');
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'project.tool_mapped', recordId: mob, details: { process: 'agile', types: { user_story: 'User Story' } } });
  });

  it('maps a Scrum project to Product Backlog Items', async () => {
    const saved = await http().put(mappingUrl()).set(as(pam.token)).send({ externalProjectId: SCRUM_ID, area: 'Core Platform' }).expect(200);
    expect(saved.body.mapping.types.user_story).toEqual(defaultTypes('scrum').user_story);
    expect(saved.body.mapping.process).toBe('scrum');
  });

  it('a customised process needs a mapping, checked against its work item types', async () => {
    const details = await http().get(`${toolUrl()}/projects/${CUSTOM_ID}`).set(as(pam.token)).expect(200);
    expect(details.body.process).toBe('custom');
    expect(details.body.check.errors).toContainEqual({ stage: 'user_story', field: null, code: 'TYPE_NOT_FOUND' });
    expect((await http().put(mappingUrl()).set(as(pam.token)).send({ externalProjectId: CUSTOM_ID, area: 'Bank Process' })).body.code).toBe('MAPPING_REQUIRED');

    const types = defaultTypes('agile');
    const wrong = await http().put(mappingUrl()).set(as(pam.token)).send({ externalProjectId: CUSTOM_ID, area: 'Bank Process', types });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('MAPPING_INVALID');

    const custom = {
      ...types,
      user_story: { type: 'Requirement', fields: { ...types.user_story.fields, effort: 'Custom.Size', remaining_work: null } },
    };
    const twice = { ...custom, epic: { ...custom.epic, fields: { ...custom.epic.fields, description: 'System.Title' } } };
    expect((await http().put(mappingUrl()).set(as(pam.token)).send({ externalProjectId: CUSTOM_ID, area: 'Bank Process', types: twice })).body.errors).toContainEqual({ stage: 'epic', field: 'description', code: 'FIELD_TWICE' });

    const saved = await http().put(mappingUrl()).set(as(pam.token)).send({ externalProjectId: CUSTOM_ID, area: 'Bank Process', types: custom }).expect(200);
    expect(saved.body.mapping).toMatchObject({ process: 'custom', processName: 'Bank delivery process' });
    expect(saved.body.mapping.types.user_story.type).toBe('Requirement');
    // Effort is not on this process's Epic: left out of the sync, with a warning.
    expect(saved.body.warnings).toContainEqual({ stage: 'epic', field: 'effort', code: 'FIELD_NOT_FOUND' });
  });

  it('removes a mapping, logged', async () => {
    await http().delete(mappingUrl()).set(as(pam.token)).expect(204);
    expect((await http().get(mappingUrl()).set(as(pam.token))).body.mapping).toBeNull();
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event).toMatchObject({ action: 'project.tool_unmapped', details: { toolProject: 'Bank Process' } });
  });

  it('disconnecting removes the secret and stops the mapping screen from reaching Azure DevOps', async () => {
    await http().delete('/api/v1/tenant/azure-devops').set(as(acmeAdmin)).expect(200);
    expect(secrets.values.has(`t-${acme.tenantId}-azure-devops`)).toBe(false);
    expect((await http().get(`${toolUrl()}/projects`).set(as(pam.token))).body.code).toBe('NOT_CONNECTED');
    const [event] = await auditEvents(owner, acme.tenantId);
    expect(event.action).toBe('integration.disconnected');
  });
});

describe('local secret store (development only)', () => {
  it('keeps secrets encrypted on disk', async () => {
    const { LocalSecretStore } = await import('../src/integrations/secrets/secret-store.js');
    const { mkdtemp, readFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const file = join(await mkdtemp(join(tmpdir(), 'secrets-')), 'secrets.json');
    const store = new LocalSecretStore(file, 'a-test-key-of-some-length');
    await store.put('t-1-azure-devops', 'very-secret-value');
    expect(await readFile(file, 'utf8')).not.toContain('very-secret-value');
    expect(await new LocalSecretStore(file, 'a-test-key-of-some-length').get('t-1-azure-devops')).toBe('very-secret-value');
    await store.remove('t-1-azure-devops');
    expect(await store.get('t-1-azure-devops')).toBeNull();
  });
});
