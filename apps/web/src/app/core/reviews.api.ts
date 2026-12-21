import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export type ReviewStatus = 'waiting' | 'pending' | 'approved' | 'changes_requested' | 'rejected' | 'not_needed' | 'cancelled';
export type Decision = 'approve' | 'request_changes' | 'reject';

export interface ReviewPerson {
  id: string;
  userId: string;
  displayName: string | null;
  status: ReviewStatus;
  standIn: boolean;
  reason: string | null;
  askedAt: string | null;
  dueAt: string | null;
  overdue: boolean;
  decidedAt: string | null;
  invitedBy?: string | null;
}

/** The review panel of an item (Epic 3, F3.3). */
export interface ReviewPanelData {
  versionNumber: number;
  status: string;
  /** The latest Submit of this version; null before the first one. */
  round: number | null;
  ruleSetVersion: number | null;
  /** Whether a reason is required for each decision. */
  reasons: Record<Decision, boolean>;
  steps: { position: number; needed: number; afterPrevious: boolean; approved: number; people: ReviewPerson[] }[];
  reviewers: ReviewPerson[];
  me: { canDecide: boolean; dueAt: string | null; canInvite: boolean };
}

export interface MyReview {
  kind: 'approver' | 'reviewer';
  item: { id: string; projectId: string; projectName: string; code: string; title: string; stage: string; status: string };
  versionNumber: number;
  askedAt: string | null;
  dueAt: string | null;
  overdue: boolean;
}

@Injectable({ providedIn: 'root' })
export class ReviewsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  panel(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ReviewPanelData>(`${this.api}/projects/${projectId}/items/${itemId}/reviews`));
  }

  decide(projectId: string, itemId: string, decision: Decision, reason?: string) {
    return firstValueFrom(this.http.post<{ status: string }>(`${this.api}/projects/${projectId}/items/${itemId}/decision`, { decision, reason }));
  }

  invite(projectId: string, itemId: string, userId: string) {
    return firstValueFrom(this.http.post<{ id: string }>(`${this.api}/projects/${projectId}/items/${itemId}/reviewers`, { userId }));
  }

  mine() {
    return firstValueFrom(this.http.get<MyReview[]>(`${this.api}/reviews/mine`));
  }
}
