/**
 * The GitHub REST calls of the connection (F7.1), checked against a local
 * stand-in server: the App's signed token, installation tokens, paging and
 * the one-time use of the installing person's code.
 */
import { generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { appJwt, ciStateOf, GitHubError, HttpGitHubClient } from '../src/integrations/github/github-client.js';

type Seen = { method: string; url: string; auth?: string; version?: string; body: unknown };
const seen: Seen[] = [];
let reply: (req: Seen) => { status: number; body: unknown; link?: string; headers?: Record<string, string> } = () => ({ status: 200, body: {} });
let server: Server;
let client: HttpGitHubClient;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const text = await read(req);
    const s: Seen = { method: req.method!, url: req.url!, auth: req.headers.authorization, version: req.headers['x-github-api-version'] as string, body: text ? JSON.parse(text) : null };
    seen.push(s);
    const r = reply(s);
    res.writeHead(r.status, { 'Content-Type': 'application/json', ...(r.link ? { Link: r.link } : {}), ...r.headers });
    res.end(JSON.stringify(r.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = new HttpGitHubClient(
    loadConfig({
      ...process.env,
      GITHUB_API: 'live',
      GITHUB_API_URL: `${base}/api`,
      GITHUB_WEB_URL: base,
      GITHUB_APP_ID: '12345',
      GITHUB_APP_SLUG: 'delivery-platform',
      GITHUB_APP_CLIENT_ID: 'Iv1.client',
      GITHUB_APP_CLIENT_SECRET: 'client-secret',
      // As kept in an environment value: new lines written as \n.
      GITHUB_APP_PRIVATE_KEY: pem.replace(/\n/g, '\\n'),
    }),
  );
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('the App token', () => {
  it('is an RS256 token issued by the App, back-dated a minute and valid under ten', () => {
    const now = Date.UTC(2026, 11, 22, 10, 0, 0);
    const token = appJwt('12345', pem, now);
    const [h, p, sig] = token.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
    expect(claims).toEqual({ iss: '12345', iat: now / 1000 - 60, exp: now / 1000 - 60 + 540 });
    expect(verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig!, 'base64url'))).toBe(true);
  });

  it('is not configured without every App setting', () => {
    const bare = new HttpGitHubClient(loadConfig({ ...process.env, GITHUB_API: 'live' }));
    expect(bare.configured()).toBe(false);
    expect(() => bare.installUrl()).toThrow(GitHubError);
  });
});

describe('installation calls', () => {
  it('builds the install and sign-in addresses', () => {
    expect(client.installUrl()).toMatch(/\/apps\/delivery-platform\/installations\/new$/);
    const url = new URL(client.authorizeUrl('a.b', 'https://platform.example/settings/github/installed'));
    expect(url.pathname).toBe('/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: 'Iv1.client', redirect_uri: 'https://platform.example/settings/github/installed', state: 'a.b' });
  });

  it('reads an installation as the App', async () => {
    reply = () => ({ status: 200, body: { id: 77, account: { login: 'acme-bank', type: 'Organization', email: 'x@y' }, repository_selection: 'selected' } });
    expect(await client.installation(77)).toEqual({ id: 77, account: { login: 'acme-bank', type: 'Organization' }, repositorySelection: 'selected', permissions: {} });
    const s = seen.at(-1)!;
    expect(s).toMatchObject({ method: 'GET', url: '/api/app/installations/77', version: '2022-11-28' });
    expect(s.auth).toMatch(/^Bearer ey/);
  });

  it('lists repositories page by page with one installation token, reused while valid', async () => {
    const repos = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i, full_name: `acme-bank/r${String(from + i).padStart(3, '0')}`, default_branch: 'main', private: true }));
    reply = (s) => {
      if (s.url === '/api/app/installations/77/access_tokens') return { status: 201, body: { token: 'ghs_installation', expires_at: new Date(Date.now() + 3600_000).toISOString() } };
      if (s.url.endsWith('&page=1')) return { status: 200, body: { total_count: 130, repositories: repos(1, 100) } };
      return { status: 200, body: { total_count: 130, repositories: repos(101, 30) } };
    };
    seen.length = 0;
    const list = await client.repositories(77);
    expect(list).toHaveLength(130);
    expect(list[0]).toEqual({ id: 1, fullName: 'acme-bank/r001', defaultBranch: 'main', private: true });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'POST /api/app/installations/77/access_tokens',
      'GET /api/installation/repositories?per_page=100&page=1',
      'GET /api/installation/repositories?per_page=100&page=2',
    ]);
    expect(seen[1]!.auth).toBe('token ghs_installation');
    await client.repositories(77);
    expect(seen.filter((s) => s.url.endsWith('/access_tokens'))).toHaveLength(1);
  });

  it('confirms who installed with the code, and keeps nothing of their token', async () => {
    reply = (s) =>
      s.url === '/login/oauth/access_token' ? { status: 200, body: { access_token: 'ghu_person' } } : { status: 200, body: { installations: [{ id: 77 }, { id: 78 }] } };
    seen.length = 0;
    expect(await client.userInstallations('the-code')).toEqual([77, 78]);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/login/oauth/access_token', body: { client_id: 'Iv1.client', client_secret: 'client-secret', code: 'the-code' } });
    expect(seen[1]).toMatchObject({ method: 'GET', url: '/api/user/installations?per_page=100', auth: 'token ghu_person' });

    reply = () => ({ status: 200, body: { error: 'bad_verification_code' } });
    await expect(client.userInstallations('old')).rejects.toMatchObject({ code: 'GITHUB_SIGN_IN_FAILED' });
  });

  it('turns GitHub answers into codes a person can act on', async () => {
    for (const [status, code] of [
      [401, 'GITHUB_SIGN_IN_FAILED'],
      [403, 'GITHUB_NO_ACCESS'],
      [404, 'GITHUB_NOT_FOUND'],
      [500, 'GITHUB_ERROR'],
    ] as const) {
      reply = () => ({ status, body: { message: 'nope' } });
      await expect(client.installation(1)).rejects.toMatchObject({ code });
    }
  });
});

describe('CI results from check runs (US-1405)', () => {
  it('sums the runs of a commit up as one result', () => {
    expect(ciStateOf([])).toBe('none');
    expect(ciStateOf([{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }])).toBe('passed');
    expect(ciStateOf([{ status: 'completed', conclusion: 'success' }, { status: 'in_progress', conclusion: null }])).toBe('running');
    expect(ciStateOf([{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'timed_out' }])).toBe('failed');
  });

  it('reads the check runs of the head commit; runs beyond the first page count as still running', async () => {
    reply = (s) => {
      if (s.url.endsWith('/access_tokens')) return { status: 201, body: { token: 'ghs_installation', expires_at: new Date(Date.now() + 3600_000).toISOString() } };
      if (s.url.includes('/pulls/')) return { status: 200, body: { number: 5, html_url: 'https://github.com/acme-bank/app/pull/5', state: 'open', title: 'x', head: { ref: 'feature/x', sha: 'abc123' } } };
      return { status: 200, body: { total_count: 1, check_runs: [{ status: 'completed', conclusion: 'failure' }] } };
    };
    expect((await client.pull(78, 'acme-bank/app', 5))?.headSha).toBe('abc123');
    expect(await client.checks(78, 'acme-bank/app', 'abc123')).toBe('failed');
    expect(seen.at(-1)!.url).toBe('/api/repos/acme-bank/app/commits/abc123/check-runs?per_page=100');
    reply = () => ({ status: 200, body: { total_count: 150, check_runs: [{ status: 'completed', conclusion: 'success' }] } });
    expect(await client.checks(78, 'acme-bank/app', 'abc123')).toBe('running');
  });
});

describe('issues and boards (F20.1)', () => {
  const token = (req: Seen) => (req.url.endsWith('/access_tokens') ? { status: 201, body: { token: `t-${seen.length}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() } } : null);

  it('reads what was approved, and uses a new token afterwards', async () => {
    reply = (req) => token(req) ?? (req.url.includes('/app/installations/') ? { status: 200, body: { id: 77, account: { login: 'acme', type: 'Organization' }, repository_selection: 'all', permissions: { issues: 'write' } } } : { status: 200, body: { has_issues: true, archived: false } });
    expect(await client.takesIssues(77, 'acme/app')).toBe(true);
    const before = seen.at(-1)!.auth;
    expect((await client.installation(77)).permissions).toEqual({ issues: 'write' });
    await client.takesIssues(77, 'acme/app');
    expect(seen.at(-1)!.auth).not.toBe(before);
    reply = (req) => token(req) ?? { status: 200, body: { has_issues: true, archived: true } };
    expect(await client.takesIssues(77, 'acme/app')).toBe(false);
  });

  it('lists the issue types in use, and none where GitHub has no such list', async () => {
    reply = (req) => token(req) ?? { status: 200, body: [{ id: 1, name: 'Task', is_enabled: true }, { id: 2, name: 'Old', is_enabled: false }] };
    expect(await client.issueTypes(77, 'acme/app')).toEqual([{ id: 1, name: 'Task' }]);
    expect(seen.at(-1)!.url).toBe('/api/repos/acme/app/issue-types');
    reply = (req) => token(req) ?? { status: 404, body: {} };
    expect(await client.issueTypes(77, 'acme/app')).toEqual([]);
  });

  it('lists the open boards page after page', async () => {
    reply = (req) =>
      token(req) ??
      (req.url.includes('after=c2')
        ? { status: 200, body: [{ number: 3, title: 'Alpha', state: 'open' }] }
        : { status: 200, body: [{ number: 1, title: 'Zeta', state: 'open' }, { number: 2, title: 'Done', state: 'closed' }], link: '<https://api.github.com/orgs/acme/projectsV2?per_page=100&after=c2>; rel="next"' });
    expect(await client.boards(77, 'acme')).toEqual([{ number: 3, title: 'Alpha' }, { number: 1, title: 'Zeta' }]);
  });
});

describe('F20.2 the calls for issues', () => {
  const token = { status: 200, body: { token: 't', expires_at: '2999-01-01T00:00:00Z' } };
  const answering = (rest: (r: Seen) => ReturnType<typeof reply>) => {
    seen.length = 0;
    reply = (r) => (r.url.includes('/access_tokens') ? token : rest(r));
  };
  const calls = () => seen.filter((s) => !s.url.includes('/access_tokens')).map((s) => ({ method: s.method, url: s.url, body: s.body }));
  const ask = (rest: (r: Seen) => ReturnType<typeof reply>) => {
    answering(rest);
    return client.issues(77, 'acme/app', [1, 2], { board: true });
  };
  const issue = {
    number: 1, fullDatabaseId: '901', title: 'T', body: 'B', state: 'OPEN', updatedAt: '2026-12-25T06:00:00Z', issueType: { name: 'Feature' },
    labels: { nodes: [{ name: 'team' }] }, assignees: { nodes: [{ login: 'dana', name: 'Dana Developer' }, { login: 'sam', name: 'sam@example.com' }] },
    parent: { number: 9, repository: { nameWithOwner: 'Acme/App' } }, lastEditedAt: '2026-12-24T00:00:00Z', editor: { login: 'sam' },
    renamed: { nodes: [{ createdAt: '2026-12-25T00:00:00Z', actor: { login: 'dana', name: 'Dana Developer' } }] },
    projectItems: { nodes: [{ project: { number: 7 }, fieldValueByName: { name: 'Doing' } }, null] },
  };
  const missing = { type: 'NOT_FOUND', path: ['repository', 'i2'], message: 'Could not resolve to an Issue' };

  it('reads many issues in one call, and leaves out the ones that are gone', async () => {
    const found = await ask(() => ({ status: 200, body: { data: { repository: { databaseId: 500, i1: issue, i2: null } }, errors: [missing] } }));
    expect(calls()).toMatchObject([{ method: 'POST', url: '/api/graphql', body: { variables: { owner: 'acme', name: 'app' } } }]);
    expect(found).toEqual([
      { id: 901, number: 1, repositoryId: 500, title: 'T', body: 'B', open: true, updatedAt: new Date('2026-12-25T06:00:00Z'), changedBy: 'Dana Developer', type: 'Feature', labels: ['team'], assignees: ['Dana Developer', 'sam'], parent: 9, boards: [{ number: 7, status: 'Doing' }], pulls: [] },
    ]);
  });

  it('never takes an answer without the repository for "all issues are gone"', async () => {
    await expect(ask(() => ({ status: 200, body: { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'] }] } }))).rejects.toMatchObject({ code: 'GITHUB_NOT_FOUND' });
    await expect(ask(() => ({ status: 200, body: { data: null, errors: [{ message: 'Something went wrong' }] } }))).rejects.toMatchObject({ code: 'GITHUB_ERROR', status: undefined });
    await expect(ask(() => ({ status: 200, body: { errors: [{ type: 'RATE_LIMITED' }] } }))).rejects.toMatchObject({ code: 'GITHUB_BUSY' });
    // Without the board permission the issue still counts.
    const read = await ask(() => ({ status: 200, body: { data: { repository: { databaseId: 500, i1: { ...issue, projectItems: null } } }, errors: [{ type: 'FORBIDDEN', path: ['repository', 'i1', 'projectItems'] }] } }));
    expect(read).toMatchObject([{ number: 1, boards: [] }]);
  });

  it('tells "wait" from "not allowed", which GitHub both answers with 403', async () => {
    const code = (r: ReturnType<typeof reply>) => ask(() => r).then(() => null, (e: GitHubError) => [e.code, e.retryAfterSeconds]);
    expect(await code({ status: 403, body: { message: 'Resource not accessible by integration' } })).toEqual(['GITHUB_NO_ACCESS', undefined]);
    expect(await code({ status: 403, body: { message: 'You have exceeded a secondary rate limit.' } })).toEqual(['GITHUB_BUSY', 60]);
    expect(await code({ status: 429, body: {}, headers: { 'retry-after': '90' } })).toEqual(['GITHUB_BUSY', 90]);
    const [busy, wait] = (await code({ status: 403, body: {}, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) } }))!;
    expect(busy).toBe('GITHUB_BUSY');
    expect(wait).toBeGreaterThan(590);
  });

  it('makes, changes, marks, nests and places an issue', async () => {
    answering((r) => (r.method === 'DELETE' ? { status: 404, body: {} } : { status: 200, body: { id: 901, number: 1 } }));
    expect(await client.createIssue(77, 'acme/app', { title: 'T', body: 'B', labels: ['epic'] })).toEqual({ id: 901, number: 1 });
    await client.updateIssue(77, 'acme/app', 1, { state: 'closed', stateReason: 'not_planned' });
    await client.addLabels(77, 'acme/app', 1, ['x']);
    await client.removeLabel(77, 'acme/app', 1, 'user story');
    await client.setParent(77, 'acme/app', 9, 901);
    await client.addToBoard(77, 'acme', 7, 901);
    expect(calls()).toEqual([
      { method: 'POST', url: '/api/repos/acme/app/issues', body: { title: 'T', body: 'B', labels: ['epic'] } },
      { method: 'PATCH', url: '/api/repos/acme/app/issues/1', body: { state: 'closed', state_reason: 'not_planned' } },
      { method: 'POST', url: '/api/repos/acme/app/issues/1/labels', body: { labels: ['x'] } },
      { method: 'DELETE', url: '/api/repos/acme/app/issues/1/labels/user%20story', body: null },
      { method: 'POST', url: '/api/repos/acme/app/issues/9/sub_issues', body: { sub_issue_id: 901, replace_parent: true } },
      { method: 'POST', url: '/api/orgs/acme/projectsV2/7/items', body: { type: 'Issue', id: 901 } },
    ]);
  });

  it('finds an issue among the newest, then with a search', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ number: 500 - i, body: null }));
    answering((r) => (r.url.includes('/search/') ? { status: 200, body: { items: [{ number: 3, body: 'has dp-1' }] } } : { status: 200, body: many }));
    expect(await client.issuesWith(77, 'acme/app', 'dp-1')).toEqual([{ number: 3, body: 'has dp-1' }]);
    expect(new URL(calls()[1]!.url, 'http://x').searchParams.get('q')).toBe('repo:acme/app is:issue in:body "dp-1"');
    answering(() => ({ status: 200, body: [{ number: 4, body: 'dp-1' }, { number: 5, body: 'dp-1', pull_request: {} }] }));
    expect(await client.issuesWith(77, 'acme/app', 'dp-1')).toEqual([{ number: 4, body: 'dp-1' }]);
    expect(calls()).toHaveLength(1);
  });
});
