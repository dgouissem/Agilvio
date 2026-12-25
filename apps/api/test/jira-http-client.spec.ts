/**
 * Epic 19: the Jira Cloud calls, checked against a local stand-in server:
 * the approval, renewing keys, address and body of each call, and what a
 * refusal turns into.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { doc, inline, paragraph } from '../src/integrations/jira/adf.js';
import { JiraClient, JiraError } from '../src/integrations/jira/jira-client.js';
import { suggestedTypes, unfilledRequired } from '../src/integrations/jira/model.js';

type Seen = { method: string; url: string; auth?: string; body: any };
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
let seen: Seen[] = [];
let reply: (req: Seen) => Reply = () => ({ status: 200, body: {} });
let server: Server;
let client: JiraClient;

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const text = await read(req);
    const s: Seen = { method: req.method!, url: req.url!, auth: req.headers.authorization, body: text ? JSON.parse(text) : null };
    seen.push(s);
    const r = reply(s);
    res.writeHead(r.status, { 'Content-Type': 'application/json', ...r.headers });
    res.end(r.body === undefined ? undefined : JSON.stringify(r.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = new JiraClient(loadConfig({ ...process.env, JIRA_CLIENT_ID: 'app-id', JIRA_CLIENT_SECRET: 'app-secret', JIRA_AUTH_URL: `${base}/auth`, JIRA_API_URL: `${base}/api` }));
});
beforeEach(() => {
  seen = [];
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const target = { siteId: '8594f221-9797-5f78-1fa4-485e198d7cd0', accessToken: 'access-1' };
const API = `/api/ex/jira/${target.siteId}/rest/api/3`;
const input = { summary: 'Identity check', description: doc([paragraph(inline('Text'))]), labels: ['dp-1', 'FE-0001'] };

describe('US-1901 approving the app', () => {
  it('sends the admin to Atlassian with the rights the sync needs and a state', () => {
    const url = new URL(client.authorizeUrl('state-1', 'https://api.example/callback'));
    expect(url.pathname).toBe('/auth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      audience: 'api.atlassian.com',
      client_id: 'app-id',
      scope: 'read:jira-work write:jira-work offline_access',
      redirect_uri: 'https://api.example/callback',
      state: 'state-1',
      response_type: 'code',
      prompt: 'consent',
    });
  });

  it('exchanges the code, and renews with the refresh token', async () => {
    reply = () => ({ status: 200, body: { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'x' } });
    expect(await client.exchangeCode('code-1', 'https://api.example/callback')).toEqual({ accessToken: 'a', refreshToken: 'r', expiresInSeconds: 3600 });
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/auth/oauth/token', body: { grant_type: 'authorization_code', client_id: 'app-id', client_secret: 'app-secret', code: 'code-1', redirect_uri: 'https://api.example/callback' } });
    await client.refresh('r');
    expect(seen[1]!.body).toEqual({ grant_type: 'refresh_token', client_id: 'app-id', client_secret: 'app-secret', refresh_token: 'r' });
  });

  it('tells a withdrawn approval from a passing problem', async () => {
    reply = () => ({ status: 403, body: { error: 'invalid_grant', error_description: 'Unknown or invalid refresh token.' } });
    await expect(client.refresh('old')).rejects.toMatchObject({ code: 'JIRA_APPROVAL_NEEDED' });
    await expect(client.exchangeCode('used', 'https://x')).rejects.toMatchObject({ code: 'JIRA_SIGN_IN_FAILED' });
    reply = () => ({ status: 503 });
    await expect(client.refresh('good')).rejects.toMatchObject({ code: 'JIRA_ERROR' });
    reply = () => ({ status: 429, headers: { 'Retry-After': '7' } });
    await expect(client.refresh('good')).rejects.toMatchObject({ code: 'JIRA_BUSY', retryAfterSeconds: 7 });
  });

  it('lists only the sites that gave both rights', async () => {
    const site = (id: string, scopes: string[]) => ({ id, name: id, url: `https://${id}.atlassian.net`, scopes, avatarUrl: 'x' });
    reply = () => ({ status: 200, body: [site('acme', ['read:jira-work', 'write:jira-work']), site('wiki', ['read:confluence-content.all']), site('half', ['read:jira-work'])] });
    expect(await client.sites('access-1')).toEqual([{ id: 'acme', name: 'acme', url: 'https://acme.atlassian.net' }]);
    expect(seen[0]).toMatchObject({ url: '/api/oauth/token/accessible-resources', auth: 'Bearer access-1' });
  });

  it('is not configured without the app, and calls nothing', () => {
    const bare = new JiraClient(loadConfig({ ...process.env, JIRA_CLIENT_ID: undefined, JIRA_CLIENT_SECRET: undefined }));
    expect(bare.configured()).toBe(false);
    expect(() => bare.authorizeUrl('s', 'https://x')).toThrow(JiraError);
  });
});

describe('US-1903 what a project offers', () => {
  it('reads every page of projects', async () => {
    const all = Array.from({ length: 70 }, (_, i) => ({ id: String(i), key: `P${i}`, name: `Project ${i}`, style: 'x' }));
    reply = (r) => {
      const start = Number(new URL(r.url, 'http://x').searchParams.get('startAt'));
      return { status: 200, body: { values: all.slice(start, start + 50), total: 70, isLast: start + 50 >= 70 } };
    };
    const projects = await client.projects(target);
    expect(projects).toHaveLength(70);
    expect(projects[69]).toEqual({ id: '69', key: 'P69', name: 'Project 69' });
    expect(seen.map((s) => s.url)).toEqual([`${API}/project/search?action=create&orderBy=name&startAt=0&maxResults=50`, `${API}/project/search?action=create&orderBy=name&startAt=50&maxResults=50`]);
  });

  it('reads issue types with their level, and suggests the Epic for a Feature (decision Q1)', async () => {
    const standard = [
      { id: '1', name: 'Epic', hierarchyLevel: 1 },
      { id: '2', name: 'Task', hierarchyLevel: 0 },
      { id: '3', name: 'Story', hierarchyLevel: 0 },
      { id: '4', name: 'Subtask', subtask: true },
    ];
    reply = () => ({ status: 200, body: { issueTypes: standard, total: 4 } });
    const types = await client.issueTypes(target, '10000');
    expect(seen[0]!.url).toBe(`${API}/issue/createmeta/10000/issuetypes?startAt=0&maxResults=50`);
    expect(types[3]).toEqual({ id: '4', name: 'Subtask', level: -1 });
    expect(suggestedTypes(types)).toMatchObject({ epic: null, feature: { id: '1' }, user_story: { id: '3' } });
    const levels = [...types, { id: '8', name: 'Theme', level: 3 }, { id: '9', name: 'Initiative', level: 2 }];
    expect(suggestedTypes(levels).epic).toMatchObject({ id: '9' });
    // No type called Story: a person chooses.
    expect(suggestedTypes(types.filter((t) => t.id !== '3')).user_story).toBeNull();
  });

  it('finds the required fields nobody would fill in', async () => {
    const field = (fieldId: string, more: object = {}) => ({ fieldId, key: fieldId, name: fieldId, required: true, operations: ['set'], schema: { type: 'string' }, ...more });
    reply = () => ({
      status: 200,
      body: { total: 6, fields: [field('summary'), field('reporter'), field('priority', { required: false, allowedValues: [{ id: '2', name: 'High' }] }), field('customfield_1', { hasDefaultValue: true }), field('customfield_2', { allowedValues: [{ id: '7', value: 'Retail' }] }), field('customfield_3')] },
    });
    const fields = await client.fields(target, '10000', '3');
    expect(fields[2]!.allowed).toEqual([{ id: '2', name: 'High' }]);
    expect(fields[4]!.allowed).toEqual([{ id: '7', name: 'Retail' }]);
    expect(unfilledRequired(fields, ['customfield_3']).map((f) => f.id)).toEqual(['customfield_2']);
  });
});

describe('US-1904 issues', () => {
  it('creates an issue under its parent', async () => {
    reply = () => ({ status: 201, body: { id: '10055', key: 'MOB-7', self: 'x' } });
    expect(await client.createIssue(target, '10000', '3', { ...input, parentId: '10050', extra: { priority: { id: '2' } } })).toEqual({ id: '10055', key: 'MOB-7' });
    expect(seen[0]).toMatchObject({ method: 'POST', url: `${API}/issue`, auth: 'Bearer access-1' });
    expect(seen[0]!.body).toEqual({ fields: { priority: { id: '2' }, project: { id: '10000' }, issuetype: { id: '3' }, summary: input.summary, description: input.description, labels: input.labels, parent: { id: '10050' } } });
  });

  it('updates the same issue, adding labels so the team keeps its own', async () => {
    reply = () => ({ status: 204 });
    await client.updateIssue(target, '10055', input);
    expect(seen[0]).toMatchObject({ method: 'PUT', url: `${API}/issue/10055` });
    expect(seen[0]!.body).toEqual({ fields: { summary: input.summary, description: input.description }, update: { labels: [{ add: 'dp-1' }, { add: 'FE-0001' }] } });
  });

  it('takes issue keys, and links a bug to its story', async () => {
    reply = () => ({ status: 204 });
    await client.updateIssue(target, 'MOB-7', { ...input, parentId: 'MOB-1', removeLabels: ['dp-removed'] });
    expect(seen[0]!.url).toBe(`${API}/issue/MOB-7`);
    expect(seen[0]!.body.fields.parent).toEqual({ key: 'MOB-1' });
    expect(seen[0]!.body.update.labels).toContainEqual({ remove: 'dp-removed' });
    seen = [];
    reply = (r) => (r.method === 'GET' ? { status: 200, body: { issueLinkTypes: [{ id: '1', name: 'Blocks' }, { id: '3', name: 'Relates' }] } } : { status: 201 });
    expect(await client.relate(target, 'MOB-8', 'MOB-7')).toBe(true);
    expect(seen[1]).toMatchObject({ method: 'POST', url: `${API}/issueLink`, body: { type: { id: '3' }, inwardIssue: { key: 'MOB-8' }, outwardIssue: { key: 'MOB-7' } } });
    // Links switched off on the site: the bug stands without one.
    reply = () => ({ status: 404 });
    expect(await client.relate(target, 'MOB-8', 'MOB-7')).toBe(false);
  });

  it('reads issues in groups of 100, keeps no email address, and tells failed from missing', async () => {
    reply = (r) => ({
      status: 200,
      body: {
        issues: (r.body.issueIdsOrKeys as string[]).slice(0, 1).map((id) => ({ id, key: `MOB-${id}`, fields: { summary: 'S', labels: ['x'], issuetype: { id: '3', name: 'Story' }, project: { id: '10000' }, priority: { id: '2' }, issuelinks: [{ inwardIssue: { key: 'MOB-9' } }], updated: '2026-12-25T10:00:00.000+0000', timeestimate: 7200, customfield_1: 5, parent: { id: '5' }, status: { name: 'En cours', statusCategory: { key: 'indeterminate' } }, assignee: { displayName: 'Sam', emailAddress: 'sam@example.com' } }, changelog: { histories: [{ created: '2026-12-25T09:00:00.000+0000', author: { displayName: 'sam.writer@example.com' }, items: [{ field: 'summary', fieldId: 'summary' }] }, { created: '2026-12-25T10:00:00.000+0000', author: { displayName: 'Sam', emailAddress: 'sam@example.com' }, items: [{ field: 'status', fieldId: 'status' }] }] } })),
        issueErrors: [{ id: '2', errorMessage: 'try again' }],
      },
    });
    const { issues, failed } = await client.issues(target, Array.from({ length: 150 }, (_, i) => String(i + 1)), ['customfield_1']);
    expect(seen.map((s) => s.body.issueIdsOrKeys.length)).toEqual([100, 50]);
    expect(issues[0]).toEqual({ id: '1', key: 'MOB-1', summary: 'S', description: null, labels: ['x'], issueTypeId: '3', type: 'Story', projectId: '10000', parentId: '5', priorityId: '2', linkedTo: ['MOB-9'], updated: new Date('2026-12-25T10:00:00Z'), changedBy: 'sam.writer', remainingEstimate: 7200, custom: { customfield_1: 5 }, status: 'En cours', statusCategory: 'indeterminate', assignee: 'Sam' });
    expect(failed).toContain('2');
    expect(JSON.stringify(issues)).not.toContain('@');
  });

  it('US-1911 asks only what changed, page by page, and says what each answer took', async () => {
    const answers: unknown[] = [];
    reply = (r) => ({
      status: 200,
      body: { issues: [{ key: r.body.nextPageToken ? 'MOB-2' : 'MOB-1', fields: { updated: '2026-12-25T10:00:00.000+0100' } }], ...(r.body.nextPageToken ? {} : { nextPageToken: 'next' }) },
      headers: { 'x-ratelimit-nearlimit': 'true' },
    });
    const list = await client.changed({ ...target, meter: (a) => answers.push(a) }, '10000', 12.2);
    expect(list).toEqual(['MOB-1', 'MOB-2'].map((key) => ({ key, updated: new Date('2026-12-25T09:00:00Z') })));
    expect(seen[0]!.body.jql).toBe('project = 10000 AND updated >= "-13m" ORDER BY updated DESC');
    expect(answers).toEqual(Array(2).fill({ status: 200, points: 2, nearLimit: true }));
    reply = () => ({ status: 429, headers: { 'retry-after': '90', 'ratelimit-reason': 'jira-quota-global-based' } });
    await expect(client.issueTypes({ ...target, meter: (a) => answers.push(a) }, '10000')).rejects.toMatchObject({ code: 'JIRA_BUSY' });
    expect(answers.at(-1)).toMatchObject({ status: 429, retryAfterSeconds: 90, reason: 'jira-quota-global-based' });
  });

  it('finds an issue again by its label, and sends nothing unsafe', async () => {
    reply = () => ({ status: 200, body: { issues: [{ key: 'MOB-7', fields: { labels: ['dp-abc-1'] } }, { key: 'MOB-8', fields: { labels: ['DP-ABC-1'] } }], isLast: true } });
    expect(await client.findByLabel(target, '10000', 'dp-abc-1')).toEqual(['MOB-7']);
    expect(seen[0]).toMatchObject({ method: 'POST', url: `${API}/search/jql`, body: { jql: 'project = 10000 AND labels = "dp-abc-1" ORDER BY created ASC' } });
    seen = [];
    await expect(client.findByLabel(target, '10000', 'x" OR 1=1')).rejects.toThrow('unsafe');
    await expect(client.updateIssue(target, '1/../2', input)).rejects.toThrow('unsafe');
    await expect(client.projects({ ...target, siteId: '../..' })).rejects.toThrow('unsafe');
    expect(seen).toEqual([]);
  });
});

describe('what a refusal turns into', () => {
  it.each([
    [401, 'JIRA_SIGN_IN_FAILED'],
    [403, 'JIRA_NO_ACCESS'],
    [404, 'JIRA_NOT_FOUND'],
    [500, 'JIRA_ERROR'],
  ])('%i is %s', async (status, code) => {
    reply = () => ({ status, body: {} });
    await expect(client.updateIssue(target, '1', input)).rejects.toMatchObject({ code, status });
  });

  it("repeats Jira's own explanation of a refused change", async () => {
    reply = () => ({ status: 400, body: { errorMessages: [], errors: { customfield_2: 'Business unit is required.' } } });
    await expect(client.createIssue(target, '1', '2', input)).rejects.toMatchObject({ code: 'JIRA_REJECTED', message: 'Jira answered 400. customfield_2: Business unit is required.' });
  });

  it('says how long Jira asks to wait (US-1911)', async () => {
    reply = () => ({ status: 429, headers: { 'Retry-After': '42' } });
    await expect(client.projects(target)).rejects.toMatchObject({ code: 'JIRA_BUSY', retryAfterSeconds: 42 });
    expect(seen).toHaveLength(1);
  });

  it('an address that does not answer is unreachable', async () => {
    const lost = new JiraClient(loadConfig({ ...process.env, JIRA_API_URL: 'http://127.0.0.1:1' }));
    await expect(lost.sites('a')).rejects.toMatchObject({ code: 'JIRA_UNREACHABLE' });
  });
});
