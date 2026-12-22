import { GitHubError, type GitHubClient, type GitHubInstallation, type GitHubRepository } from './github-client.js';

/**
 * A stand-in GitHub for tests and local development (GITHUB_API=fake).
 * Installation 4242 is "acme-bank" with three repositories, 5151 is
 * "globex"; the code "code-<installation id>" proves who installed it.
 */
export class FakeGitHubClient implements GitHubClient {
  readonly calls: { method: string; installationId?: number }[] = [];
  installations = new Map<number, GitHubInstallation & { repos: GitHubRepository[] }>([
    [
      4242,
      {
        id: 4242,
        account: { login: 'acme-bank', type: 'Organization' },
        repositorySelection: 'selected',
        repos: [
          { id: 901, fullName: 'acme-bank/delivery-docs', defaultBranch: 'main', private: true },
          { id: 902, fullName: 'acme-bank/mobile-app', defaultBranch: 'main', private: true },
          { id: 903, fullName: 'acme-bank/website', defaultBranch: 'develop', private: false },
        ],
      },
    ],
    [5151, { id: 5151, account: { login: 'globex', type: 'Organization' }, repositorySelection: 'all', repos: [{ id: 951, fullName: 'globex/specs', defaultBranch: 'main', private: true }] }],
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
    return { id: i.id, account: i.account, repositorySelection: i.repositorySelection };
  }

  async repositories(installationId: number) {
    this.calls.push({ method: 'repositories', installationId });
    const i = this.installations.get(installationId);
    if (!i) throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    return [...i.repos];
  }
}
