import { REMOVED_TAG, type SendDefect, type SendItem, type SendTask, type Ticket, type ToolSession } from '../project-tools/connector.js';
import type { MappedField, TypeMapping } from '../project-tools/mapping.js';
import { footer, gitHubLabel, issueBody, issueTitle, marksOf, plain } from './content.js';
import { GitHubError, type GitHubClient, type GitHubIssue } from './github-client.js';
import { asLabel, KIND_LABELS, labelOf } from './issue-kinds.js';
import { wordsOf } from '../../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../../i18n/languages.js';

const WORDS: ByLanguage<Record<'component' | 'estimate' | 'hours' | 'plan' | 'case' | 'severity' | 'build' | 'environment' | 'run', string>> = {
  en: { component: 'Component', estimate: 'Estimate', hours: 'hours', plan: 'From development plan {{code}}, approved version {{version}}', case: 'Test case', severity: 'Severity', build: 'Build', environment: 'Environment', run: 'From QA validation {{code}}' },
  fr: { component: 'Composant', estimate: 'Estimation', hours: 'heures', plan: 'Issu du plan de développement {{code}}, version approuvée {{version}}', case: 'Cas de test', severity: 'Gravité', build: 'Build', environment: 'Environnement', run: 'Issu de la validation QA {{code}}' },
  ...wordsOf((w) => w.ticket),
};

/** What an issue should be; the rest of it is left as it is. */
interface Wanted {
  type: string;
  title: string;
  body: string;
  labels: string[];
  parentId: string | null;
  /** Labels of the platform to take off. */
  without?: string[];
  reopen?: boolean;
}

export interface IssuesPlace {
  installationId: number;
  /** The organisation, which the boards belong to. */
  account: string;
  repo: string;
  /** A repository's page on GitHub starts here. */
  webUrl: string;
  board: number | null;
}

/** One visit to a company's repository: issues, sub-issues, labels and the project board (F20.2). */
export class GitHubIssuesSession implements ToolSession {
  private types: Promise<{ name: string }[]> | undefined;

  constructor(
    private readonly github: GitHubClient,
    private readonly at: IssuesPlace,
  ) {}

  url(id: string) {
    return `${this.at.webUrl}/${this.at.repo}/issues/${id}`;
  }

  async type(name: string) {
    const label = labelOf(name);
    if (label) return KIND_LABELS.includes(label) ? name : null;
    this.types ??= this.github.issueTypes(this.at.installationId, this.at.repo);
    return (await this.types).find((t) => t.name.toLowerCase() === name.toLowerCase())?.name ?? null;
  }

  async read(ids: string[], mappingOf?: (id: string) => TypeMapping) {
    const issues = await this.github.issues(this.at.installationId, this.at.repo, ids.map(Number), { board: this.at.board !== null });
    return issues.map((i) => this.ticket(i, mappingOf?.(String(i.number))));
  }

  async find(label: string) {
    const found = (await this.github.issuesWith(this.at.installationId, this.at.repo, label)).filter((i) => marksOf(i.body).includes(label));
    return found.length ? String(Math.min(...found.map((i) => i.number))) : null;
  }

  /** US-2003: an approved item, under its parent and on the board. */
  async sendItem(input: SendItem) {
    const { item, mapping } = input;
    const wanted = {
      type: mapping.type,
      title: issueTitle(item.title),
      body: issueBody(item, input.link),
      labels: [...(input.parentLabel ? [input.parentLabel] : []), ...item.tags],
      parentId: input.parentId,
    };
    const { ticket, skipped } = await this.send(input.ticketId, wanted, mapping);
    return { ticket, sent: { title: wanted.title, description: wanted.body }, skipped };
  }

  /** US-2004: a plan's task, under its story. */
  async sendTask(input: SendTask) {
    const { task, plan } = input;
    const w = inLanguage(WORDS, input.language);
    const facts: [string, string | null][] = [
      [w.component, task.component],
      [w.estimate, task.estimate === null ? null : `${task.estimate} ${w.hours}`],
    ];
    return this.sendPart(input, `${task.key} ${task.task}`, facts, w.plan.replace('{{code}}', plan.code).replace('{{version}}', String(plan.version)), input.wasRemoved);
  }

  /** US-2004: a QA defect, under its story. */
  async sendDefect(input: SendDefect) {
    const { defect, run } = input;
    const w = inLanguage(WORDS, input.language);
    const facts: [string, string | null][] = [
      [w.case, defect.caseKey],
      [w.severity, defect.severity],
      [w.build, run.build],
      [w.environment, run.environment],
    ];
    return this.sendPart(input, `${defect.key} ${defect.title}`, facts, w.run.replace('{{code}}', run.code));
  }

  /** Every repository can close an issue as "not planned". */
  async markRemoved(id: string, _type: string, how: 'state_or_tag' | 'tag') {
    const [issue] = await this.issues([id]);
    // Deleted on GitHub already: nothing left to mark.
    if (!issue) return 'tag' as const;
    if (how === 'state_or_tag') {
      if (issue.open) await this.github.updateIssue(this.at.installationId, this.at.repo, issue.number, { state: 'closed', stateReason: 'not_planned' });
      return 'state' as const;
    }
    if (!issue.labels.includes(REMOVED_TAG)) await this.github.addLabels(this.at.installationId, this.at.repo, issue.number, [REMOVED_TAG]);
    return 'tag' as const;
  }

  async addLabel(ids: string[], name: string) {
    const label = gitHubLabel(name);
    const counts = { added: 0, upToDate: 0 };
    for (const issue of await this.issues(ids)) {
      if (has(issue, label)) {
        counts.upToDate++;
        continue;
      }
      await this.github.addLabels(this.at.installationId, this.at.repo, issue.number, [label]);
      counts.added++;
    }
    return counts;
  }

  private async sendPart(input: SendTask | SendDefect, title: string, facts: [string, string | null][], from: string, reopen = false) {
    const lines = facts.flatMap(([name, value]) => (value ? [`**${name}**: ${plain(value)}`] : []));
    const body = [...(lines.length ? [lines.join('\n')] : []), footer(from, input.link, input.label)].join('\n\n');
    // Back in the plan or the run: the removed mark goes.
    const { ticket } = await this.send(input.ticketId, { type: input.type, title: issueTitle(title), body, labels: [], parentId: input.parentId, without: [REMOVED_TAG], reopen });
    return ticket;
  }

  private async send(ticketId: string | null, wanted: Wanted, mapping?: TypeMapping) {
    const { installationId, repo, account, board } = this.at;
    const kind = labelOf(wanted.type);
    const labels = [...new Set([...(kind ? [kind] : []), ...wanted.labels].map(gitHubLabel).filter(Boolean))];
    const text = { title: wanted.title, body: wanted.body, ...(kind ? {} : { type: wanted.type }) };

    let issue: Pick<GitHubIssue, 'id' | 'number' | 'parent' | 'boards'>;
    if (ticketId) {
      const now = await this.one(ticketId);
      await this.github.updateIssue(installationId, repo, now.number, { ...text, ...(wanted.reopen && !now.open ? { state: 'open', stateReason: 'reopened' } : {}) });
      const missing = labels.filter((l) => !has(now, l));
      if (missing.length) await this.github.addLabels(installationId, repo, now.number, missing);
      for (const l of wanted.without ?? []) if (now.labels.includes(l)) await this.github.removeLabel(installationId, repo, now.number, l);
      issue = now;
    } else {
      issue = { ...(await this.create({ ...text, labels })), parent: null, boards: [] };
    }

    if (wanted.parentId && issue.parent !== Number(wanted.parentId)) await this.github.setParent(installationId, repo, Number(wanted.parentId), issue.id);
    const skipped: string[] = [];
    if (board !== null && !issue.boards.some((b) => b.number === board)) {
      try {
        await this.github.addToBoard(installationId, account, board, issue.id);
      } catch (e) {
        // US-2005: without a board (closed, deleted, or no longer allowed) the issue still counts.
        if (!(e instanceof GitHubError && (e.code === 'GITHUB_NO_ACCESS' || e.code === 'GITHUB_NOT_FOUND'))) throw e;
        skipped.push('board');
      }
    }
    return { ticket: this.ticket(await this.one(String(issue.number)), mapping), skipped };
  }

  private async create(input: { title: string; body: string; labels: string[]; type?: string }) {
    try {
      return await this.github.createIssue(this.at.installationId, this.at.repo, input);
    } catch (e) {
      const unclear = e instanceof GitHubError && (e.code === 'GITHUB_UNREACHABLE' || (e.code === 'GITHUB_ERROR' && (e.status === undefined || e.status >= 500)));
      if (unclear) throw new GitHubError('GITHUB_ANSWER_LOST', `GitHub gave no clear answer while an issue was being made: ${e.message}`);
      throw e;
    }
  }

  private issues(ids: string[]) {
    return this.github.issues(this.at.installationId, this.at.repo, ids.map(Number), { board: this.at.board !== null });
  }

  private async one(id: string) {
    const [issue] = await this.issues([id]);
    if (!issue) throw new GitHubError('GITHUB_NOT_FOUND', `Issue #${id} is no longer in ${this.at.repo}.`, 404);
    return issue;
  }

  private ticket(i: GitHubIssue, mapping?: TypeMapping): Ticket {
    const values: Partial<Record<MappedField, unknown>> = { title: i.title, description: i.body };
    const status = i.boards.find((b) => b.number === this.at.board)?.status;
    const mapped = mapping?.type && labelOf(mapping.type);
    const label = KIND_LABELS.find((k) => has(i, k));
    return {
      id: String(i.number),
      // GitHub counts no revisions: the time of the last change stands for it.
      rev: i.updatedAt.getTime(),
      // An issue nobody has marked as anything may still become what the mapping says.
      type: (mapped && has(i, mapped) ? mapping.type : null) ?? i.type ?? (label ? asLabel(label) : (mapping?.type ?? '')),
      project: String(i.repositoryId),
      changedAt: i.updatedAt,
      changedBy: i.changedBy,
      board: {
        // A closed issue is finished, wherever its card was left.
        state: i.open ? (status ?? 'Open') : 'Closed',
        done: !i.open,
        sprint: null,
        assignee: i.assignees.join(', ') || null,
        effort: null,
        remainingWork: null,
      },
      values,
    };
  }
}

/** GitHub's labels are the same whatever their capitals. */
const has = (issue: GitHubIssue, label: string) => issue.labels.some((l) => l.toLowerCase() === label.toLowerCase());
