import { AdoError, PARENT_LINK, toWorkItem, type AdoClient, type AdoTarget, type PatchOp } from './ado-client.js';
import type { TicketType } from '../project-tools/mapping.js';

const AGILE = 'adcc42ab-9882-485e-a3ed-7678f01f66bc';
const SCRUM = '6b724908-ef14-45cf-84f8-768b5384da45';

const COMMON = ['System.Title', 'System.Description', 'System.State', 'System.IterationPath', 'System.AssignedTo', 'System.AreaPath', 'Microsoft.VSTS.Common.Priority', 'Microsoft.VSTS.Common.BusinessValue', 'Microsoft.VSTS.Common.AcceptanceCriteria'];
const type = (name: string, extra: string[]): TicketType => ({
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
  types: TicketType[];
}

/**
 * A stand-in organisation for tests and local development (ADO_API=fake):
 * an Agile project, a Scrum project and a customised process whose stories
 * are called "Requirement". Secrets starting with "bad" are refused.
 */
export class FakeAdoClient implements AdoClient {
  readonly calls: { method: string; organizationUrl: string; auth: string }[] = [];
  /** Work items by organisation and id; ids count up per organisation. */
  readonly workItems = new Map<string, { id: number; rev: number; organizationUrl: string; projectId: string; type: string; fields: Record<string, unknown>; relations: { rel: string; url: string }[] }>();
  private nextId = 100;
  /** Set to make the next work item calls fail, for retry tests. */
  failNext: AdoError[] = [];
  projects: FakeProject[] = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Mobile Banking',
      processTypeId: AGILE,
      parentTypeId: null,
      processName: 'Agile',
      areas: ['Mobile Banking', 'Mobile Banking\\Onboarding', 'Mobile Banking\\Payments'],
      types: [type('Epic', ['Microsoft.VSTS.Scheduling.Effort', 'Microsoft.VSTS.Scheduling.StartDate', 'Microsoft.VSTS.Scheduling.TargetDate']), type('Feature', ['Microsoft.VSTS.Scheduling.Effort']), type('User Story', ['Microsoft.VSTS.Scheduling.StoryPoints', 'Microsoft.VSTS.Scheduling.RemainingWork']), type('Task', ['Microsoft.VSTS.Scheduling.OriginalEstimate', 'Microsoft.VSTS.Scheduling.RemainingWork', 'Microsoft.VSTS.Scheduling.CompletedWork', 'Microsoft.VSTS.Common.Activity']), type('Bug', ['Microsoft.VSTS.TCM.ReproSteps', 'Microsoft.VSTS.Common.Severity'])],
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Core Platform',
      processTypeId: SCRUM,
      parentTypeId: null,
      processName: 'Scrum',
      areas: ['Core Platform'],
      types: [type('Epic', ['Microsoft.VSTS.Scheduling.Effort', 'Microsoft.VSTS.Scheduling.StartDate', 'Microsoft.VSTS.Scheduling.TargetDate']), type('Feature', ['Microsoft.VSTS.Scheduling.Effort']), type('Product Backlog Item', ['Microsoft.VSTS.Scheduling.Effort']), type('Task', ['Microsoft.VSTS.Scheduling.RemainingWork', 'Microsoft.VSTS.Common.Activity']), type('Bug', ['Microsoft.VSTS.TCM.ReproSteps', 'Microsoft.VSTS.Common.Severity'])],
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

  /** States per work item type; a test may take Removed away (US-1107). */
  states: Record<string, string[]> = {
    Task: ['New', 'Active', 'Closed', 'Removed'],
    'User Story': ['New', 'Active', 'Resolved', 'Closed', 'Removed'],
    Bug: ['New', 'Active', 'Resolved', 'Closed'],
  };

  async workItemTypeStates(target: AdoTarget, projectId: string, type: string) {
    this.check(target, 'workItemTypeStates');
    const t = this.project(projectId).types.find((x) => x.name === type);
    if (!t) throw new AdoError('ADO_NOT_FOUND', 'Not found in Azure DevOps.', 404);
    return this.states[type] ?? ['New', 'Active', 'Closed'];
  }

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

  async createWorkItem(target: AdoTarget, projectId: string, type: string, ops: PatchOp[]) {
    this.check(target, 'createWorkItem');
    this.failIfAsked();
    const project = this.project(projectId);
    const t = project.types.find((x) => x.name === type);
    if (!t) throw new AdoError('ADO_ERROR', `Azure DevOps answered 400. Work item type ${type} does not exist.`, 400);
    const id = ++this.nextId;
    const item = { id, rev: 0, organizationUrl: target.organizationUrl, projectId, type, fields: { 'System.WorkItemType': type, 'System.State': 'New', 'System.TeamProject': project.name, 'System.IterationPath': project.name } as Record<string, unknown>, relations: [] as { rel: string; url: string }[] };
    this.workItems.set(`${target.organizationUrl}#${id}`, item);
    this.apply(item, ops, t.fields.map((f) => f.referenceName));
    return toWorkItem(item);
  }

  async updateWorkItem(target: AdoTarget, id: number, ops: PatchOp[]) {
    this.check(target, 'updateWorkItem');
    this.failIfAsked();
    const item = this.item(target, id);
    const t = this.project(item.projectId).types.find((x) => x.name === item.type)!;
    this.apply(item, ops, t.fields.map((f) => f.referenceName));
    return toWorkItem(item);
  }

  async getWorkItem(target: AdoTarget, id: number) {
    this.check(target, 'getWorkItem');
    return toWorkItem(this.item(target, id));
  }

  async getWorkItems(target: AdoTarget, ids: number[]) {
    this.check(target, 'getWorkItems');
    this.failIfAsked();
    return ids.flatMap((id) => {
      const w = this.workItems.get(`${target.organizationUrl}#${id}`);
      return w ? [toWorkItem(w)] : [];
    });
  }

  /** Removes a work item, as deleting it in Azure DevOps would. */
  remove(organizationUrl: string, id: number) {
    this.workItems.delete(`${organizationUrl}#${id}`);
  }

  async findByTag(target: AdoTarget, projectId: string, tag: string) {
    this.check(target, 'findByTag');
    return [...this.workItems.values()]
      .filter((w) => w.organizationUrl === target.organizationUrl && w.projectId === projectId && String(w.fields['System.Tags'] ?? '').split('; ').includes(tag))
      .map((w) => w.id);
  }

  /** Changes a work item as a person would in Azure DevOps (tests, F6.3). */
  edit(organizationUrl: string, id: number, fields: Record<string, unknown>, by = 'Dana Developer') {
    const item = this.workItems.get(`${organizationUrl}#${id}`);
    if (!item) throw new Error('no such work item');
    Object.assign(item.fields, fields, { 'System.ChangedBy': { displayName: by, uniqueName: 'dana@example.com' }, 'System.ChangedDate': new Date().toISOString() });
    item.rev++;
  }

  /** A work item made by a person in Azure DevOps, before the platform (US-610). */
  seed(organizationUrl: string, projectId: string, type: string, fields: Record<string, unknown>) {
    const project = this.project(projectId);
    const id = ++this.nextId;
    this.workItems.set(`${organizationUrl}#${id}`, {
      id,
      rev: 1,
      organizationUrl,
      projectId,
      type,
      fields: { 'System.WorkItemType': type, 'System.State': 'New', 'System.TeamProject': project.name, 'System.IterationPath': project.name, ...fields },
      relations: [],
    });
    return id;
  }

  private item(target: AdoTarget, id: number) {
    const item = this.workItems.get(`${target.organizationUrl}#${id}`);
    if (!item) throw new AdoError('ADO_NOT_FOUND', 'Not found in Azure DevOps.', 404);
    return item;
  }

  private failIfAsked() {
    const e = this.failNext.shift();
    if (e) throw e;
  }

  private apply(item: { fields: Record<string, unknown>; relations: { rel: string; url: string }[]; rev: number; organizationUrl: string }, ops: PatchOp[], known: string[]) {
    const allowed = new Set([...known, 'System.Tags', 'System.AreaPath', 'System.History'].map((f) => f.toLowerCase()));
    for (const op of ops) {
      if (op.path.startsWith('/fields/')) {
        const field = op.path.slice('/fields/'.length);
        if (!allowed.has(field.toLowerCase())) throw new AdoError('ADO_ERROR', `Azure DevOps answered 400. Field ${field} does not exist.`, 400);
        if (op.op === 'remove') delete item.fields[field];
        else item.fields[field] = op.value;
      } else if (op.path === '/relations/-' && op.op === 'add') {
        const value = op.value as { rel: string; url: string };
        if (value.rel === PARENT_LINK && item.relations.some((r) => r.rel === PARENT_LINK)) throw new AdoError('ADO_ERROR', 'Azure DevOps answered 400. A work item can have only one parent.', 400);
        if (!this.workItems.has(`${item.organizationUrl}#${value.url.split('/').pop()}`)) throw new AdoError('ADO_ERROR', 'Azure DevOps answered 400. The linked work item does not exist.', 400);
        item.relations.push({ rel: value.rel, url: value.url });
      } else if (op.path.startsWith('/relations/') && op.op === 'remove') {
        item.relations.splice(Number(op.path.split('/').pop()), 1);
      } else {
        throw new Error(`fake: unsupported op ${op.op} ${op.path}`);
      }
    }
    item.rev++;
  }
}
