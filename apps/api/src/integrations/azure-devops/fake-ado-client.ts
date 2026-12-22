import { AdoError, type AdoClient, type AdoTarget } from './ado-client.js';
import type { AdoWorkItemType } from './model.js';

const AGILE = 'adcc42ab-9882-485e-a3ed-7678f01f66bc';
const SCRUM = '6b724908-ef14-45cf-84f8-768b5384da45';

const COMMON = ['System.Title', 'System.Description', 'System.State', 'System.IterationPath', 'System.AssignedTo', 'System.AreaPath', 'Microsoft.VSTS.Common.Priority', 'Microsoft.VSTS.Common.BusinessValue', 'Microsoft.VSTS.Common.AcceptanceCriteria'];
const type = (name: string, extra: string[]): AdoWorkItemType => ({
  name,
  referenceName: `Microsoft.VSTS.WorkItemTypes.${name.replace(/ /g, '')}`,
  fields: [...COMMON, ...extra].map((referenceName) => ({ referenceName, name: referenceName.split('.').pop()! })),
});

interface FakeProject {
  id: string;
  name: string;
  processTypeId: string;
  parentTypeId: string | null;
  processName: string;
  areas: string[];
  types: AdoWorkItemType[];
}

/**
 * A stand-in organisation for tests and local development (ADO_API=fake):
 * an Agile project, a Scrum project and a customised process whose stories
 * are called "Requirement". Secrets starting with "bad" are refused.
 */
export class FakeAdoClient implements AdoClient {
  readonly calls: { method: string; organizationUrl: string; auth: string }[] = [];
  projects: FakeProject[] = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Mobile Banking',
      processTypeId: AGILE,
      parentTypeId: null,
      processName: 'Agile',
      areas: ['Mobile Banking', 'Mobile Banking\\Onboarding', 'Mobile Banking\\Payments'],
      types: [type('Epic', ['Microsoft.VSTS.Scheduling.Effort']), type('Feature', ['Microsoft.VSTS.Scheduling.Effort']), type('User Story', ['Microsoft.VSTS.Scheduling.StoryPoints', 'Microsoft.VSTS.Scheduling.RemainingWork']), type('Task', ['Microsoft.VSTS.Scheduling.RemainingWork'])],
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Core Platform',
      processTypeId: SCRUM,
      parentTypeId: null,
      processName: 'Scrum',
      areas: ['Core Platform'],
      types: [type('Epic', ['Microsoft.VSTS.Scheduling.Effort']), type('Feature', ['Microsoft.VSTS.Scheduling.Effort']), type('Product Backlog Item', ['Microsoft.VSTS.Scheduling.Effort']), type('Task', ['Microsoft.VSTS.Scheduling.RemainingWork'])],
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Bank Process',
      processTypeId: '44444444-4444-4444-8444-444444444444',
      parentTypeId: null,
      processName: 'Bank delivery process',
      areas: ['Bank Process'],
      types: [type('Epic', []), type('Feature', []), type('Requirement', ['Custom.Size'])],
    },
  ];

  private check(target: AdoTarget, method: string) {
    this.calls.push({ method, organizationUrl: target.organizationUrl, auth: target.auth.method });
    if (target.auth.secret.startsWith('bad')) throw new AdoError('ADO_SIGN_IN_FAILED', 'Azure DevOps did not accept the credentials.', 401);
  }

  private project(id: string) {
    const p = this.projects.find((x) => x.id === id);
    if (!p) throw new AdoError('ADO_NOT_FOUND', 'Not found in Azure DevOps.', 404);
    return p;
  }

  async listProjects(target: AdoTarget) {
    this.check(target, 'listProjects');
    return this.projects.map((p) => ({ id: p.id, name: p.name }));
  }

  async projectProcess(target: AdoTarget, projectId: string) {
    this.check(target, 'projectProcess');
    const p = this.project(projectId);
    return { typeId: p.processTypeId, parentTypeId: p.parentTypeId, name: p.processName };
  }

  async areaPaths(target: AdoTarget, projectId: string) {
    this.check(target, 'areaPaths');
    return this.project(projectId).areas;
  }

  async workItemTypes(target: AdoTarget, projectId: string) {
    this.check(target, 'workItemTypes');
    return this.project(projectId).types;
  }
}
