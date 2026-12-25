import { JiraError, type JiraApi, type JiraIssue, type JiraIssueInput, type JiraProject, type JiraSite, type JiraTarget, type JiraTokens } from './jira-client.js';
import type { JiraField, JiraIssueType } from './model.js';

export interface FakeProject extends JiraProject {
  types: (JiraIssueType & { fields: JiraField[] })[];
}

export const field = (id: string, name: string, more: Partial<JiraField> = {}): JiraField => ({ id, name, required: false, hasDefault: false, type: 'string', custom: null, allowed: [], ...more });
const COMMON = [
  field('project', 'Project', { required: true }),
  field('issuetype', 'Issue Type', { required: true }),
  field('summary', 'Summary', { required: true }),
  field('reporter', 'Reporter', { required: true }),
  field('description', 'Description'),
  field('labels', 'Labels'),
  field('parent', 'Parent'),
  field('priority', 'Priority'),
  field('timetracking', 'Time tracking'),
  field('assignee', 'Assignee'),
  field('customfield_10020', 'Sprint', { type: 'array', custom: 'com.pyxis.greenhopper.jira:gh-sprint' }),
];
const POINTS = field('customfield_10016', 'Story point estimate', { type: 'number', custom: 'com.pyxis.greenhopper.jira:jsw-story-points' });
export const type = (id: string, name: string, level: number, more: JiraField[] = []) => ({ id, name, level, fields: [...COMMON, ...more] });

const projects = (): FakeProject[] => [
  {
    id: '10000',
    key: 'MOB',
    name: 'Mobile Banking',
    types: [type('10001', 'Epic', 1), type('10002', 'Story', 0, [POINTS]), type('10003', 'Task', 0, [POINTS]), type('10004', 'Bug', 0), type('10005', 'Sub-task', -1)],
  },
  {
    // A company that added a level above Epic, and insists on a field for its Epics.
    id: '10100',
    key: 'PAY',
    name: 'Payments',
    types: [
      type('10006', 'Initiative', 2),
      type('10001', 'Epic', 1, [field('customfield_10050', 'Business unit', { required: true, allowed: [{ id: '1', name: 'Retail' }] })]),
      type('10002', 'Story', 0, [POINTS]),
      type('10004', 'Bug', 0),
      type('10005', 'Sub-task', -1),
    ],
  },
];

export const DEMO_SITE: JiraSite = { id: '11111111-aaaa-4bbb-8ccc-000000000001', name: 'acme-bank', url: 'https://acme-bank.atlassian.net' };

/** An issue as the stand-in holds it. */
export interface FakeIssue extends JiraIssue {
  siteId: string;
  parentKey: string | null;
}

/** A stand-in for Jira Cloud, for local development and tests: approving comes straight back. */
export class FakeJiraClient implements JiraApi {
  /** The sites an approval covers, by the code Atlassian would give. */
  readonly approvals = new Map<string, JiraSite[]>([['fake-code', [DEMO_SITE]]]);
  readonly projectsOf = new Map<string, FakeProject[]>();
  /** What the next call answers with instead. */
  failNext: JiraError | null = null;
  /** What the next calls that write answer with instead; "lost": the change is made, but the answer never arrives. */
  readonly failWrites: (JiraError | 'lost')[] = [];
  readonly stored: FakeIssue[] = [];
  /** Jira's search has not seen these new issues yet. */
  readonly unseen = new Set<string>();
  /** Every call is told to wait, as over the hourly allowance. */
  throttled: JiraError | null = null;
  nearLimit = false;
  /** Issue keys read, in order, to see that no more are read than needed. */
  readonly readKeys: string[] = [];
  /** Old keys of issues that were moved. */
  private readonly movedTo = new Map<string, string>();
  isConfigured = true;
  private clock = 0;
  private count = 0;
  private readonly refreshTokens = new Map<string, JiraSite[]>();
  private readonly accessTokens = new Map<string, JiraSite[]>();

  configured() {
    return this.isConfigured;
  }

  authorizeUrl(state: string, redirectUri: string) {
    return `${redirectUri}?${new URLSearchParams({ code: 'fake-code', state })}`;
  }

  async exchangeCode(code: string) {
    const sites = this.approvals.get(code);
    if (!sites) throw new JiraError('JIRA_SIGN_IN_FAILED', 'Atlassian did not accept the sign-in.', 403);
    return this.issue(sites);
  }

  async refresh(refreshToken: string) {
    this.mayFail();
    let sites = this.refreshTokens.get(refreshToken);
    // Development: the server restarted, and the stand-in forgot the keys it gave.
    if (!sites && refreshToken.startsWith('fake-refresh-') && !this.withdrawn) sites = [DEMO_SITE];
    if (!sites) throw new JiraError('JIRA_APPROVAL_NEEDED', 'The Jira connection has to be approved again.', 403);
    this.refreshTokens.delete(refreshToken);
    return this.issue(sites);
  }

  /** The company took its approval back: no key works any more. */
  withdraw() {
    this.withdrawn = true;
    this.refreshTokens.clear();
    this.accessTokens.clear();
  }
  private withdrawn = false;

  /** Access tokens run out; the refresh tokens still work. */
  expireAccess() {
    this.accessTokens.clear();
  }

  async sites(accessToken: string) {
    return this.signedIn(accessToken);
  }

  async projects(target: JiraTarget) {
    return this.at(target).map(({ id, key, name }) => ({ id, key, name }));
  }

  async issueTypes(target: JiraTarget, projectId: string) {
    return this.project(target, projectId).types.map(({ id, name, level }) => ({ id, name, level }));
  }

  async fields(target: JiraTarget, projectId: string, issueTypeId: string) {
    return this.project(target, projectId).types.find((t) => t.id === issueTypeId)!.fields;
  }

  async priorities(target: JiraTarget, projectId: string) {
    this.project(target, projectId);
    return ['Highest', 'High', 'Medium', 'Low', 'Lowest'].map((name, i) => ({ id: String(i + 1), name }));
  }

  async createIssue(target: JiraTarget, projectId: string, issueTypeId: string, input: JiraIssueInput) {
    const project = this.project(target, projectId);
    const t = project.types.find((x) => x.id === issueTypeId)!;
    const lost = this.writing();
    const number = this.stored.filter((i) => i.siteId === target.siteId).length + 1;
    const issue: FakeIssue = {
      siteId: target.siteId,
      id: String(20000 + this.stored.length),
      key: `${project.key}-${number}`,
      summary: '',
      description: null,
      labels: [],
      issueTypeId,
      type: t.name,
      projectId,
      parentId: null,
      parentKey: null,
      priorityId: '3',
      linkedTo: [],
      status: 'To Do',
      statusCategory: 'new',
      assignee: null,
      updated: null,
      changedBy: null,
      remainingEstimate: null,
      custom: {},
    };
    if (t.level < 0 && !input.parentId) throw new JiraError('JIRA_REJECTED', 'Jira answered 400. parent: a sub-task needs one.', 400);
    this.write(issue, input);
    const estimate = (input.extra?.timetracking as { originalEstimate?: string } | undefined)?.originalEstimate;
    if (estimate) issue.remainingEstimate = Number.parseFloat(estimate) * 3600;
    this.stored.push(issue);
    if (lost) throw new JiraError('JIRA_UNREACHABLE', 'Jira could not be reached.');
    return { id: issue.id, key: issue.key };
  }

  async updateIssue(target: JiraTarget, issueId: string, input: JiraIssueInput) {
    const issue = this.stand(target, issueId);
    const lost = this.writing();
    this.write(issue, input);
    if (lost) throw new JiraError('JIRA_UNREACHABLE', 'Jira could not be reached.');
  }

  async addLabel(target: JiraTarget, issueId: string, label: string) {
    const issue = this.stand(target, issueId);
    this.writing();
    issue.labels = [...new Set([...issue.labels, label])];
    this.touch(issue, 'Delivery Platform');
  }

  async relate(target: JiraTarget, from: string, to: string) {
    const [a, b] = [this.stand(target, from), this.stand(target, to)];
    this.writing();
    a.linkedTo.push(b.key);
    b.linkedTo.push(a.key);
    this.touch(a, 'Delivery Platform');
    return true;
  }

  async issues(target: JiraTarget, ids: string[], custom: string[] = []) {
    const now = ids.map((id) => this.movedTo.get(id) ?? id);
    const mine = this.stored.filter((i) => i.siteId === target.siteId && (now.includes(i.key) || now.includes(i.id)));
    this.at(target, mine.length);
    this.readKeys.push(...mine.map((i) => i.key));
    return { issues: mine.map((i) => ({ ...structuredClone(i), custom: Object.fromEntries(custom.map((f) => [f, i.custom[f] ?? null])) })), failed: [] };
  }

  async findByLabel(target: JiraTarget, projectId: string, label: string) {
    this.at(target);
    return this.stored.filter((i) => i.siteId === target.siteId && i.projectId === projectId && i.labels.includes(label) && !this.unseen.has(i.key)).map((i) => i.key);
  }

  async changed(target: JiraTarget, projectId: string, minutes: number) {
    this.at(target);
    const from = Date.now() - minutes * 60_000;
    return this.stored.filter((i) => i.siteId === target.siteId && i.projectId === projectId && i.updated!.getTime() >= from).map((i) => ({ key: i.key, updated: i.updated! }));
  }

  /** The issue gets another key, as when its project's key is changed; Jira still knows the old one. */
  rename(siteId: string, key: string, newKey: string) {
    this.stored.find((i) => i.siteId === siteId && i.key === key)!.key = newKey;
    this.movedTo.set(key, newKey);
  }

  /** A person changes an issue in Jira. */
  edit(siteId: string, key: string, change: Partial<JiraIssue>, by = 'Dana Developer') {
    const issue = this.stored.find((i) => i.siteId === siteId && i.key === key)!;
    Object.assign(issue, change);
    this.touch(issue, by);
  }

  private write(issue: FakeIssue, input: JiraIssueInput) {
    const priority = input.extra?.priority as { id: string } | undefined;
    issue.summary = input.summary;
    issue.description = structuredClone(input.description);
    issue.labels = [...new Set([...issue.labels, ...input.labels])].filter((l) => !input.removeLabels?.includes(l));
    if (priority) issue.priorityId = priority.id;
    if (input.parentId) {
      const parent = this.stored.find((i) => i.siteId === issue.siteId && i.key === input.parentId);
      const level = (i: FakeIssue) => this.projectsOf.get(i.siteId)!.find((p) => p.id === i.projectId)!.types.find((t) => t.id === i.issueTypeId)!.level;
      if (!parent || level(parent) !== level(issue) + 1) throw new JiraError('JIRA_REJECTED', 'Jira answered 400. parent: not on the right level.', 400);
      issue.parentId = parent.id;
      issue.parentKey = parent.key;
    }
    this.touch(issue, 'Delivery Platform');
  }

  private touch(issue: FakeIssue, by: string) {
    this.clock = Math.max(Date.now(), this.clock + 1);
    issue.updated = new Date(this.clock);
    issue.changedBy = by;
  }

  private stand(target: JiraTarget, idOrKey: string) {
    this.at(target);
    const issue = this.stored.find((i) => i.siteId === target.siteId && (i.key === idOrKey || i.id === idOrKey));
    if (!issue) throw new JiraError('JIRA_NOT_FOUND', 'Not found in Jira.', 404);
    return issue;
  }

  private writing() {
    const next = this.failWrites.shift();
    if (next instanceof JiraError) throw next;
    return next === 'lost';
  }

  private issue(sites: JiraSite[]): JiraTokens {
    const n = ++this.count;
    this.refreshTokens.set(`fake-refresh-${n}`, sites);
    this.accessTokens.set(`fake-access-${n}`, sites);
    return { accessToken: `fake-access-${n}`, refreshToken: `fake-refresh-${n}`, expiresInSeconds: 3600 };
  }

  private signedIn(accessToken: string) {
    this.mayFail();
    const sites = this.accessTokens.get(accessToken);
    if (!sites) throw new JiraError('JIRA_SIGN_IN_FAILED', 'Jira did not accept the sign-in.', 401);
    return sites;
  }

  private at(target: JiraTarget, read = 0) {
    if (this.throttled) {
      target.meter?.({ status: 429, points: 1, nearLimit: true, retryAfterSeconds: this.throttled.retryAfterSeconds, reason: 'jira-quota-tenant-based' });
      throw this.throttled;
    }
    target.meter?.({ status: 200, points: 1 + read, nearLimit: this.nearLimit });
    if (!this.signedIn(target.accessToken).some((s) => s.id === target.siteId)) throw new JiraError('JIRA_NOT_FOUND', 'Not found in Jira.', 404);
    if (!this.projectsOf.has(target.siteId)) this.projectsOf.set(target.siteId, projects());
    return this.projectsOf.get(target.siteId)!;
  }

  private project(target: JiraTarget, id: string) {
    const found = this.at(target).find((p) => p.id === id);
    if (!found) throw new JiraError('JIRA_NOT_FOUND', 'Not found in Jira.', 404);
    return found;
  }

  private mayFail() {
    const e = this.failNext;
    this.failNext = null;
    if (e) throw e;
  }
}
