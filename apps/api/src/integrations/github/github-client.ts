import { createSign } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../../config.js';
import { APP_CONFIG } from '../../tokens.js';
import { ISSUES_AT_ONCE, issuesQuery, readIssues, type GraphQlAnswer } from './issues-query.js';

/** Why a GitHub call failed, in words a person can act on. */
export class GitHubError extends Error {
  constructor(
    readonly code: 'GITHUB_NOT_CONFIGURED' | 'GITHUB_SIGN_IN_FAILED' | 'GITHUB_NO_ACCESS' | 'GITHUB_NOT_FOUND' | 'GITHUB_UNREACHABLE' | 'GITHUB_BUSY' | 'GITHUB_ANSWER_LOST' | 'GITHUB_ERROR',
    message: string,
    readonly status?: number,
    /** GITHUB_BUSY: GitHub asks to wait this long. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export interface GitHubAccount {
  login: string;
  type: 'Organization' | 'User' | string;
}

export interface GitHubInstallation {
  id: number;
  account: GitHubAccount;
  /** all: every repository of the account; selected: the ones chosen on GitHub. */
  repositorySelection: 'all' | 'selected' | string;
  /** What the company has approved so far, such as { issues: 'write' }; less than the App asks for until an owner accepts (US-2001). */
  permissions: Record<string, string>;
}

/** A kind of issue the organisation defined, such as Bug. */
export interface GitHubIssueType {
  id: number;
  name: string;
}

/** A project board (GitHub Projects) of the organisation. */
export interface GitHubBoard {
  number: number;
  title: string;
}

export interface GitHubRepository {
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

/** One file to write in a commit (F7.2). */
export interface GitHubFile {
  path: string;
  content: string;
}

/** A GitHub release (US-1606); the platform only makes drafts. */
export interface GitHubRelease {
  id: number;
  tagName: string;
  name: string;
  draft: boolean;
  url: string;
}

export interface GitHubPull {
  number: number;
  url: string;
  state: 'open' | 'closed' | string;
  merged: boolean;
}

/** A pull request as code links (F7.3) see it: its title and head branch hold item codes. */
export interface GitHubPullInfo extends GitHubPull {
  title: string;
  branch: string;
  /** The commit at the head of the pull request, whose CI result counts (US-1405). */
  headSha?: string;
}

/** An issue as it is now (F20.2). */
export interface GitHubIssue {
  /** GitHub's own id, asked for by sub-issues and boards. */
  id: number;
  number: number;
  repositoryId: number;
  title: string;
  body: string;
  open: boolean;
  updatedAt: Date;
  /** Who last changed the title or the text, by name; null: nobody since it was made. */
  changedBy: string | null;
  type: string | null;
  labels: string[];
  /** Names, never email addresses. */
  assignees: string[];
  /** The issue it is a sub-issue of, in the same repository. */
  parent: number | null;
  /** The boards it is on and its status there; empty when not asked for. */
  boards: { number: number; status: string | null }[];
  /** The pull requests GitHub has linked to it, in any repository; empty when not asked for. */
  pulls: { repositoryId: number; pull: GitHubPullInfo }[];
}

export interface GitHubIssueInput {
  title?: string;
  body?: string;
  /** The name of one of the organisation's issue types. */
  type?: string;
  state?: 'open' | 'closed';
  stateReason?: 'completed' | 'not_planned' | 'reopened';
}

/**
 * The CI result of a commit, from its GitHub check runs (US-1405): running
 * while one is queued or in progress, failed when one failed, passed when
 * all succeeded (or were skipped), none when the commit has no checks.
 */
export type CiState = 'passed' | 'failed' | 'running' | 'none';

/** Sums up a commit's check runs as one CI result. */
export function ciStateOf(runs: { status: string; conclusion: string | null }[]): CiState {
  if (!runs.length) return 'none';
  if (runs.some((r) => r.status !== 'completed')) return 'running';
  const ok = new Set(['success', 'neutral', 'skipped']);
  return runs.every((r) => ok.has(r.conclusion ?? '')) ? 'passed' : 'failed';
}

/** The GitHub calls the connection (F7.1) and publishing (F7.2) need; code links (F7.3) add theirs. */
export interface GitHubClient {
  /** The App is set up on this platform (id, key, client id and secret). */
  configured(): boolean;
  /** Where a company admin installs the App on GitHub. */
  installUrl(): string;
  /** Where the admin confirms who they are on GitHub after installing; GitHub comes back to redirectUri with a code and the state. */
  authorizeUrl(state: string, redirectUri: string): string;
  /** The installations the person who just installed may use (proves the installation is theirs). */
  userInstallations(code: string): Promise<number[]>;
  installation(installationId: number): Promise<GitHubInstallation>;
  /** Repositories the installation can reach on GitHub. */
  repositories(installationId: number): Promise<GitHubRepository[]>;

  // ----- F7.2: writing files (Git data API, so many files make one commit) -----
  /** The commit a branch points to, or null when there is no such branch. */
  branchHead(installationId: number, repo: string, branch: string): Promise<string | null>;
  /** The tree of a commit. */
  commitTree(installationId: number, repo: string, commit: string): Promise<string>;
  /** A tree with these files written over baseTree (nothing is committed yet). */
  createTree(installationId: number, repo: string, baseTree: string, files: GitHubFile[]): Promise<string>;
  createCommit(installationId: number, repo: string, input: { message: string; tree: string; parent: string }): Promise<string>;
  /** Creates the branch, or moves it (force only for the platform's own branches). */
  setBranch(installationId: number, repo: string, branch: string, commit: string, opts: { create: boolean; force?: boolean }): Promise<void>;
  /** The open pull request from this branch into base, if any. */
  openPull(installationId: number, repo: string, branch: string, base: string): Promise<GitHubPull | null>;
  createPull(installationId: number, repo: string, input: { title: string; body: string; branch: string; base: string }): Promise<GitHubPull>;

  // ----- F7.3: finding code for items -----
  /** The most recently updated pull requests, open or not (at most `limit`). */
  pulls(installationId: number, repo: string, limit: number): Promise<GitHubPullInfo[]>;
  /** One pull request, or null when there is none with this number. */
  pull(installationId: number, repo: string, number: number): Promise<GitHubPullInfo | null>;
  /** Branch names (at most `limit`). */
  branches(installationId: number, repo: string, limit: number): Promise<string[]>;
  /** The CI result of a commit (F14.2); needs the App's "Checks: read" permission (decision Q1 A). */
  checks(installationId: number, repo: string, sha: string): Promise<CiState>;

  // ----- F16.2: releases (Contents permission, already asked for publishing) -----
  /** The latest releases, drafts included (at most 100). */
  releases(installationId: number, repo: string): Promise<GitHubRelease[]>;
  /** A draft release: nobody is told and no tag is made until a person publishes it on GitHub. */
  createDraftRelease(installationId: number, repo: string, input: { tag: string; name: string; body: string; target: string }): Promise<GitHubRelease>;

  // ----- F20.1: issues and boards -----
  /** Whether issues can be made in the repository: switched on there, and not archived. */
  takesIssues(installationId: number, repo: string): Promise<boolean>;
  /** The issue types in use for the repository; none where the account has not set any up. */
  issueTypes(installationId: number, repo: string): Promise<GitHubIssueType[]>;
  /** The organisation's open boards; needs the "Projects" organisation permission. */
  boards(installationId: number, organization: string): Promise<GitHubBoard[]>;

  // ----- F20.2: sending and reading issues -----
  /** The issues with these numbers that exist, with their board status or linked pull requests when wanted. */
  issues(installationId: number, repo: string, numbers: number[], want?: { board?: boolean; pulls?: boolean }): Promise<GitHubIssue[]>;
  /** Issues whose text may hold these words: the newest 100, which GitHub's search may not know yet, and what the search finds. */
  issuesWith(installationId: number, repo: string, words: string): Promise<{ number: number; body: string }[]>;
  createIssue(installationId: number, repo: string, input: { title: string; body: string; labels: string[]; type?: string }): Promise<{ id: number; number: number }>;
  updateIssue(installationId: number, repo: string, number: number, input: GitHubIssueInput): Promise<void>;
  /** Labels the repository does not have yet are made. */
  addLabels(installationId: number, repo: string, number: number, labels: string[]): Promise<void>;
  removeLabel(installationId: number, repo: string, number: number, label: string): Promise<void>;
  /** Makes an issue (by its id) a sub-issue, taking it from another parent when it has one. */
  setParent(installationId: number, repo: string, parentNumber: number, issueId: number): Promise<void>;
  addToBoard(installationId: number, organization: string, board: number, issueId: number): Promise<void>;

  // ----- US-805: company erasure -----
  /** Uninstalls the App from the company's account (as the App). */
  deleteInstallation(installationId: number): Promise<void>;
}

type PullBody = { number: number; html_url: string; state: string; merged_at?: string | null; title?: string; head?: { ref?: string; sha?: string } };
const toPullInfo = (p: PullBody): GitHubPullInfo => ({
  ...toPull(p),
  title: String(p.title ?? '').slice(0, 500),
  branch: String(p.head?.ref ?? ''),
  ...(p.head?.sha ? { headSha: p.head.sha } : {}),
});
const toPull = (p: PullBody): GitHubPull => ({ number: p.number, url: p.html_url, state: p.state, merged: Boolean(p.merged_at) });
/** owner/name, each part escaped. */
const repoPath = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');
/** A branch name in an address: its slashes stay. */
const refPath = (branch: string) => branch.split('/').map(encodeURIComponent).join('/');

/** A short-lived token signed with the App's key (RS256 JWT), to act as the App. */
export function appJwt(appId: string, privateKey: string, now = Date.now()) {
  const b64 = (v: object | Buffer) => (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString('base64url');
  const iat = Math.floor(now / 1000) - 60;
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat, exp: iat + 540, iss: appId })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey.replace(/\\n/g, '\n'));
  return `${unsigned}.${b64(signature)}`;
}

/** REST calls to GitHub (api-version 2022-11-28). */
@Injectable()
export class HttpGitHubClient implements GitHubClient {
  /** Installation tokens last an hour; reused until five minutes before. */
  private readonly tokens = new Map<number, { token: string; expires: number }>();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  configured() {
    const c = this.config;
    return Boolean(c.GITHUB_APP_ID && c.GITHUB_APP_SLUG && c.GITHUB_APP_CLIENT_ID && c.GITHUB_APP_CLIENT_SECRET && c.GITHUB_APP_PRIVATE_KEY);
  }

  installUrl() {
    this.assertConfigured();
    return `${this.config.GITHUB_WEB_URL.replace(/\/$/, '')}/apps/${encodeURIComponent(this.config.GITHUB_APP_SLUG!)}/installations/new`;
  }

  authorizeUrl(state: string, redirectUri: string) {
    this.assertConfigured();
    const q = new URLSearchParams({ client_id: this.config.GITHUB_APP_CLIENT_ID!, redirect_uri: redirectUri, state });
    return `${this.config.GITHUB_WEB_URL.replace(/\/$/, '')}/login/oauth/authorize?${q}`;
  }

  async userInstallations(code: string) {
    this.assertConfigured();
    let res: Response;
    try {
      res = await fetch(`${this.config.GITHUB_WEB_URL.replace(/\/$/, '')}/login/oauth/access_token`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: this.config.GITHUB_APP_CLIENT_ID, client_secret: this.config.GITHUB_APP_CLIENT_SECRET, code }),
        signal: AbortSignal.timeout(this.config.GITHUB_TIMEOUT_SECONDS * 1000),
      });
    } catch {
      throw new GitHubError('GITHUB_UNREACHABLE', 'GitHub could not be reached.');
    }
    const body = (await res.json().catch(() => ({}))) as { access_token?: string };
    if (!res.ok || !body.access_token) throw new GitHubError('GITHUB_SIGN_IN_FAILED', 'GitHub did not confirm who installed the app.', res.status);
    // The person's token is used for this one call and never kept.
    const { body: list } = await this.call<{ installations: { id: number }[] }>(`/user/installations?per_page=100`, `token ${body.access_token}`);
    return list.installations.map((i) => i.id);
  }

  async installation(installationId: number) {
    const { body } = await this.call<{ id: number; account: GitHubAccount; repository_selection: string; permissions?: Record<string, string> }>(`/app/installations/${installationId}`, `Bearer ${this.jwt()}`);
    // A token only holds what was approved when it was made.
    this.tokens.delete(installationId);
    return { id: body.id, account: { login: body.account.login, type: body.account.type }, repositorySelection: body.repository_selection, permissions: body.permissions ?? {} };
  }

  async repositories(installationId: number) {
    const repos: GitHubRepository[] = [];
    for (let page = 1; page <= 10; page++) {
      const { body } = await this.call<{ total_count: number; repositories: { id: number; full_name: string; default_branch: string; private: boolean }[] }>(
        `/installation/repositories?per_page=100&page=${page}`,
        `token ${await this.installationToken(installationId)}`,
      );
      repos.push(...body.repositories.map((r) => ({ id: r.id, fullName: r.full_name, defaultBranch: r.default_branch, private: r.private })));
      if (repos.length >= body.total_count || body.repositories.length < 100) break;
    }
    return repos.sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async branchHead(installationId: number, repo: string, branch: string) {
    try {
      const { body } = await this.call<{ object: { sha: string } }>(`/repos/${repoPath(repo)}/git/ref/heads/${refPath(branch)}`, await this.auth(installationId));
      return body.object.sha;
    } catch (e) {
      if (e instanceof GitHubError && e.code === 'GITHUB_NOT_FOUND') return null;
      throw e;
    }
  }

  async commitTree(installationId: number, repo: string, commit: string) {
    const { body } = await this.call<{ tree: { sha: string } }>(`/repos/${repoPath(repo)}/git/commits/${encodeURIComponent(commit)}`, await this.auth(installationId));
    return body.tree.sha;
  }

  async createTree(installationId: number, repo: string, baseTree: string, files: GitHubFile[]) {
    const { body } = await this.call<{ sha: string }>(`/repos/${repoPath(repo)}/git/trees`, await this.auth(installationId), {
      method: 'POST',
      body: { base_tree: baseTree, tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })) },
    });
    return body.sha;
  }

  async createCommit(installationId: number, repo: string, input: { message: string; tree: string; parent: string }) {
    const { body } = await this.call<{ sha: string }>(`/repos/${repoPath(repo)}/git/commits`, await this.auth(installationId), {
      method: 'POST',
      body: { message: input.message, tree: input.tree, parents: [input.parent] },
    });
    return body.sha;
  }

  async setBranch(installationId: number, repo: string, branch: string, commit: string, opts: { create: boolean; force?: boolean }) {
    const auth = await this.auth(installationId);
    if (opts.create) await this.call(`/repos/${repoPath(repo)}/git/refs`, auth, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: commit } });
    else await this.call(`/repos/${repoPath(repo)}/git/refs/heads/${refPath(branch)}`, auth, { method: 'PATCH', body: { sha: commit, force: Boolean(opts.force) } });
  }

  async openPull(installationId: number, repo: string, branch: string, base: string) {
    const owner = repo.split('/')[0]!;
    const q = new URLSearchParams({ state: 'open', head: `${owner}:${branch}`, base, per_page: '1' });
    const { body } = await this.call<PullBody[]>(`/repos/${repoPath(repo)}/pulls?${q}`, await this.auth(installationId));
    return body[0] ? toPull(body[0]) : null;
  }

  async createPull(installationId: number, repo: string, input: { title: string; body: string; branch: string; base: string }) {
    const { body } = await this.call<PullBody>(`/repos/${repoPath(repo)}/pulls`, await this.auth(installationId), {
      method: 'POST',
      body: { title: input.title, body: input.body, head: input.branch, base: input.base, maintainer_can_modify: true },
    });
    return toPull(body);
  }

  async pulls(installationId: number, repo: string, limit: number) {
    const auth = await this.auth(installationId);
    const out: GitHubPullInfo[] = [];
    for (let page = 1; out.length < limit && page <= 10; page++) {
      const q = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'desc', per_page: '100', page: String(page) });
      const { body } = await this.call<PullBody[]>(`/repos/${repoPath(repo)}/pulls?${q}`, auth);
      out.push(...body.map(toPullInfo));
      if (body.length < 100) break;
    }
    return out.slice(0, limit);
  }

  async pull(installationId: number, repo: string, number: number) {
    try {
      const { body } = await this.call<PullBody>(`/repos/${repoPath(repo)}/pulls/${number}`, await this.auth(installationId));
      return toPullInfo(body);
    } catch (e) {
      if (e instanceof GitHubError && e.code === 'GITHUB_NOT_FOUND') return null;
      throw e;
    }
  }

  async checks(installationId: number, repo: string, sha: string) {
    // One page of 100 runs is plenty for one commit; more are read as running so nothing passes unseen.
    const { body } = await this.call<{ total_count: number; check_runs: { status: string; conclusion: string | null }[] }>(
      `/repos/${repoPath(repo)}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`,
      await this.auth(installationId),
    );
    if (body.total_count > body.check_runs.length) return ciStateOf([...body.check_runs, { status: 'queued', conclusion: null }]);
    return ciStateOf(body.check_runs);
  }

  async releases(installationId: number, repo: string) {
    const { body } = await this.call<ReleaseBody[]>(`/repos/${repoPath(repo)}/releases?per_page=100`, await this.auth(installationId));
    return body.map(toRelease);
  }

  async createDraftRelease(installationId: number, repo: string, input: { tag: string; name: string; body: string; target: string }) {
    const { body } = await this.call<ReleaseBody>(`/repos/${repoPath(repo)}/releases`, await this.auth(installationId), {
      method: 'POST',
      body: { tag_name: input.tag, target_commitish: input.target, name: input.name, body: input.body, draft: true, prerelease: false },
    });
    return toRelease(body);
  }

  async branches(installationId: number, repo: string, limit: number) {
    const auth = await this.auth(installationId);
    const out: string[] = [];
    for (let page = 1; out.length < limit && page <= 10; page++) {
      const { body } = await this.call<{ name: string }[]>(`/repos/${repoPath(repo)}/branches?per_page=100&page=${page}`, auth);
      out.push(...body.map((b) => b.name));
      if (body.length < 100) break;
    }
    return out.slice(0, limit);
  }

  async takesIssues(installationId: number, repo: string) {
    const { body } = await this.call<{ has_issues: boolean; archived: boolean }>(`/repos/${repoPath(repo)}`, await this.auth(installationId));
    return body.has_issues && !body.archived;
  }

  async issueTypes(installationId: number, repo: string) {
    try {
      const { body } = await this.call<{ id: number; name: string; is_enabled?: boolean }[]>(`/repos/${repoPath(repo)}/issue-types`, await this.auth(installationId));
      return body.filter((t) => t.is_enabled !== false).map((t) => ({ id: t.id, name: t.name }));
    } catch (e) {
      // An account or a GitHub Enterprise version without issue types.
      if (e instanceof GitHubError && e.code === 'GITHUB_NOT_FOUND') return [];
      throw e;
    }
  }

  async boards(installationId: number, organization: string) {
    const auth = await this.auth(installationId);
    const out: GitHubBoard[] = [];
    let after: string | null = null;
    for (let page = 1; page <= 10; page++) {
      const q = new URLSearchParams({ per_page: '100', ...(after ? { after } : {}) });
      const res: { body: { number: number; title: string; state?: string; closed_at?: string | null; is_template?: boolean }[]; after: string | null } = await this.call(`/orgs/${encodeURIComponent(organization)}/projectsV2?${q}`, auth);
      out.push(...res.body.filter((b) => b.state !== 'closed' && !b.closed_at && !b.is_template).map((b) => ({ number: b.number, title: b.title })));
      after = res.after;
      if (!after) break;
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  async issues(installationId: number, repo: string, numbers: number[], want: { board?: boolean; pulls?: boolean } = {}) {
    const auth = await this.auth(installationId);
    // GitHub Enterprise has its REST calls under /api/v3 and GraphQL at /api/graphql.
    const address = `${this.config.GITHUB_API_URL.replace(/\/$/, '').replace(/\/v3$/, '')}/graphql`;
    const out: GitHubIssue[] = [];
    const wanted = [...new Set(numbers)];
    for (let i = 0; i < wanted.length; i += ISSUES_AT_ONCE) {
      const part = wanted.slice(i, i + ISSUES_AT_ONCE);
      const { body } = await this.call<GraphQlAnswer>(address, auth, { method: 'POST', body: issuesQuery(repo, part, { board: Boolean(want.board), pulls: Boolean(want.pulls) }) });
      out.push(...readIssues(repo, part, body));
    }
    return out;
  }

  async issuesWith(installationId: number, repo: string, words: string) {
    type Found = { number: number; body: string | null; pull_request?: unknown };
    const auth = await this.auth(installationId);
    const newest = await this.call<Found[]>(`/repos/${repoPath(repo)}/issues?${new URLSearchParams({ state: 'all', sort: 'created', direction: 'desc', per_page: '100' })}`, auth);
    const shown = (list: Found[]) => list.filter((i) => !i.pull_request).map((i) => ({ number: i.number, body: i.body ?? '' }));
    const direct = shown(newest.body);
    // Fewer than a page: those were all there are.
    if (newest.body.length < 100 || direct.some((i) => i.body.includes(words))) return direct;
    const found = await this.call<{ items: Found[] }>(`/search/issues?${new URLSearchParams({ q: `repo:${repo} is:issue in:body "${words}"`, per_page: '100' })}`, auth);
    return shown(found.body.items);
  }

  async createIssue(installationId: number, repo: string, input: { title: string; body: string; labels: string[]; type?: string }) {
    const { body } = await this.call<{ id: number; number: number }>(`/repos/${repoPath(repo)}/issues`, await this.auth(installationId), { method: 'POST', body: input });
    return { id: body.id, number: body.number };
  }

  async updateIssue(installationId: number, repo: string, number: number, { stateReason, ...input }: GitHubIssueInput) {
    await this.call(`/repos/${repoPath(repo)}/issues/${number}`, await this.auth(installationId), { method: 'PATCH', body: { ...input, ...(stateReason ? { state_reason: stateReason } : {}) } });
  }

  async addLabels(installationId: number, repo: string, number: number, labels: string[]) {
    await this.call(`/repos/${repoPath(repo)}/issues/${number}/labels`, await this.auth(installationId), { method: 'POST', body: { labels } });
  }

  async removeLabel(installationId: number, repo: string, number: number, label: string) {
    try {
      await this.call(`/repos/${repoPath(repo)}/issues/${number}/labels/${encodeURIComponent(label)}`, await this.auth(installationId), { method: 'DELETE' });
    } catch (e) {
      // A person took it off already.
      if (!(e instanceof GitHubError && e.code === 'GITHUB_NOT_FOUND')) throw e;
    }
  }

  async setParent(installationId: number, repo: string, parentNumber: number, issueId: number) {
    await this.call(`/repos/${repoPath(repo)}/issues/${parentNumber}/sub_issues`, await this.auth(installationId), { method: 'POST', body: { sub_issue_id: issueId, replace_parent: true } });
  }

  async addToBoard(installationId: number, organization: string, board: number, issueId: number) {
    await this.call(`/orgs/${encodeURIComponent(organization)}/projectsV2/${board}/items`, await this.auth(installationId), { method: 'POST', body: { type: 'Issue', id: issueId } });
  }

  async deleteInstallation(installationId: number) {
    try {
      await this.call(`/app/installations/${installationId}`, `Bearer ${this.jwt()}`, { method: 'DELETE' });
    } catch (e) {
      // Already uninstalled on GitHub: nothing left to do.
      if (!(e instanceof GitHubError && e.code === 'GITHUB_NOT_FOUND')) throw e;
    }
    this.tokens.delete(installationId);
  }

  private async auth(installationId: number) {
    return `token ${await this.installationToken(installationId)}`;
  }

  /** A token that acts as the App inside one company's installation only. */
  protected async installationToken(installationId: number) {
    const cached = this.tokens.get(installationId);
    if (cached && cached.expires - Date.now() > 5 * 60_000) return cached.token;
    const { body } = await this.call<{ token: string; expires_at: string }>(`/app/installations/${installationId}/access_tokens`, `Bearer ${this.jwt()}`, { method: 'POST', body: {} });
    this.tokens.set(installationId, { token: body.token, expires: new Date(body.expires_at).getTime() });
    return body.token;
  }

  private jwt() {
    this.assertConfigured();
    try {
      return appJwt(this.config.GITHUB_APP_ID!, this.config.GITHUB_APP_PRIVATE_KEY!);
    } catch {
      throw new GitHubError('GITHUB_NOT_CONFIGURED', 'The GitHub App key is not valid.');
    }
  }

  private assertConfigured() {
    if (!this.configured()) throw new GitHubError('GITHUB_NOT_CONFIGURED', 'The GitHub App is not set up on this platform.');
  }

  protected async call<T>(path: string, authorization: string, send?: { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown }): Promise<{ body: T; status: number; /** For lists read page by page: where the next one starts. */ after: string | null }> {
    let res: Response;
    try {
      res = await fetch(path.startsWith('/') ? `${this.config.GITHUB_API_URL.replace(/\/$/, '')}${path}` : path, {
        method: send?.method ?? 'GET',
        headers: {
          Authorization: authorization,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'delivery-platform',
          ...(send?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: send?.body !== undefined ? JSON.stringify(send.body) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.config.GITHUB_TIMEOUT_SECONDS * 1000),
      });
    } catch {
      throw new GitHubError('GITHUB_UNREACHABLE', 'GitHub could not be reached.');
    }
    if (res.status === 401) throw new GitHubError('GITHUB_SIGN_IN_FAILED', 'GitHub did not accept the app\u2019s credentials.', 401);
    const wait = await askedToWait(res);
    if (wait) throw new GitHubError('GITHUB_BUSY', 'GitHub asked to wait.', res.status, wait);
    if (res.status === 403) throw new GitHubError('GITHUB_NO_ACCESS', 'The app has no access to this.', 403);
    if (res.status === 404) throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    if (!res.ok) {
      const detail = String(((await res.json().catch(() => ({}))) as { message?: string }).message ?? '').slice(0, 300);
      throw new GitHubError('GITHUB_ERROR', `GitHub answered ${res.status}.${detail ? ` ${detail}` : ''}`, res.status);
    }
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
    return { body: (res.status === 204 ? null : await res.json()) as T, status: res.status, after: next ? new URL(next).searchParams.get('after') : null };
  }
}

/** How long GitHub asks to wait, in seconds; null: this is no such answer. It says so with a 429, or a 403 that looks like a missing permission. */
async function askedToWait(res: Response): Promise<number | null> {
  if (res.status !== 403 && res.status !== 429) return null;
  const after = Number(res.headers.get('retry-after'));
  if (after > 0) return after;
  if (res.headers.get('x-ratelimit-remaining') === '0') return Math.max(60, Math.ceil(Number(res.headers.get('x-ratelimit-reset')) - Date.now() / 1000) || 0);
  const { message } = (await res.clone().json().catch(() => ({}))) as { message?: string };
  return res.status === 429 || /rate limit/i.test(message ?? '') ? 60 : null;
}

interface ReleaseBody {
  id: number;
  tag_name: string;
  name: string | null;
  draft: boolean;
  html_url: string;
}

const toRelease = (r: ReleaseBody): GitHubRelease => ({ id: r.id, tagName: r.tag_name, name: r.name ?? '', draft: r.draft, url: r.html_url });
