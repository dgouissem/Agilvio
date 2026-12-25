import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantContext } from '../../common/request-context.js';
import { type MappedProject, type ToolConnector, type ToolFailure } from '../project-tools/connector.js';
import { PRIORITIES, type MappedField, type PriorityMapping, type SyncedStage, type TicketType, type ToolProjectDetails, type TypeMapping } from '../project-tools/mapping.js';
import { adfText } from './adf.js';
import { JiraError } from './jira-client.js';
import { JiraService, type JiraSettings } from './jira.service.js';
import { JiraSession } from './session.js';
import { isEstimate, isSprint, suggestedTypes, unfilledRequired, type JiraField } from './model.js';

const BUG_NAMES = ['bug', 'bogue'];

/** The fields that are the same on every Jira site. Acceptance criteria have none: they are in the description (US-1905). */
const FIELDS: Record<MappedField, string | null> = {
  title: 'summary',
  description: 'description',
  acceptance_criteria: null,
  priority: 'priority',
  business_value: null,
  state: 'status',
  sprint: null,
  assignee: 'assignee',
  effort: null,
  remaining_work: null,
};
/** Only these have another id on every site, so only these are a choice. */
const CHOICES: MappedField[] = ['sprint', 'effort'];

/** Before looking for an issue whose creation got no answer. */
const SEARCH_DELAY_SECONDS = 240;

const label = (p: { key: string; name: string }) => `${p.name} (${p.key})`;

/** Jira Cloud as a project tool (Epic 19). */
@Injectable()
export class JiraConnector implements ToolConnector {
  readonly tool = 'jira';

  constructor(private readonly jira: JiraService) {}

  async projects(ctx: TenantContext) {
    return (await this.jira.use(ctx, (client, target) => client.projects(target))).map((p) => ({ id: p.id, name: label(p) }));
  }

  /** US-1903: issue types, their levels and the fields each insists on, as this project has them. */
  async describe(ctx: TenantContext, toolProjectId: string): Promise<ToolProjectDetails> {
    if (!/^\d{1,18}$/.test(toolProjectId)) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'externalProjectId', code: 'invalid_format' }] });
    return this.jira.use(ctx, async (client, target) => {
      const project = (await client.projects(target)).find((p) => p.id === toolProjectId);
      if (!project) throw new NotFoundException({ code: 'TOOL_PROJECT_NOT_FOUND' });
      const [types, priorities] = await Promise.all([client.issueTypes(target, project.id), client.priorities(target, project.id)]);
      const fields = new Map<string, JiraField[]>();
      // One after the other: all companies share one allowance of calls.
      for (const t of types) fields.set(t.id, await client.fields(target, project.id, t.id));
      const suggested = suggestedTypes(types);
      const mapping = (stage: SyncedStage): TypeMapping => {
        const type = suggested[stage];
        const all = type ? fields.get(type.id)! : [];
        return { type: type?.name ?? null, fields: { ...FIELDS, sprint: all.find(isSprint)?.id ?? null, effort: all.find(isEstimate)?.id ?? null } };
      };
      const ticketTypes: TicketType[] = types.map((t) => ({
        name: t.name,
        referenceName: t.id,
        level: t.level,
        fields: withReadOnly(fields.get(t.id)!),
        unfilled: unfilledRequired(fields.get(t.id)!, ['priority']).map((f) => ({ referenceName: f.id, name: f.name })),
      }));
      return {
        project: { id: project.id, name: label(project) },
        process: null,
        processName: null,
        areas: [],
        ticketTypes,
        priorities,
        suggested: { epic: mapping('epic'), feature: mapping('feature'), user_story: mapping('user_story') },
        // The first four; a site with fewer uses its lowest more than once.
        suggestedPriorities: Object.fromEntries(PRIORITIES.map((p, i) => [p, priorities[Math.min(i, priorities.length - 1)]?.id ?? ''])) as PriorityMapping,
        suggestedTaskType: types.find((t) => t.level === -1)?.name ?? null,
        suggestedBugType: types.find((t) => t.level === 0 && BUG_NAMES.includes(t.name.toLowerCase()))?.name ?? null,
        fixedFields: (Object.keys(FIELDS) as MappedField[]).filter((f) => !CHOICES.includes(f)),
        inDescription: ['acceptance_criteria'],
        // Decision Q1: a level above Epic is used when there is one.
        labelStages: suggested.epic ? [] : ['epic'],
        readyMade: Boolean(suggested.feature && suggested.user_story),
      };
    });
  }

  async open(ctx: TenantContext, project: MappedProject) {
    const site = await this.jira.site(ctx);
    return new JiraSession((call, purpose) => this.jira.use(ctx, call, purpose), site.url, project.id);
  }

  failure(e: unknown): ToolFailure | null {
    if (!(e instanceof JiraError)) return null;
    // Jira's search needs time to show a new issue; looking too early would make a second one.
    if (e.code === 'JIRA_ANSWER_LOST') return { code: e.code, message: e.message, retryable: true, retryAfterSeconds: SEARCH_DELAY_SECONDS, holdItem: true };
    const retryable = e.code === 'JIRA_BUSY' || e.code === 'JIRA_UNREACHABLE' || (e.code === 'JIRA_ERROR' && (e.status === undefined || e.status >= 500));
    return { code: e.code === 'JIRA_ERROR' && !retryable ? 'JIRA_REJECTED' : e.code, message: e.message, retryable, ...(e.retryAfterSeconds ? { retryAfterSeconds: e.retryAfterSeconds } : {}) };
  }

  /** An issue key, such as MOB-12. */
  ticketId(typed: string) {
    return /^[A-Z][A-Z0-9_]{0,30}-\d{1,10}$/i.test(typed.trim()) ? typed.trim().toUpperCase() : null;
  }

  plainText(value: unknown) {
    return typeof value === 'string' ? value : adfText(value);
  }

  site(settings: unknown) {
    return (settings as Partial<JiraSettings> | null)?.site?.url ?? null;
  }

  projectUrl(settings: unknown, project: { name: string }) {
    const site = this.site(settings);
    const key = /\(([A-Z][A-Z0-9_]*)\)$/.exec(project.name)?.[1];
    return site && key ? `${site}/browse/${key}` : site;
  }
}

/** Status and assignee are not on the screen that creates an issue, but every issue has them. */
function withReadOnly(fields: JiraField[]) {
  const list = fields.map((f) => ({ referenceName: f.id, name: f.name }));
  for (const [referenceName, name] of [
    ['status', 'Status'],
    ['assignee', 'Assignee'],
  ] as const) {
    if (!list.some((f) => f.referenceName === referenceName)) list.push({ referenceName, name });
  }
  return list;
}
