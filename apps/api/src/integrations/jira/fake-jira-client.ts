import { JiraError, type JiraApi, type JiraProject, type JiraSite, type JiraTarget, type JiraTokens } from './jira-client.js';
import type { JiraField, JiraIssueType } from './model.js';

interface FakeProject extends JiraProject {
  types: (JiraIssueType & { fields: JiraField[] })[];
}

const field = (id: string, name: string, more: Partial<JiraField> = {}): JiraField => ({ id, name, required: false, hasDefault: false, type: 'string', custom: null, allowed: [], ...more });
const COMMON = [
  field('project', 'Project', { required: true }),
  field('issuetype', 'Issue Type', { required: true }),
  field('summary', 'Summary', { required: true }),
  field('reporter', 'Reporter', { required: true }),
  field('description', 'Description'),
  field('labels', 'Labels'),
  field('parent', 'Parent'),
  field('priority', 'Priority'),
  field('assignee', 'Assignee'),
  field('customfield_10020', 'Sprint', { type: 'array', custom: 'com.pyxis.greenhopper.jira:gh-sprint' }),
];
const POINTS = field('customfield_10016', 'Story point estimate', { type: 'number', custom: 'com.pyxis.greenhopper.jira:jsw-story-points' });
const type = (id: string, name: string, level: number, more: JiraField[] = []) => ({ id, name, level, fields: [...COMMON, ...more] });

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

/** A stand-in for Jira Cloud, for local development and tests: approving comes straight back. */
export class FakeJiraClient implements JiraApi {
  /** The sites an approval covers, by the code Atlassian would give. */
  readonly approvals = new Map<string, JiraSite[]>([['fake-code', [DEMO_SITE]]]);
  readonly projectsOf = new Map<string, FakeProject[]>();
  /** What the next call answers with instead. */
  failNext: JiraError | null = null;
  isConfigured = true;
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

  private at(target: JiraTarget) {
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
