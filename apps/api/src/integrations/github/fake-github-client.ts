import { createHash } from 'node:crypto';
import { GitHubError, type CiState, type GitHubBoard, type GitHubClient, type GitHubFile, type GitHubInstallation, type GitHubIssue, type GitHubIssueInput, type GitHubIssueType, type GitHubPull, type GitHubPullInfo, type GitHubRelease, type GitHubRepository } from './github-client.js';

/** A stand-in repository: branches point to commits, commits to trees (path to text). */
export interface FakeRepo {
  branches: Map<string, string>;
  commits: Map<string, { tree: string; parent: string | null; message: string }>;
  trees: Map<string, Map<string, string>>;
  pulls: { number: number; branch: string; base: string; title: string; body: string; state: 'open' | 'closed'; merged: boolean }[];
  releases: (GitHubRelease & { body: string; target: string })[];
}

/** An issue as the stand-in holds it. */
export type FakeIssue = Omit<GitHubIssue, 'repositoryId'> & { repo: string };

type FakeInstallation = Omit<GitHubInstallation, 'permissions'> & { permissions?: Record<string, string>; repos: GitHubRepository[]; issueTypes?: GitHubIssueType[]; boards?: GitHubBoard[]; noIssues?: string[] };
/** What companies approved before GitHub Issues: enough to publish documents and link code. */
const PUBLISHING = { metadata: 'read', contents: 'write', pull_requests: 'write', checks: 'read' };

/**
 * A stand-in GitHub for tests and local development (GITHUB_API=fake).
 * Installation 4242 is "acme-bank" with three repositories, 5151 is
 * "globex"; the code "code-<installation id>" proves who installed it.
 */
export class FakeGitHubClient implements GitHubClient {
  readonly calls: { method: string; installationId?: number }[] = [];
  /** `issueTypes`, `boards` and `noIssues` (repositories with issues switched off): F20.1. */
  installations = new Map<number, FakeInstallation>([
    [
      4242,
      {
        id: 4242,
        account: { login: 'acme-bank', type: 'Organization' },
        repositorySelection: 'selected',
        permissions: { ...PUBLISHING, issues: 'write', organization_projects: 'write' },
        issueTypes: [{ id: 1, name: 'Task' }, { id: 2, name: 'Bug' }, { id: 3, name: 'Feature' }],
        boards: [{ number: 7, title: 'Mobile delivery' }],
        repos: [
          { id: 901, fullName: 'acme-bank/delivery-docs', defaultBranch: 'main', private: true },
          { id: 902, fullName: 'acme-bank/mobile-app', defaultBranch: 'main', private: true },
          { id: 903, fullName: 'acme-bank/website', defaultBranch: 'develop', private: false },
        ],
      },
    ],
    [5151, { id: 5151, account: { login: 'globex', type: 'Organization' }, repositorySelection: 'all', permissions: PUBLISHING, repos: [{ id: 951, fullName: 'globex/specs', defaultBranch: 'main', private: true }] }],
  ]);

  /** webOrigin: the stand-in "installs" at once and sends the admin straight back to the platform. */
  constructor(private readonly webOrigin = 'http://localhost:4200') {}

  configured() {
    return true;
  }

  installUrl() {
    return `${this.webOrigin.replace(/\/$/, '')}/settings/github/installed?installation_id=4242&setup_action=install`;
  }

  /** Comes straight back with a code for the installation the state names. */
  authorizeUrl(state: string, redirectUri: string) {
    let installationId = 4242;
    try {
      installationId = Number(JSON.parse(Buffer.from(state.split('.')[0] ?? '', 'base64url').toString()).i) || 4242;
    } catch {
      // Keeps the default.
    }
    return `${redirectUri}?code=code-${installationId}&state=${encodeURIComponent(state)}`;
  }

  async userInstallations(code: string) {
    this.calls.push({ method: 'userInstallations' });
    const m = /^code-(\d+)$/.exec(code);
    if (!m) throw new GitHubError('GITHUB_SIGN_IN_FAILED', 'GitHub did not confirm who installed the app.', 401);
    return [Number(m[1])];
  }

  async installation(installationId: number) {
    this.calls.push({ method: 'installation', installationId });
    const i = this.installations.get(installationId);
    if (!i) throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    return { id: i.id, account: i.account, repositorySelection: i.repositorySelection, permissions: { ...(i.permissions ?? PUBLISHING) } };
  }

  async repositories(installationId: number) {
    this.calls.push({ method: 'repositories', installationId });
    const i = this.installations.get(installationId);
    if (!i) throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    return [...i.repos];
  }

  // ----- F7.2: an in-memory Git -----

  readonly repos = new Map<string, FakeRepo>();
  /** Fails the next n Git calls with this error (to try retries). */
  failGit: { error: GitHubError; times: number } | null = null;

  /** The repository, made on first use with an initial commit on its default branch. */
  repo(fullName: string): FakeRepo {
    let r = this.repos.get(fullName);
    if (!r) {
      const defaultBranch = [...this.installations.values()].flatMap((i) => i.repos).find((x) => x.fullName === fullName)?.defaultBranch ?? 'main';
      r = { branches: new Map(), commits: new Map(), trees: new Map(), pulls: [], releases: [] };
      const tree = this.saveTree(r, new Map([['README.md', `# ${fullName}\n`]]));
      const commit = this.saveCommit(r, { tree, parent: null, message: 'Initial commit' });
      r.branches.set(defaultBranch, commit);
      this.repos.set(fullName, r);
    }
    return r;
  }

  /** The files on a branch, for tests. */
  files(fullName: string, branch: string): Map<string, string> {
    const r = this.repo(fullName);
    const head = r.branches.get(branch);
    return head ? new Map(r.trees.get(r.commits.get(head)!.tree)!) : new Map();
  }

  /** Merges an open pull request, as a person would on GitHub. */
  merge(fullName: string, number: number) {
    const r = this.repo(fullName);
    const pull = r.pulls.find((p) => p.number === number && p.state === 'open');
    if (!pull) throw new Error(`no open pull request ${number}`);
    const head = r.branches.get(pull.branch)!;
    const base = r.branches.get(pull.base)!;
    const files = new Map(r.trees.get(r.commits.get(base)!.tree)!);
    for (const [path, content] of r.trees.get(r.commits.get(head)!.tree)!) files.set(path, content);
    r.branches.set(pull.base, this.saveCommit(r, { tree: this.saveTree(r, files), parent: base, message: `Merge pull request #${number}` }));
    pull.state = 'closed';
    pull.merged = true;
  }

  /** Local development: a little developer work in acme-bank/mobile-app that names items FE-0001 and US-0001. */
  seedDemo() {
    this.addPull('acme-bank/mobile-app', { title: 'FE-0001: card limits screen', branch: 'feature/fe-0001-card-limits' });
    const merged = this.addPull('acme-bank/mobile-app', { title: 'Card limits API client', branch: 'feature/fe-0001-api-client' });
    this.merge('acme-bank/mobile-app', merged);
    this.addBranch('acme-bank/mobile-app', 'spike/us-0001-identity-check');
    this.push('acme-bank/mobile-app', 'feature/fe-0001-card-limits');
    this.push('acme-bank/mobile-app', 'feature/fe-0001-api-client');
    this.setCi('acme-bank/mobile-app', 'feature/fe-0001-card-limits', 'failed');
    this.setCi('acme-bank/mobile-app', 'feature/fe-0001-api-client', 'passed');
    return this;
  }

  /** A developer's branch, made from the default branch (for tests). */
  addBranch(fullName: string, branch: string) {
    const r = this.repo(fullName);
    const base = [...r.branches.values()][0]!;
    r.branches.set(branch, base);
  }

  /** A developer's new commit on a branch: only its head moves (for tests of CI results). */
  push(fullName: string, branch: string) {
    const r = this.repo(fullName);
    const parent = r.branches.get(branch)!;
    const sha = this.saveCommit(r, { tree: r.commits.get(parent)!.tree, parent, message: `Work on ${branch} ${r.commits.size}` });
    r.branches.set(branch, sha);
    return sha;
  }

  /** A developer's pull request, from a new branch (for tests). */
  addPull(fullName: string, input: { title: string; branch: string; base?: string }) {
    const r = this.repo(fullName);
    if (!r.branches.has(input.branch)) this.addBranch(fullName, input.branch);
    const number = r.pulls.length + 1;
    r.pulls.push({ number, branch: input.branch, base: input.base ?? 'main', title: input.title, body: '', state: 'open', merged: false });
    return number;
  }

  /** Closes a pull request without merging, or deletes a branch (for tests). */
  closePull(fullName: string, number: number) {
    const p = this.repo(fullName).pulls.find((x) => x.number === number)!;
    p.state = 'closed';
  }

  deleteBranch(fullName: string, branch: string) {
    this.repo(fullName).branches.delete(branch);
  }

  private gitCall(name: string, repo: string, installationId: number) {
    this.calls.push({ method: name, installationId });
    if (this.failGit && this.failGit.times > 0) {
      this.failGit.times--;
      throw this.failGit.error;
    }
    const i = this.installations.get(installationId);
    if (!i || !i.repos.some((r) => r.fullName === repo)) throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    return this.repo(repo);
  }

  private saveTree(r: FakeRepo, files: Map<string, string>) {
    const sorted = [...files].sort(([a], [b]) => a.localeCompare(b));
    const sha = createHash('sha1').update(JSON.stringify(sorted)).digest('hex');
    r.trees.set(sha, new Map(sorted));
    return sha;
  }

  private saveCommit(r: FakeRepo, c: { tree: string; parent: string | null; message: string }) {
    const sha = createHash('sha1').update(JSON.stringify([c, r.commits.size])).digest('hex');
    r.commits.set(sha, c);
    return sha;
  }

  async branchHead(installationId: number, repo: string, branch: string) {
    return this.gitCall('branchHead', repo, installationId).branches.get(branch) ?? null;
  }

  async commitTree(installationId: number, repo: string, commit: string) {
    const c = this.gitCall('commitTree', repo, installationId).commits.get(commit);
    if (!c) throw new GitHubError('GITHUB_NOT_FOUND', 'No such commit.', 404);
    return c.tree;
  }

  async createTree(installationId: number, repo: string, baseTree: string, files: GitHubFile[]) {
    const r = this.gitCall('createTree', repo, installationId);
    const next = new Map(r.trees.get(baseTree) ?? []);
    for (const f of files) next.set(f.path, f.content);
    return this.saveTree(r, next);
  }

  async createCommit(installationId: number, repo: string, input: { message: string; tree: string; parent: string }) {
    const r = this.gitCall('createCommit', repo, installationId);
    return this.saveCommit(r, { tree: input.tree, parent: input.parent, message: input.message });
  }

  async setBranch(installationId: number, repo: string, branch: string, commit: string, opts: { create: boolean; force?: boolean }) {
    const r = this.gitCall('setBranch', repo, installationId);
    if (opts.create && r.branches.has(branch)) throw new GitHubError('GITHUB_ERROR', 'GitHub answered 422. Reference already exists', 422);
    if (!opts.create && !r.branches.has(branch)) throw new GitHubError('GITHUB_NOT_FOUND', 'No such branch.', 404);
    r.branches.set(branch, commit);
  }

  async openPull(installationId: number, repo: string, branch: string, base: string): Promise<GitHubPull | null> {
    const p = this.gitCall('openPull', repo, installationId).pulls.find((x) => x.branch === branch && x.base === base && x.state === 'open');
    return p ? { number: p.number, url: `https://github.com/${repo}/pull/${p.number}`, state: p.state, merged: p.merged } : null;
  }

  async createPull(installationId: number, repo: string, input: { title: string; body: string; branch: string; base: string }): Promise<GitHubPull> {
    const r = this.gitCall('createPull', repo, installationId);
    const number = r.pulls.length + 1;
    r.pulls.push({ number, branch: input.branch, base: input.base, title: input.title, body: input.body, state: 'open', merged: false });
    return { number, url: `https://github.com/${repo}/pull/${number}`, state: 'open', merged: false };
  }

  // ----- F7.3 -----

  private info(repo: string, p: FakeRepo['pulls'][number]): GitHubPullInfo {
    const headSha = this.repo(repo).branches.get(p.branch);
    return { number: p.number, url: `https://github.com/${repo}/pull/${p.number}`, state: p.state, merged: p.merged, title: p.title, branch: p.branch, ...(headSha ? { headSha } : {}) };
  }

  /** CI results by commit (US-1405); a commit with none set has no checks. */
  readonly ci = new Map<string, CiState>();
  /** Off: the App lacks the "Checks: read" permission, so GitHub answers 403. */
  checksDenied = false;

  /** Sets the CI result of a branch's current commit (for tests). */
  setCi(fullName: string, branch: string, state: CiState) {
    const sha = this.repo(fullName).branches.get(branch);
    if (sha) this.ci.set(sha, state);
  }

  async checks(installationId: number, repo: string, sha: string) {
    this.gitCall('checks', repo, installationId);
    if (this.checksDenied) throw new GitHubError('GITHUB_NO_ACCESS', 'Resource not accessible by integration', 403);
    return this.ci.get(sha) ?? 'none';
  }

  async pulls(installationId: number, repo: string, limit: number) {
    const r = this.gitCall('pulls', repo, installationId);
    return [...r.pulls].reverse().slice(0, limit).map((p) => this.info(repo, p));
  }

  async pull(installationId: number, repo: string, number: number) {
    const p = this.gitCall('pull', repo, installationId).pulls.find((x) => x.number === number);
    return p ? this.info(repo, p) : null;
  }

  async branches(installationId: number, repo: string, limit: number) {
    return [...this.gitCall('branches', repo, installationId).branches.keys()].slice(0, limit);
  }

  // ----- F16.2 -----

  async releases(installationId: number, repo: string) {
    return this.gitCall('releases', repo, installationId).releases.map(({ id, tagName, name, draft, url }) => ({ id, tagName, name, draft, url }));
  }

  async createDraftRelease(installationId: number, repo: string, input: { tag: string; name: string; body: string; target: string }) {
    const r = this.gitCall('createDraftRelease', repo, installationId);
    if (r.releases.some((x) => x.tagName === input.tag && !x.draft)) throw new GitHubError('GITHUB_ERROR', 'GitHub answered 422. Validation Failed: tag_name already_exists', 422);
    const id = 7000 + r.releases.length + 1;
    const release = { id, tagName: input.tag, name: input.name, draft: true, url: `https://github.com/${repo}/releases/tag/untagged-${id}`, body: input.body, target: input.target };
    r.releases.push(release);
    return { id, tagName: release.tagName, name: release.name, draft: true, url: release.url };
  }

  // ----- F20.1 -----

  private withRepo(method: string, repo: string, installationId: number) {
    this.gitCall(method, repo, installationId);
    return this.installations.get(installationId)!;
  }

  async takesIssues(installationId: number, repo: string) {
    return !this.withRepo('takesIssues', repo, installationId).noIssues?.includes(repo);
  }

  async issueTypes(installationId: number, repo: string) {
    return this.withRepo('issueTypes', repo, installationId).issueTypes ?? [];
  }

  async boards(installationId: number, organization: string) {
    this.calls.push({ method: 'boards', installationId });
    const i = this.installations.get(installationId);
    if (i?.account.login !== organization || !i.permissions?.organization_projects) throw new GitHubError('GITHUB_NO_ACCESS', 'The app has no access to this.', 403);
    return i.boards ?? [];
  }

  // ----- F20.2 -----

  readonly stored: FakeIssue[] = [];
  /** What the next calls that write issues answer with instead; "lost": the change is made, but the answer never arrives. */
  readonly failWrites: (GitHubError | 'lost')[] = [];
  /** Reads fail with this while it is set. */
  failReads: GitHubError | null = null;
  private clock = 0;

  /** Later than every earlier change, as GitHub shows it. */
  private now() {
    this.clock = Math.max(Date.now(), this.clock + 1);
    return new Date(this.clock);
  }

  private async writing<T>(method: string, repo: string, installationId: number, change: () => T): Promise<T> {
    this.withRepo(method, repo, installationId);
    const next = this.failWrites.shift();
    if (next instanceof GitHubError) throw next;
    const result = change();
    if (next === 'lost') throw new GitHubError('GITHUB_UNREACHABLE', 'GitHub could not be reached.');
    return result;
  }

  private issueIn(repo: string, number: number) {
    const found = this.stored.find((i) => i.repo === repo && i.number === number);
    if (!found) throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    return found;
  }

  /** What a person changes on GitHub. */
  edit(repo: string, number: number, change: Partial<Pick<FakeIssue, 'title' | 'body' | 'open' | 'assignees' | 'labels' | 'type' | 'pulls'>> & { status?: string }, by = 'Dana Developer') {
    const { status, ...rest } = change;
    const issue = this.issueIn(repo, number);
    Object.assign(issue, rest);
    if (rest.title !== undefined || rest.body !== undefined) issue.changedBy = by;
    // Moving a card does not touch the issue itself.
    if (status) for (const b of issue.boards) b.status = status;
    if (Object.keys(rest).length) issue.updatedAt = this.now();
  }

  async issues(installationId: number, repo: string, numbers: number[], want: { board?: boolean; pulls?: boolean } = {}) {
    const { repos } = this.withRepo('issues', repo, installationId);
    if (this.failReads) throw this.failReads;
    const { id: repositoryId } = repos.find((r) => r.fullName === repo)!;
    return this.stored
      .filter((i) => i.repo === repo && numbers.includes(i.number))
      .map(({ repo: _, ...i }) => ({ ...i, labels: [...i.labels], repositoryId, boards: want.board ? i.boards.map((b) => ({ ...b })) : [], pulls: want.pulls ? i.pulls : [] }));
  }

  async issuesWith(installationId: number, repo: string, words: string) {
    this.withRepo('issuesWith', repo, installationId);
    return this.stored.filter((i) => i.repo === repo && i.body.includes(words)).map((i) => ({ number: i.number, body: i.body }));
  }

  async createIssue(installationId: number, repo: string, input: { title: string; body: string; labels: string[]; type?: string }) {
    return this.writing('createIssue', repo, installationId, () => {
      const id = 9000 + this.stored.length + 1;
      const number = 100 + this.stored.filter((i) => i.repo === repo).length + 1;
      this.stored.push({ id, number, repo, title: input.title, body: input.body, open: true, updatedAt: this.now(), changedBy: null, type: input.type ?? null, labels: [...input.labels], assignees: [], parent: null, boards: [], pulls: [] });
      return { id, number };
    });
  }

  async updateIssue(installationId: number, repo: string, number: number, input: GitHubIssueInput) {
    await this.writing('updateIssue', repo, installationId, () => {
      const { state, stateReason: _, ...rest } = input;
      Object.assign(this.issueIn(repo, number), rest, state ? { open: state === 'open' } : {}, { updatedAt: this.now(), changedBy: 'delivery-platform' });
    });
  }

  async addLabels(installationId: number, repo: string, number: number, labels: string[]) {
    await this.writing('addLabels', repo, installationId, () => {
      const issue = this.issueIn(repo, number);
      issue.labels = [...new Set([...issue.labels, ...labels])];
      issue.updatedAt = this.now();
    });
  }

  async removeLabel(installationId: number, repo: string, number: number, label: string) {
    await this.writing('removeLabel', repo, installationId, () => {
      const issue = this.issueIn(repo, number);
      issue.labels = issue.labels.filter((l) => l !== label);
      issue.updatedAt = this.now();
    });
  }

  async setParent(installationId: number, repo: string, parentNumber: number, issueId: number) {
    await this.writing('setParent', repo, installationId, () => {
      this.issueIn(repo, parentNumber);
      Object.assign(this.stored.find((i) => i.id === issueId)!, { parent: parentNumber, updatedAt: this.now() });
    });
  }

  async addToBoard(installationId: number, organization: string, board: number, issueId: number) {
    if (!(await this.boards(installationId, organization)).some((b) => b.number === board)) throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    this.stored.find((i) => i.id === issueId)!.boards.push({ number: board, status: 'Todo' });
  }

  async deleteInstallation(installationId: number) {
    this.calls.push({ method: 'deleteInstallation', installationId });
    this.installations.delete(installationId);
  }
}
