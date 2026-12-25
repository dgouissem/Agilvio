import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export interface GitHubRepository {
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

/** The company's installation of the platform's GitHub App (US-701). */
export interface GitHubConnection {
  id: string;
  status: 'active' | 'disconnected';
  installationId: number;
  account: string;
  accountType: string;
  repositorySelection: 'all' | 'selected' | string;
  repositories: GitHubRepository[];
  /** Decision Q4: how approved files reach the repository. */
  publishMethod: PublishMethod;
  manageUrl: string;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  updatedAt: string;
}

/** US-2001: GitHub Issues as a project tool, on the same connection. */
export interface GitHubIssuesState {
  on: boolean;
  /** Whether the permission is approved on GitHub; null: not looked up yet. */
  approved: boolean | null;
  /** The organisation's boards may be used too. */
  boards: boolean | null;
  /** Where an owner accepts the permissions; null: GitHub is not connected. */
  approveUrl: string | null;
}

export type PublishMethod = 'pull_request' | 'direct';

/** US-706: the item's file on GitHub and its last publish. */
export interface ItemGitHub {
  mapped: boolean;
  repository: string | null;
  approvedVersion: number | null;
  published: {
    version: number | null;
    path: string;
    url: string;
    method: PublishMethod | null;
    publishedAt: string | null;
    pull: { number: number; url: string; state: string | null } | null;
    /** US-1606: a release's draft on GitHub. */
    release?: { url: string; tag: string | null } | null;
  } | null;
  job: { id: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'resolved' | string; errorCode: string | null; errorMessage: string | null; attempts: number; nextRunAt: string | null } | null;
  canRetry: boolean;
}

export const GITHUB_STAGES = [
  'business_request',
  'epic',
  'feature',
  'functional_spec',
  'user_story',
  'ux_ui_design',
  'technical_spec',
  'development_preparation',
  'test_strategy',
  'implementation',
  'qa_validation',
  'acceptance_release',
] as const;
export type GitHubStage = (typeof GITHUB_STAGES)[number];

/** US-702: where a project's documents live on GitHub. */
export interface GitHubMappingState {
  connected: boolean;
  account: string | null;
  repositories: GitHubRepository[];
  suggestedFolder: string;
  stageFolders: Record<GitHubStage, string>;
  mapping: {
    repositoryId: number;
    repositoryFullName: string;
    branch: string;
    folder: string;
    publishPrompts: boolean;
    promptsPublishedAt: string | null;
    /** US-707: chosen repositories that hold the project's code. */
    codeRepositories: { id: number; fullName: string }[];
    codeScannedAt: string | null;
    stagePaths: Record<GitHubStage, string>;
    url: string;
    updatedAt: string;
  } | null;
}

/** US-707/US-708: a branch or pull request linked to an item. */
export interface CodeLink {
  id: string;
  kind: 'pull' | 'branch';
  repository: string;
  branch: string;
  number: number | null;
  title: string | null;
  url: string;
  /** open | merged | closed (pull request); active | deleted (branch) */
  state: string;
  source: 'auto' | 'manual' | 'issue';
  /** US-1405: the CI result of a pull request's head commit; null when not read yet (and for branches). */
  ci: 'passed' | 'failed' | 'running' | 'none' | null;
  stateChangedAt: string;
  lastSeenAt: string;
}

export interface ItemCode {
  mapped: boolean;
  code: string;
  repositories: string[];
  scannedAt: string | null;
  links: CodeLink[];
  canLink: boolean;
}

@Injectable({ providedIn: 'root' })
export class GitHubApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  connection() {
    return firstValueFrom(this.http.get<{ configured: boolean; connection: GitHubConnection | null }>(`${this.api}/tenant/github`));
  }

  issuesState() {
    return firstValueFrom(this.http.get<GitHubIssuesState>(`${this.api}/tenant/github/issues`));
  }

  /** Looks up what is approved on GitHub, and turns it on when that is enough. */
  issuesOn() {
    return firstValueFrom(this.http.post<GitHubIssuesState>(`${this.api}/tenant/github/issues`, {}));
  }

  issuesOff() {
    return firstValueFrom(this.http.delete<GitHubIssuesState>(`${this.api}/tenant/github/issues`));
  }

  install() {
    return firstValueFrom(this.http.post<{ url: string }>(`${this.api}/tenant/github/install`, {}));
  }

  authorize(installationId: number) {
    return firstValueFrom(this.http.post<{ url: string }>(`${this.api}/tenant/github/authorize`, { installationId }));
  }

  repositories() {
    return firstValueFrom(this.http.get<{ repositories: (GitHubRepository & { chosen: boolean })[]; missing: GitHubRepository[] }>(`${this.api}/tenant/github/repositories`));
  }

  chooseRepositories(repositoryIds: number[]) {
    return firstValueFrom(this.http.put<GitHubConnection>(`${this.api}/tenant/github/repositories`, { repositoryIds }));
  }

  test() {
    return firstValueFrom(this.http.post<{ ok: boolean; code: string | null; message: string; visible: number; chosen: number; missing: string[] }>(`${this.api}/tenant/github/test`, {}));
  }

  disconnect() {
    return firstValueFrom(this.http.delete<GitHubConnection>(`${this.api}/tenant/github`));
  }

  setPublishMethod(method: PublishMethod) {
    return firstValueFrom(this.http.put<{ configured: boolean; connection: GitHubConnection | null }>(`${this.api}/tenant/github/publishing`, { method }));
  }

  forItem(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemGitHub>(`${this.api}/projects/${projectId}/items/${itemId}/github`));
  }

  retry(projectId: string, jobId: string) {
    return firstValueFrom(this.http.post<unknown>(`${this.api}/projects/${projectId}/sync-jobs/${jobId}/retry`, {}));
  }

  publishAll(projectId: string) {
    return firstValueFrom(this.http.post<{ queued: number; upToDate: number }>(`${this.api}/projects/${projectId}/github/publish`, {}));
  }

  publishPrompts(projectId: string) {
    return firstValueFrom(this.http.post<{ jobId: string }>(`${this.api}/projects/${projectId}/github/prompts`, {}));
  }

  mapping(projectId: string) {
    return firstValueFrom(this.http.get<GitHubMappingState>(`${this.api}/projects/${projectId}/github`));
  }

  saveMapping(projectId: string, body: { repositoryId: number; branch?: string; folder?: string; publishPrompts?: boolean }) {
    return firstValueFrom(this.http.put<GitHubMappingState>(`${this.api}/projects/${projectId}/github`, body));
  }

  removeMapping(projectId: string) {
    return firstValueFrom(this.http.delete<void>(`${this.api}/projects/${projectId}/github`));
  }

  codeLinks(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemCode>(`${this.api}/projects/${projectId}/items/${itemId}/code-links`));
  }

  addCodeLink(projectId: string, itemId: string, url: string) {
    return firstValueFrom(this.http.post<CodeLink>(`${this.api}/projects/${projectId}/items/${itemId}/code-links`, { url }));
  }

  removeCodeLink(projectId: string, itemId: string, linkId: string) {
    return firstValueFrom(this.http.delete<void>(`${this.api}/projects/${projectId}/items/${itemId}/code-links/${linkId}`));
  }

  scan(projectId: string) {
    return firstValueFrom(this.http.post<{ repositories: string[]; linked: number; updated: number; scannedAt: string }>(`${this.api}/projects/${projectId}/github/scan`, {}));
  }

  saveCodeRepositories(projectId: string, repositoryIds: number[]) {
    return firstValueFrom(this.http.put<{ codeRepositories: { id: number; fullName: string }[] }>(`${this.api}/projects/${projectId}/github/code-repositories`, { repositoryIds }));
  }
}
