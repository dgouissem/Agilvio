import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantContext } from '../../common/request-context.js';
import { GITHUB_CLIENT } from '../../tokens.js';
import type { MappedProject, ToolConnector, ToolFailure } from '../project-tools/connector.js';
import type { MappedField, PriorityMapping, TicketType, ToolProjectDetails } from '../project-tools/mapping.js';
import { SyncError } from '../sync/handlers.js';
import { issueText } from './content.js';
import { GitHubError, type GitHubClient, type GitHubIssueType } from './github-client.js';
import { asLabel, KINDS } from './issue-kinds.js';
import { GitHubIssuesService, type GitHubIssuesSettings } from './issues.service.js';
import { GitHubIssuesSession } from './session.js';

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

/** GitHub Issues as a project tool (Epic 20). A project's "tool project" is one repository. */
@Injectable()
export class GitHubIssuesConnector implements ToolConnector {
  readonly tool = 'github_issues';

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
      public: !repo.private,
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

  async open(ctx: TenantContext, project: MappedProject) {
    const { github, issues } = await this.issues.target(ctx);
    const repo = github.repositories.find((r) => String(r.id) === project.id);
    if (!repo) throw new SyncError('GITHUB_REPOSITORY_NOT_ALLOWED', 'The company no longer allows the project’s repository.', false);
    return new GitHubIssuesSession(this.github, {
      installationId: github.installationId,
      account: github.account,
      repo: repo.fullName,
      webUrl: new URL(issues.site).origin,
      board: project.board ? Number(project.board) : null,
    });
  }

  /** Also asked about publishing and code links, which use the same calls. */
  failure(e: unknown): ToolFailure | null {
    if (!(e instanceof GitHubError)) return null;
    return gitHubToolFailure(e);
  }

  /** An issue's number, as 12 or #12. */
  ticketId(typed: string) {
    return /^#?([1-9]\d{0,9})$/.exec(typed.trim())?.[1] ?? null;
  }

  plainText(value: unknown) {
    return typeof value === 'string' ? issueText(value) : '';
  }

  site(settings: unknown) {
    return (settings as Partial<GitHubIssuesSettings> | null)?.site ?? null;
  }

  projectUrl(settings: unknown, project: { name: string }) {
    const site = this.site(settings);
    return site && `${new URL(site).origin}/${project.name}/issues`;
  }
}

/** Long enough for a new issue to be in the repository's own list. */
const LOOK_AGAIN_SECONDS = 60;

function gitHubToolFailure(e: GitHubError): ToolFailure {
  if (e.code === 'GITHUB_ANSWER_LOST') return { code: e.code, message: e.message, retryable: true, retryAfterSeconds: LOOK_AGAIN_SECONDS, holdItem: true };
  const retryable = e.code === 'GITHUB_BUSY' || e.code === 'GITHUB_UNREACHABLE' || (e.code === 'GITHUB_ERROR' && (e.status === undefined || e.status >= 500));
  return { code: e.code === 'GITHUB_ERROR' && !retryable ? 'GITHUB_REJECTED' : e.code, message: e.message, retryable, ...(e.retryAfterSeconds ? { retryAfterSeconds: e.retryAfterSeconds } : {}) };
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
