import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export interface JiraSite {
  id: string;
  name: string;
  url: string;
}

/** The company's Jira Cloud site (US-1901). */
export interface JiraConnection {
  id: string;
  status: 'active' | 'disconnected';
  /** Null: the approval covers several sites and none is chosen yet. */
  site: JiraSite | null;
  sites: JiraSite[];
  approvedAt: string;
  /** US-1902: Jira no longer accepts the approval. */
  approvalNeeded: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  updatedAt: string;
}
export interface JiraState {
  configured: boolean;
  connection: JiraConnection | null;
  /** US-1911: calls to Jira this hour and in the last 24 hours; only when the page is loaded. */
  usage?: { hour: JiraUsage; day: JiraUsage };
}
export interface JiraUsage {
  calls: number;
  /** What they take from Jira's hourly allowance. */
  points: number;
  /** Times Jira asked to wait. */
  refused: number;
}

@Injectable({ providedIn: 'root' })
export class JiraApi {
  private readonly http = inject(HttpClient);
  private readonly url = `${APP_SETTINGS.apiUrl}/tenant/jira`;

  connection() {
    return firstValueFrom(this.http.get<JiraState>(this.url));
  }

  /** Atlassian's page, where the admin approves the platform's app. */
  authorize() {
    return firstValueFrom(this.http.post<{ url: string }>(`${this.url}/authorize`, {}));
  }

  finish(code: string, state: string) {
    return firstValueFrom(this.http.post<JiraState>(`${this.url}/finish`, { code, state }));
  }

  chooseSite(siteId: string) {
    return firstValueFrom(this.http.put<JiraState>(`${this.url}/site`, { siteId }));
  }

  test() {
    return firstValueFrom(this.http.post<{ ok: boolean; code: string | null; projects: number }>(`${this.url}/test`, {}));
  }

  disconnect() {
    return firstValueFrom(this.http.delete<JiraState>(this.url));
  }
}
