import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantContext } from '../../common/request-context.js';
import { GITHUB_CLIENT } from '../../tokens.js';
import type { ToolConnector, ToolFailure, ToolSession } from '../project-tools/connector.js';
import type { MappedField, PriorityMapping, TicketType, ToolProjectDetails } from '../project-tools/mapping.js';
import { GitHubError, type GitHubClient, type GitHubIssueType } from './github-client.js';
import { GitHubIssuesService, type GitHubIssuesSettings } from './issues.service.js';

/** The same on every issue. An issue has no field for the rest of the platform's values: they are in its text. */
const FIELDS: Record<MappedField, string | null> = {
  title: 'title',
  description: 'body',
  acceptance_criteria: null,
  priority: null,
  business_value: null,
  state: 'state',
  sprint: null,
  assignee: 'assignees',
  effort: null,
  remaining_work: null,
};
const IN_DESCRIPTION: MappedField[] = ['acceptance_criteria', 'priority', 'business_value'];
const FIELD_NAMES = [
  { referenceName: 'title', name: 'Title' },
  { referenceName: 'body', name: 'Description' },
  { referenceName: 'state', name: 'State' },
  { referenceName: 'assignees', name: 'Assignees' },
];

/** What an issue can be marked as, by the issue types that fit it and the label used where there is none. */
const KINDS = {
  epic: { label: 'epic', types: ['epic', 'épopée'] },
  feature: { label: 'feature', types: ['feature', 'fonctionnalité'] },
  user_story: { label: 'user story', types: ['user story', 'story', 'histoire', 'récit utilisateur'] },
  task: { label: 'task', types: ['task', 'tâche'] },
  bug: { label: 'bug', types: ['bug', 'bogue', 'anomalie', 'defect'] },
} as const;

const LABEL = ' (label)';
/** The name a mapping keeps for a label standing in for an issue type. */
const asLabel = (label: string) => `${label}${LABEL}`;
/** The label a mapped type stands for; null: it is one of the organisation's issue types. */
export const labelOf = (type: string) => (type.endsWith(LABEL) ? type.slice(0, -LABEL.length) : null);

/** GitHub Issues as a project tool (Epic 20). A project's "tool project" is one repository. */
@Injectable()
export class GitHubIssuesConnector implements ToolConnector {
  readonly tool = 'github_issues';
  /** Sending comes with F20.2. */
  readonly mapsOnly = true;

  constructor(
    private readonly issues: GitHubIssuesService,
    @Inject(GITHUB_CLIENT) private readonly github: GitHubClient,
  ) {}

  /** US-2002: only the repositories the company allows in its settings. */
  async projects(ctx: TenantContext) {
    const { github } = await this.issues.target(ctx);
    return github.repositories.map((r) => ({ id: String(r.id), name: r.fullName }));
  }

  async describe(ctx: TenantContext, toolProjectId: string): Promise<ToolProjectDetails> {
    const { github, issues } = await this.issues.target(ctx);
    if (!github.repositories.some((r) => String(r.id) === toolProjectId)) throw new NotFoundException({ code: 'TOOL_PROJECT_NOT_FOUND' });
    // Read again: it may have a new name, or be out of the app's reach.
    const repo = (await this.github.repositories(github.installationId)).find((r) => String(r.id) === toolProjectId);
    if (!repo) throw new ConflictException({ code: 'GITHUB_REPOSITORY_MISSING' });
    const [takesIssues, types, boards] = await Promise.all([
      this.github.takesIssues(github.installationId, repo.fullName),
      this.github.issueTypes(github.installationId, repo.fullName),
      issues.boards ? this.boards(github.installationId, github.account) : null,
    ]);
    if (!takesIssues) throw new ConflictException({ code: 'GITHUB_ISSUES_OFF' });
    const stage = (kind: keyof typeof KINDS) => ({ type: suggested(kind, types), fields: { ...FIELDS } });
    return {
      project: { id: String(repo.id), name: repo.fullName },
      process: null,
      processName: null,
      areas: [],
      boards,
      ticketTypes: ticketTypes(types),
      priorities: [],
      suggested: { epic: stage('epic'), feature: stage('feature'), user_story: stage('user_story') },
      suggestedPriorities: { 1: '', 2: '', 3: '', 4: '' } satisfies PriorityMapping,
      suggestedTaskType: suggested('task', types),
      suggestedBugType: suggested('bug', types),
      fixedFields: Object.keys(FIELDS) as MappedField[],
      inDescription: IN_DESCRIPTION,
      readyMade: true,
    };
  }

  /** Boards are optional: when the permission was taken back, the repository can still be used. */
  private async boards(installationId: number, account: string) {
    try {
      return (await this.github.boards(installationId, account)).map((b) => ({ id: String(b.number), name: b.title }));
    } catch (e) {
      if (e instanceof GitHubError && (e.code === 'GITHUB_NO_ACCESS' || e.code === 'GITHUB_NOT_FOUND')) return null;
      throw e;
    }
  }

  open(): Promise<ToolSession> {
    return Promise.reject(new Error('GitHub Issues: nothing is sent before F20.2.'));
  }

  failure(e: unknown): ToolFailure | null {
    if (!(e instanceof GitHubError)) return null;
    const retryable = e.code === 'GITHUB_UNREACHABLE' || (e.code === 'GITHUB_ERROR' && (e.status === undefined || e.status >= 500 || e.status === 429));
    return { code: e.code === 'GITHUB_ERROR' && !retryable ? 'GITHUB_REJECTED' : e.code, message: e.message, retryable };
  }

  /** An issue's number, as 12 or #12. */
  ticketId(typed: string) {
    return /^#?([1-9]\d{0,9})$/.exec(typed.trim())?.[1] ?? null;
  }

  plainText(value: unknown) {
    return typeof value === 'string' ? value : '';
  }

  site(settings: unknown) {
    return (settings as Partial<GitHubIssuesSettings> | null)?.site ?? null;
  }

  projectUrl(settings: unknown, project: { name: string }) {
    const site = this.site(settings);
    return site && `${new URL(site).origin}/${project.name}/issues`;
  }
}

/** The organisation's issue types, and a label for each kind that may have none. */
function ticketTypes(types: GitHubIssueType[]): TicketType[] {
  return [
    ...types.map((t) => ({ name: t.name, referenceName: `type:${t.id}`, fields: FIELD_NAMES })),
    ...Object.values(KINDS).map((k) => ({ name: asLabel(k.label), referenceName: `label:${k.label}`, fields: FIELD_NAMES })),
  ];
}

/** A user story never becomes a "Task" by itself: without a type of its own it gets the label. */
function suggested(kind: keyof typeof KINDS, types: GitHubIssueType[]) {
  const { label, types: names } = KINDS[kind];
  return types.find((t) => (names as readonly string[]).includes(t.name.toLowerCase()))?.name ?? asLabel(label);
}
