import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

/** Why a step of the approval rules can't be met (US-305, decision 3). */
export interface ApprovalProblem {
  position: number;
  role: string | null;
  userId: string | null;
  reason: 'NOBODY' | 'ONLY_AUTHORS' | 'NOT_ENOUGH';
  needed?: number;
  found?: number;
}

export interface ApproverStep {
  position: number;
  role: string | null;
  userId: string | null;
  needed: number;
  afterPrevious: boolean;
  approvers: { userId: string; displayName: string; standIn: boolean }[];
}

export interface Approvers {
  ruleSetVersion: number;
  steps: ApproverStep[];
  problems: ApprovalProblem[];
  /** Who can fix it: the project's admins. */
  askNames: string[];
}

@Injectable({ providedIn: 'root' })
export class ApprovalsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  forItem(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<Approvers>(`${this.api}/projects/${projectId}/items/${itemId}/approvers`));
  }

  projectCheck(projectId: string) {
    return firstValueFrom(
      this.http.get<{ ruleSetVersion: number; stages: { stage: string; problems: ApprovalProblem[] }[] }>(`${this.api}/projects/${projectId}/approval-check`),
    );
  }
}
