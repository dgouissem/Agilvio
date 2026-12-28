import type { AppLanguage } from './languages';
import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export type HandoffMode = 'export' | 'prepare';

/** One hand-off package given out for an approved item (US-520). */
export interface HandoffSummary {
  id: string;
  itemId: string;
  versionNumber: number;
  mode: HandoffMode;
  language: AppLanguage;
  packageVersion: number;
  sources: { itemId: string; code: string; versionNumber: number }[];
  fileName: string;
  /** prepare: where the package was put. */
  target?: { repository: string; branch: string; path: string; url: string } | null;
  createdByName: string | null;
  createdAt: string;
}

export type HandoffFile = HandoffSummary & { content: string };

export interface HandoffState {
  /** The modes this person may use, set per role by the company (US-521). */
  modes: Record<HandoffMode, boolean>;
  approvedVersion: number | null;
  /** Prepare needs the project's repository on GitHub. */
  prepareReady: boolean;
  packages: HandoffSummary[];
}

export type HandoffRoles = Record<HandoffMode, string[]>;

@Injectable({ providedIn: 'root' })
export class HandoffApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  private url(projectId: string, itemId: string) {
    return `${this.api}/projects/${projectId}/items/${itemId}/handoff`;
  }

  state(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<HandoffState>(this.url(projectId, itemId)));
  }

  create(projectId: string, itemId: string, body: { mode: HandoffMode; language?: AppLanguage }) {
    return firstValueFrom(this.http.post<HandoffFile>(this.url(projectId, itemId), body));
  }

  get(projectId: string, itemId: string, id: string) {
    return firstValueFrom(this.http.get<HandoffFile>(`${this.url(projectId, itemId)}/${id}`));
  }

  roles() {
    return firstValueFrom(this.http.get<HandoffRoles>(`${this.api}/tenant/handoff`));
  }

  setRoles(roles: HandoffRoles) {
    return firstValueFrom(this.http.put<HandoffRoles>(`${this.api}/tenant/handoff`, roles));
  }
}
