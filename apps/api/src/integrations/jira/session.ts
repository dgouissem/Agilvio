import { REMOVED_TAG, type SendDefect, type SendItem, type SendTask, type Ticket, type ToolSession } from '../project-tools/connector.js';
import { PLATFORM_FIELDS, toolPriority, type MappedField, type TypeMapping } from '../project-tools/mapping.js';
import { jiraContent, jiraLabel } from './content.js';
import { doc, EM, inline, linkTo, paragraph, STRONG, type AdfDoc, type AdfNode } from './adf.js';
import { JiraError, type JiraApi, type JiraIssue, type JiraIssueInput, type JiraTarget } from './jira-client.js';
import type { JiraField, JiraIssueType } from './model.js';
import { wordsOf } from '../../i18n/documents/index.js';
import { inLanguage, type ByLanguage } from '../../i18n/languages.js';

const WORDS: ByLanguage<Record<'component' | 'estimate' | 'hours' | 'plan' | 'case' | 'severity' | 'build' | 'environment' | 'run', string>> = {
  en: { component: 'Component', estimate: 'Estimate', hours: 'hours', plan: 'From development plan {{code}}, approved version {{version}}', case: 'Test case', severity: 'Severity', build: 'Build', environment: 'Environment', run: 'From QA validation {{code}}' },
  fr: { component: 'Composant', estimate: 'Estimation', hours: 'heures', plan: 'Issu du plan de développement {{code}}, version approuvée {{version}}', case: 'Cas de test', severity: 'Gravité', build: 'Build', environment: 'Environnement', run: 'Issu de la validation QA {{code}}' },
  ...wordsOf((w) => w.ticket),
};

/** The sprint an issue is in now: the active one, else the next, else the last one it was in. */
function sprintName(value: unknown): string | null {
  const all = (Array.isArray(value) ? value : []) as { name?: string; state?: string }[];
  return (all.find((s) => s?.state === 'active') ?? all.find((s) => s?.state === 'future') ?? all.at(-1))?.name ?? null;
}

const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One visit to a company's Jira project: issues, labels, parents and links. */
export class JiraSession implements ToolSession {
  private types: Promise<JiraIssueType[]> | undefined;
  private readonly fieldsByType = new Map<string, Promise<JiraField[]>>();

  constructor(
    private readonly run: <T>(call: (client: JiraApi, target: JiraTarget) => Promise<T>, purpose?: 'read') => Promise<T>,
    private readonly siteUrl: string,
    private readonly projectId: string,
  ) {}

  url(id: string) {
    return `${this.siteUrl}/browse/${id}`;
  }

  async type(name: string) {
    return (await this.typeNamed(name))?.name ?? null;
  }

  async read(ids: string[], mappingOf?: (id: string) => TypeMapping) {
    const mappings = ids.map((id) => mappingOf?.(id));
    const custom = [...new Set(mappings.flatMap((m) => (m ? [m.fields.sprint, m.fields.effort] : [])).filter((f): f is string => Boolean(f)))];
    const { issues, failed } = await this.run((client, target) => client.issues(target, ids, custom));
    // Not the same as gone: a ticket is only called missing when Jira says so.
    if (failed.length) throw new JiraError('JIRA_ERROR', `Jira could not give ${failed.length} issue(s) right now.`);
    const asked = await this.askedAs(ids, issues, custom);
    return issues.map((i) => {
      const id = asked.get(i.key) ?? i.key;
      return { ...this.ticket(i, mappingOf?.(id)), ...(id === i.key ? {} : { foundAs: id }) };
    });
  }

  /** The first call of a read-back: it waits when little of the hourly allowance is left (US-1911). */
  async changedSince(since: Date | null) {
    const minutes = since && Math.max(1, (Date.now() - since.getTime()) / 60_000);
    const list = await this.run(async (client, target) => (minutes ? client.changed(target, this.projectId, minutes) : null), 'read');
    return list && new Map(list.map((i) => [i.key, i.updated.getTime()]));
  }

  /** Jira answers with the new key of an issue that was moved, or whose project got another key. */
  private async askedAs(ids: string[], issues: JiraIssue[], custom: string[]) {
    const asked = new Set(ids);
    const got = new Set(issues.map((i) => i.key));
    const renamed = issues.filter((i) => !asked.has(i.key));
    const lost = renamed.length ? ids.filter((id) => !got.has(id)) : [];
    const names = new Map<string, string>();
    if (renamed.length === 1 && lost.length === 1) return names.set(renamed[0]!.key, lost[0]!);
    // Which is which: asked one by one, once, because the new key is kept.
    for (const id of lost) {
      const [issue] = (await this.run((client, target) => client.issues(target, [id], custom))).issues;
      if (issue) names.set(issue.key, id);
    }
    return names;
  }

  /** Jira's search shows a new issue only after a while: see JIRA_ANSWER_LOST. */
  async find(label: string) {
    return (await this.run((client, target) => client.findByLabel(target, this.projectId, label)))[0] ?? null;
  }

  async sendItem(input: SendItem) {
    const { item, mapping, priorities, ticketId } = input;
    const content = jiraContent(item, input.link, input.parentLabel ?? undefined);
    const can = await this.fieldsOf(mapping.type);
    const priority = content.priority === null || !mapping.fields.priority ? null : toolPriority(priorities, content.priority);
    const sendsPriority = priority !== null && can('priority');
    const issue: JiraIssueInput = {
      summary: content.summary,
      description: content.description,
      labels: content.labels,
      ...(input.parentId ? { parentId: input.parentId } : {}),
      ...(sendsPriority ? { extra: { priority: { id: priority } } } : {}),
    };
    const key = ticketId ?? (await this.create(mapping.type, issue));
    if (ticketId) await this.run((client, target) => client.updateIssue(target, ticketId, issue));
    return {
      ticket: await this.one(key, mapping),
      sent: { title: content.summary, description: content.description, ...(sendsPriority ? { priority } : {}) },
      skipped: priority !== null && !sendsPriority ? ['priority'] : [],
    };
  }

  /** US-1906: a plan's task, under its story. */
  async sendTask(input: SendTask) {
    const { task, plan } = input;
    const w = inLanguage(WORDS, input.language);
    const estimate = task.estimate !== null && !input.ticketId && (await this.fieldsOf(input.type))('timetracking') ? { extra: { timetracking: { originalEstimate: `${task.estimate}h` } } } : {};
    return this.sendPart(input, {
      summary: `${task.key} ${task.task}`,
      description: this.text(
        [
          [w.component, task.component],
          [w.estimate, task.estimate === null ? null : `${task.estimate} ${w.hours}`],
        ],
        w.plan.replace('{{code}}', plan.code).replace('{{version}}', String(plan.version)),
        input.link,
      ),
      labels: [input.label, plan.code],
      // From then on Jira is in charge of the remaining time.
      ...estimate,
    });
  }

  /** US-1907: a QA defect, linked to its story. */
  async sendDefect(input: SendDefect) {
    const { defect, run } = input;
    const w = inLanguage(WORDS, input.language);
    return this.sendPart(input, {
      summary: `${defect.key} ${defect.title}`,
      description: this.text(
        [
          [w.case, defect.caseKey],
          [w.severity, defect.severity],
          [w.build, run.build],
          [w.environment, run.environment],
        ],
        w.run.replace('{{code}}', run.code),
        input.link,
      ),
      labels: [input.label, run.code],
    });
  }

  /** Jira has no removed state that is the same everywhere, so a label says it. */
  async markRemoved(id: string) {
    const [issue] = await this.issues([id]);
    if (issue && !issue.labels.includes(REMOVED_TAG)) await this.run((client, target) => client.addLabel(target, id, REMOVED_TAG));
    return 'tag' as const;
  }

  async addLabel(ids: string[], name: string) {
    const label = jiraLabel(name);
    const counts = { added: 0, upToDate: 0 };
    for (const issue of await this.issues(ids)) {
      if (issue.labels.includes(label)) {
        counts.upToDate++;
        continue;
      }
      await this.run((client, target) => client.addLabel(target, issue.key, label));
      counts.added++;
    }
    return counts;
  }

  private async sendPart(input: SendTask | SendDefect, issue: JiraIssueInput) {
    const [parent] = await this.issues([input.parentId]);
    if (!parent) throw new JiraError('JIRA_NOT_FOUND', `${input.parentId} is no longer in Jira.`, 404);
    // Only the type one level up can be the parent; a bug beside its story is linked to it instead.
    const level = async (find: (t: JiraIssueType) => boolean) => (await this.allTypes()).find(find)?.level;
    const [mine, above] = [await level((t) => t.name === input.type), await level((t) => t.id === parent.issueTypeId)];
    const under = mine !== undefined && above === mine + 1;
    const full: JiraIssueInput = { ...issue, summary: issue.summary.replace(/\s+/g, ' ').slice(0, 255), labels: issue.labels.map(jiraLabel), ...(under ? { parentId: parent.key } : {}) };
    const { ticketId } = input;
    const key = ticketId ?? (await this.create(input.type, full));
    // Back in the plan or the run: the removed mark goes.
    if (ticketId) await this.run((client, target) => client.updateIssue(target, ticketId, { ...full, removeLabels: [REMOVED_TAG] }));
    const [now] = await this.issues([key]);
    if (!under && !now?.linkedTo.includes(parent.key)) await this.run((client, target) => client.relate(target, key, parent.key));
    return this.one(key);
  }

  private text(facts: [string, string | null][], footer: string, link: string): AdfDoc {
    const lines: AdfNode[] = facts.flatMap(([label, value]) => (value ? [paragraph([...inline(label, [STRONG]), ...inline(`: ${value}`)])] : []));
    return doc([...lines, paragraph(inline(footer, [EM, linkTo(link)]))]);
  }

  private async create(typeName: string, input: JiraIssueInput) {
    const type = (await this.typeNamed(typeName))!;
    try {
      return (await this.run((client, target) => client.createIssue(target, this.projectId, type.id, input))).key;
    } catch (e) {
      const unknown = e instanceof JiraError && (e.code === 'JIRA_UNREACHABLE' || (e.code === 'JIRA_ERROR' && (e.status === undefined || e.status >= 500)));
      if (unknown) throw new JiraError('JIRA_ANSWER_LOST', `Jira gave no clear answer while an issue was being made: ${e.message}`);
      throw e;
    }
  }

  private async one(key: string, mapping?: TypeMapping) {
    const [ticket] = await this.read([key], mapping && (() => mapping));
    if (!ticket) throw new JiraError('JIRA_NOT_FOUND', `${key} is no longer in Jira.`, 404);
    return ticket;
  }

  private async issues(keys: string[]) {
    const { issues, failed } = await this.run((client, target) => client.issues(target, keys));
    if (failed.length) throw new JiraError('JIRA_ERROR', `Jira could not give ${failed.length} issue(s) right now.`);
    return issues;
  }

  private ticket(i: JiraIssue, mapping?: TypeMapping): Ticket {
    const values: Partial<Record<MappedField, unknown>> = { title: i.summary, description: i.description, priority: i.priorityId };
    return {
      id: i.key,
      // Jira counts no revisions: the time of the last change stands for it.
      rev: i.updated?.getTime() ?? 0,
      type: i.type ?? '',
      project: i.projectId ?? '',
      changedAt: i.updated,
      changedBy: i.changedBy,
      board: {
        state: i.status,
        // A company names its statuses as it likes; Jira's own grouping says which are finished.
        done: i.statusCategory ? i.statusCategory === 'done' : null,
        sprint: mapping?.fields.sprint ? sprintName(i.custom[mapping.fields.sprint]) : null,
        assignee: i.assignee,
        effort: mapping?.fields.effort ? number(i.custom[mapping.fields.effort]) : null,
        remainingWork: i.remainingEstimate === null ? null : Math.round((i.remainingEstimate / 3600) * 100) / 100,
      },
      values: Object.fromEntries(PLATFORM_FIELDS.filter((f) => f in values && (!mapping || mapping.fields[f])).map((f) => [f, values[f]])),
    };
  }

  private allTypes() {
    this.types ??= this.run((client, target) => client.issueTypes(target, this.projectId));
    return this.types;
  }

  private async typeNamed(name: string) {
    return (await this.allTypes()).find((t) => t.name.toLowerCase() === name.toLowerCase());
  }

  private async fieldsOf(typeName: string) {
    const { id } = (await this.typeNamed(typeName))!;
    if (!this.fieldsByType.has(id)) this.fieldsByType.set(id, this.run((client, target) => client.fields(target, this.projectId, id)));
    const has = new Set((await this.fieldsByType.get(id)!).map((f) => f.id));
    return (field: string) => has.has(field);
  }
}
