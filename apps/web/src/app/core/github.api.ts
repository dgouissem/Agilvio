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
  manageUrl: string;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  updatedAt: string;
}

export const GITHUB_STAGES = ['business_request', 'epic', 'feature', 'functional_spec', 'user_story'] as const;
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
    stagePaths: Record<GitHubStage, string>;
    url: string;
    updatedAt: string;
  } | null;
}

@Injectable({ providedIn: 'root' })
export class GitHubApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  connection() {
    return firstValueFrom(this.http.get<{ configured: boolean; connection: GitHubConnection | null }>(`${this.api}/tenant/github`));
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

  mapping(projectId: string) {
    return firstValueFrom(this.http.get<GitHubMappingState>(`${this.api}/projects/${projectId}/github`));
  }

  saveMapping(projectId: string, body: { repositoryId: number; branch?: string; folder?: string }) {
    return firstValueFrom(this.http.put<GitHubMappingState>(`${this.api}/projects/${projectId}/github`, body));
  }

  removeMapping(projectId: string) {
    return firstValueFrom(this.http.delete<void>(`${this.api}/projects/${projectId}/github`));
  }
}
