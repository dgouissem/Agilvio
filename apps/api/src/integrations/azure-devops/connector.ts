import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantContext } from '../../common/request-context.js';
import { ADO_CLIENT } from '../../tokens.js';
import {
  REMOVED_TAG,
  type MappedProject,
  type SendDefect,
  type SendItem,
  type SendTask,
  type Ticket,
  type ToolConnector,
  type ToolFailure,
  type ToolSession,
} from '../project-tools/connector.js';
import { PLATFORM_FIELDS, PRIORITIES, typeNamed, type MappedField, type PriorityMapping, type TicketType, type ToolProjectDetails, type TypeMapping } from '../project-tools/mapping.js';
import { AdoError, PARENT_LINK, workItemApiUrl, workItemUrl, type AdoClient, type AdoTarget, type AdoWorkItem, type PatchOp } from './ado-client.js';
import { AzureDevOpsService, type AdoSettings } from './azure-devops.service.js';
import { escapeHtml, fieldOps, plainText, platformValues } from './content.js';
import { defaultTypes, processKind } from './model.js';
import { wordsOf } from '../../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../../i18n/languages.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Azure DevOps reads at most this many work items in one call. */
const BATCH = 200;
const REMOVED_STATE = 'Removed';

const F = {
  title: 'System.Title',
  description: 'System.Description',
  repro: 'Microsoft.VSTS.TCM.ReproSteps',
  severity: 'Microsoft.VSTS.Common.Severity',
  tags: 'System.Tags',
  area: 'System.AreaPath',
  state: 'System.State',
  sprint: 'System.IterationPath',
  assignee: 'System.AssignedTo',
  original: 'Microsoft.VSTS.Scheduling.OriginalEstimate',
  remaining: 'Microsoft.VSTS.Scheduling.RemainingWork',
  activity: 'Microsoft.VSTS.Common.Activity',
} as const;

/** The task kinds of the plan form, as Azure DevOps activities. */
const ACTIVITY: Record<string, string> = { development: 'Development', test: 'Testing', devops: 'Deployment', documentation: 'Documentation' };
/** The platform's severities, as the Bug's Severity field of the Agile, Scrum and CMMI processes. */
const SEVERITY: Record<string, string> = { critical: '1 - Critical', major: '2 - High', minor: '3 - Medium' };

const WORDS: ByLanguage<Record<'component' | 'estimate' | 'hours' | 'plan' | 'case' | 'severity' | 'build' | 'environment' | 'run', string>> = {
  en: {
    component: 'Component',
    estimate: 'Estimate',
    hours: 'hours',
    plan: 'From development plan {{code}}, approved version {{version}}',
    case: 'Test case',
    severity: 'Severity',
    build: 'Build',
    environment: 'Environment',
    run: 'From QA validation {{code}}',
  },
  fr: {
    component: 'Composant',
    estimate: 'Estimation',
    hours: 'heures',
    plan: 'Issu du plan de développement {{code}}, version approuvée {{version}}',
    case: 'Cas de test',
    severity: 'Gravité',
    build: 'Build',
    environment: 'Environnement',
    run: 'Issu de la validation QA {{code}}',
  },
  ...wordsOf((w) => w.ticket),
};

const set = (field: string, value: unknown): PatchOp => ({ op: 'add', path: `/fields/${field}`, value });
const tagsOf = (v: unknown) =>
  String(v ?? '')
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);
const text = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
const num = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** An identity field holds a person: only the name is kept, never the email. */
function personName(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === 'object') return ((v as { displayName?: string }).displayName ?? null) || null;
  // Older answers give "Name <email>".
  return String(v).replace(/\s*<[^>]*>\s*$/, '').trim() || null;
}

/** Tasks and Bugs are not mapped field by field: they are read from the standard fields. */
const STANDARD: Partial<Record<MappedField, string>> = { state: F.state, sprint: F.sprint, assignee: F.assignee, remaining_work: F.remaining };

function toTicket(wi: AdoWorkItem, mapping?: TypeMapping): Ticket {
  const refs: Partial<Record<MappedField, string | null>> = mapping?.fields ?? STANDARD;
  const field = (key: MappedField) => (refs[key] ? wi.fields[refs[key]] : undefined);
  return {
    id: String(wi.id),
    rev: wi.rev,
    type: String(wi.fields['System.WorkItemType'] ?? ''),
    project: String(wi.fields['System.TeamProject'] ?? ''),
    changedAt: wi.fields['System.ChangedDate'] ? new Date(String(wi.fields['System.ChangedDate'])) : null,
    changedBy: personName(wi.fields['System.ChangedBy']),
    board: {
      state: text(field('state')),
      sprint: text(field('sprint')),
      assignee: personName(field('assignee')),
      effort: num(field('effort')),
      remainingWork: num(field('remaining_work')),
    },
    values: Object.fromEntries(PLATFORM_FIELDS.filter((k) => refs[k]).map((k) => [k, field(k)])),
  };
}

/** Azure DevOps as a project tool (F18.2): work items, tags and parent links. */
@Injectable()
export class AzureDevOpsConnector implements ToolConnector {
  readonly tool = 'azure_devops';

  constructor(
    private readonly connection: AzureDevOpsService,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
  ) {}

  async projects(ctx: TenantContext) {
    const { target } = await this.connection.target(ctx);
    return this.ado.listProjects(target);
  }

  async describe(ctx: TenantContext, toolProjectId: string): Promise<ToolProjectDetails> {
    if (!GUID.test(toolProjectId)) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'externalProjectId', code: 'invalid_format' }] });
    const { target } = await this.connection.target(ctx);
    const project = (await this.ado.listProjects(target)).find((p) => p.id.toLowerCase() === toolProjectId.toLowerCase());
    if (!project) throw new NotFoundException({ code: 'TOOL_PROJECT_NOT_FOUND' });
    const [process, areas, ticketTypes] = await Promise.all([this.ado.projectProcess(target, project.id), this.ado.areaPaths(target, project.id), this.ado.workItemTypes(target, project.id)]);
    const kind = processKind(process.typeId, process.parentTypeId);
    // A customised process starts from whichever ready-made mapping fits its types better.
    const base = kind === 'custom' ? (ticketTypes.some((t) => t.name === 'Product Backlog Item') ? 'scrum' : 'agile') : kind;
    return {
      project: { id: project.id, name: project.name },
      process: kind,
      processName: process.name,
      areas,
      ticketTypes,
      // Priority 1 to 4 is the same scale in both (US-606).
      priorities: PRIORITIES.map((p) => ({ id: p, name: p })),
      suggested: defaultTypes(base),
      suggestedPriorities: Object.fromEntries(PRIORITIES.map((p) => [p, p])) as PriorityMapping,
      // US-1105 and US-1505: tasks become Tasks and defects Bugs when the process has them.
      suggestedTaskType: ticketTypes.find((t) => t.name === 'Task')?.name ?? null,
      suggestedBugType: ticketTypes.find((t) => t.name === 'Bug')?.name ?? null,
      readyMade: kind !== 'custom',
    };
  }

  async open(ctx: TenantContext, project: MappedProject): Promise<ToolSession> {
    const { target } = await this.connection.target(ctx);
    return new AdoSession(this.ado, target, project);
  }

  failure(e: unknown): ToolFailure | null {
    if (!(e instanceof AdoError)) return null;
    // Busy (429) or a server error: try again; refusals need a person.
    const retryable = e.code === 'ADO_UNREACHABLE' || (e.code === 'ADO_ERROR' && (e.status === undefined || e.status === 429 || e.status >= 500));
    return { code: e.code === 'ADO_ERROR' && !retryable ? 'ADO_REJECTED' : e.code, message: e.message, retryable };
  }

  ticketId(typed: string) {
    const id = /^#?(\d{1,10})$/.exec(typed.trim())?.[1];
    return id && Number(id) >= 1 && Number(id) <= 2_147_483_647 ? String(Number(id)) : null;
  }

  plainText(value: unknown) {
    return plainText(String(value ?? ''));
  }

  site(settings: unknown) {
    return (settings as Partial<AdoSettings> | null)?.organizationUrl ?? null;
  }

  projectUrl(settings: unknown, project: { name: string }) {
    const site = this.site(settings);
    return site && `${site.replace(/\/$/, '')}/${encodeURIComponent(project.name)}`;
  }
}

class AdoSession implements ToolSession {
  private types: Promise<TicketType[]> | undefined;
  private readonly states = new Map<string, Promise<string[]>>();

  constructor(
    private readonly ado: AdoClient,
    private readonly target: AdoTarget,
    private readonly project: MappedProject,
  ) {}

  url(id: string) {
    return workItemUrl(this.target.organizationUrl, this.project.id, Number(id));
  }

  async type(name: string) {
    return (await this.typeOf(name))?.name ?? null;
  }

  async read(ids: string[], mappingOf?: (id: string) => TypeMapping) {
    return (await this.items(ids)).map((w) => toTicket(w, mappingOf?.(String(w.id))));
  }

  /** The search also finds longer tags that start the same. */
  async find(label: string) {
    const ids = await this.ado.findByTag(this.target, this.project.id, label);
    if (!ids.length) return null;
    const exact = (await this.items(ids.slice(0, BATCH).map(String))).filter((w) => tagsOf(w.fields[F.tags]).includes(label)).map((w) => w.id);
    return exact.length ? String(Math.min(...exact)) : null;
  }

  async sendItem(input: SendItem) {
    const { mapping, priorities, parentId, ticketId } = input;
    const available = (await this.typeOf(mapping.type))!.fields.map((f) => f.referenceName);
    const values = platformValues(input.item, input.link);
    const current = ticketId ? await this.ado.getWorkItem(this.target, Number(ticketId)) : null;
    const built = fieldOps(values, mapping, priorities, available, (current?.fields[F.tags] as string | undefined) ?? null);
    const wi = current
      ? await this.ado.updateWorkItem(this.target, current.id, [...built.ops, ...this.parentOps(current, parentId)])
      : await this.create(mapping.type, built.ops, parentId);
    return { ticket: toTicket(wi, mapping), sent: built.sent, skipped: built.skipped };
  }

  async sendTask(input: SendTask) {
    const { task, plan, ticketId } = input;
    const w = inLanguage(WORDS, input.language);
    const can = await this.fieldsOf(input.type);
    const footer = w.plan.replace('{{code}}', plan.code).replace('{{version}}', String(plan.version));
    const ops = [
      set(F.title, `${task.key} ${task.task}`.slice(0, 255)),
      set(
        F.description,
        [
          task.component ? `<p><b>${w.component}</b>: ${escapeHtml(task.component)}</p>` : '',
          task.estimate !== null ? `<p><b>${w.estimate}</b>: ${task.estimate} ${w.hours}</p>` : '',
          `<p><i><a href="${escapeHtml(input.link)}">${escapeHtml(footer)}</a></i></p>`,
        ].join(''),
      ),
    ];
    if (task.estimate !== null && can(F.original)) ops.push(set(F.original, task.estimate));
    if (task.kind && ACTIVITY[task.kind] && can(F.activity)) ops.push(set(F.activity, ACTIVITY[task.kind]));
    if (!ticketId) {
      ops.push(set(F.tags, [input.label, plan.code].join('; ')));
      // Remaining work starts at the estimate; from then on Azure DevOps is in charge of it.
      if (task.estimate !== null && can(F.remaining)) ops.push(set(F.remaining, task.estimate));
      return toTicket(await this.create(input.type, ops, input.parentId));
    }
    const current = await this.ado.getWorkItem(this.target, Number(ticketId));
    // Back in a newer plan: the task is put back on the board (US-1107).
    if (input.wasRemoved || current.fields[F.state] === REMOVED_STATE) {
      const first = (await this.statesOf(input.type)).find((s) => s !== REMOVED_STATE);
      if (first) ops.push(set(F.state, first));
    }
    return this.update(current, ops, input.parentId);
  }

  async sendDefect(input: SendDefect) {
    const { defect, run, ticketId } = input;
    const w = inLanguage(WORDS, input.language);
    const can = await this.fieldsOf(input.type);
    const line = (label: string, v: string | null) => (v ? `<p><b>${label}</b>: ${escapeHtml(v)}</p>` : '');
    const ops = [
      set(F.title, `${defect.key} ${defect.title}`.slice(0, 255)),
      set(
        can(F.repro) ? F.repro : F.description,
        [
          line(w.case, defect.caseKey),
          line(w.severity, defect.severity),
          line(w.build, run.build),
          line(w.environment, run.environment),
          `<p><i><a href="${escapeHtml(input.link)}">${escapeHtml(w.run.replace('{{code}}', run.code))}</a></i></p>`,
        ].join(''),
      ),
    ];
    if (defect.severity && can(F.severity)) ops.push(set(F.severity, SEVERITY[defect.severity]));
    if (!ticketId) return toTicket(await this.create(input.type, [...ops, set(F.tags, [input.label, run.code].join('; '))], input.parentId));
    return this.update(await this.ado.getWorkItem(this.target, Number(ticketId)), ops, input.parentId);
  }

  async markRemoved(id: string, type: string, how: 'state_or_tag' | 'tag') {
    const [current] = await this.items([id]);
    // Deleted in Azure DevOps already: nothing left to mark.
    if (!current) return 'tag';
    if (how === 'state_or_tag' && (await this.statesOf(type)).includes(REMOVED_STATE)) {
      await this.ado.updateWorkItem(this.target, current.id, [set(F.state, REMOVED_STATE)]);
      return 'state';
    }
    const tags = tagsOf(current.fields[F.tags]);
    if (!tags.includes(REMOVED_TAG)) await this.ado.updateWorkItem(this.target, current.id, [set(F.tags, [...tags, REMOVED_TAG].join('; '))]);
    return 'tag';
  }

  async addLabel(ids: string[], label: string) {
    const counts = { added: 0, upToDate: 0 };
    for (const wi of await this.items(ids)) {
      const tags = tagsOf(wi.fields[F.tags]);
      if (tags.includes(label)) {
        counts.upToDate++;
        continue;
      }
      await this.ado.updateWorkItem(this.target, wi.id, [set(F.tags, [...tags, label].join('; '))]);
      counts.added++;
    }
    return counts;
  }

  private async items(ids: string[]) {
    const found: AdoWorkItem[] = [];
    for (let i = 0; i < ids.length; i += BATCH) found.push(...(await this.ado.getWorkItems(this.target, ids.slice(i, i + BATCH).map(Number))));
    return found;
  }

  private create(type: string, ops: PatchOp[], parentId: string | null) {
    const all = [...(this.project.area ? [set(F.area, this.project.area)] : []), ...ops];
    if (parentId) all.push(this.parentLink(parentId));
    return this.ado.createWorkItem(this.target, this.project.id, type, all);
  }

  /** Writes a task or Bug that was there before, without its removed mark and under the right parent. */
  private async update(current: AdoWorkItem, ops: PatchOp[], parentId: string) {
    const tags = tagsOf(current.fields[F.tags]);
    const unmark = tags.includes(REMOVED_TAG) ? [set(F.tags, tags.filter((t) => t !== REMOVED_TAG).join('; '))] : [];
    return toTicket(await this.ado.updateWorkItem(this.target, current.id, [...ops, ...unmark, ...this.parentOps(current, parentId)]));
  }

  /** Points the work item at the right parent, replacing an old link. */
  private parentOps(current: AdoWorkItem, parentId: string | null): PatchOp[] {
    if (!parentId || current.parent?.id === Number(parentId)) return [];
    return [...(current.parent ? [{ op: 'remove' as const, path: `/relations/${current.parent.index}` }] : []), this.parentLink(parentId)];
  }

  private parentLink(parentId: string): PatchOp {
    return { op: 'add', path: '/relations/-', value: { rel: PARENT_LINK, url: workItemApiUrl(this.target.organizationUrl, Number(parentId)) } };
  }

  private async typeOf(name: string) {
    this.types ??= this.ado.workItemTypes(this.target, this.project.id);
    return typeNamed(await this.types, name);
  }

  private async fieldsOf(type: string) {
    const has = new Set((await this.typeOf(type))!.fields.map((f) => f.referenceName.toLowerCase()));
    return (field: string) => has.has(field.toLowerCase());
  }

  private statesOf(type: string) {
    if (!this.states.has(type)) this.states.set(type, this.ado.workItemTypeStates(this.target, this.project.id, type));
    return this.states.get(type)!;
  }
}
