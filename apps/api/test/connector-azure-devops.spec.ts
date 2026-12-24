/** US-1808: Azure DevOps passes the common connector tests. */
import { AdoError } from '../src/integrations/azure-devops/ado-client.js';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
import request from 'supertest';
import { connectorContract } from './connector-contract.js';
import { createTestApp, FakeSecretStore } from './helpers.js';

const ado = new FakeAdoClient();
const SITES = { one: 'https://dev.azure.com/acme-bank', two: 'https://dev.azure.com/globex' };

connectorContract('Azure DevOps', {
  tool: 'azure_devops',
  projectId: '11111111-1111-4111-8111-111111111111',
  otherPriority: '3',
  start: (keys) => createTestApp(keys, undefined, undefined, undefined, undefined, { secrets: new FakeSecretStore(), ado }),
  connect: async (app, _company, headers, site) => {
    await request(app.getHttpServer()).put('/api/v1/tenant/azure-devops').set(headers).send({ organizationUrl: SITES[site], authMethod: 'pat', secret: `${site}-token-value` }).expect(200);
  },
  tickets: (site) =>
    [...ado.workItems.values()]
      .filter((w) => w.organizationUrl === SITES[site])
      .map((w) => ({
        id: String(w.id),
        title: String(w.fields['System.Title']),
        labels: String(w.fields['System.Tags'] ?? '').split('; '),
        parentId: w.relations[0]?.url.split('/').pop() ?? null,
        priority: w.fields['Microsoft.VSTS.Common.Priority'],
      })),
  edit: (site, id, { title, state, assignee }) =>
    ado.edit(SITES[site], Number(id), {
      ...(title ? { 'System.Title': title } : {}),
      ...(state ? { 'System.State': state } : {}),
      ...(assignee ? { 'System.AssignedTo': { displayName: assignee, uniqueName: 'dana@example.com' } } : {}),
    }),
  failNextWrite: (how) => {
    if (how === 'busy') ado.failNext.push(new AdoError('ADO_ERROR', 'Azure DevOps answered 503.', 503));
    if (how === 'refused_sign_in') ado.failNext.push(new AdoError('ADO_SIGN_IN_FAILED', 'Azure DevOps did not accept the credentials.', 401));
    if (how === 'lost_answer') {
      const real = ado.createWorkItem.bind(ado);
      ado.createWorkItem = async (...args) => {
        ado.createWorkItem = real;
        await real(...args);
        throw new AdoError('ADO_UNREACHABLE', 'The connection was cut.');
      };
    }
  },
});
