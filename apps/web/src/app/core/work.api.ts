import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { ItemStatus } from './items.models';
import type { ProjectTool } from './project-tools.api';

export interface ItemRef {
  id: string;
  projectId: string;
  code: string;
  title: string;
  stage: string;
  status: ItemStatus;
  ownerName?: string | null;
  projectName?: string;
  /** US-605 and US-1807: its ticket in the project's tool, on the dashboard. */
  ticket?: { tool: ProjectTool; id: string; url: string; state?: string | null; sprint?: string | null; assignee?: string | null } | null;
  /** US-801: its published file on GitHub. */
  gitHub?: { url: string } | null;
}

/** US-801: the project's connected tools and the health of their syncs. */
export interface DashboardConnections {
  projectTool: { tool: ProjectTool; connected: boolean; project: string; url: string | null; items: number; lastReadAt: string | null } | null;
  gitHub: {
    connected: boolean;
    repository: string;
    url: string;
    published: number;
    openPublishPulls: number;
    pulls: { open: number; merged: number; closed: number };
    branches: number;
    codeScannedAt: string | null;
  } | null;
  sync: { failed: number; waiting: number; lastSucceededAt: string | null };
}

export type NavigatorStage =
  | { stage: string; number: number; later: true }
  | {
      stage: string;
      number: number;
      later: false;
      total: number;
      byStatus: Record<ItemStatus, number>;
      /** Every required field has a value; not the same as approved. */
      filledIn: number;
      approved: number;
      blocked: number;
      done: boolean;
    };

/** Open defects by severity (US-1507). */
export interface DefectCounts {
  total: number;
  critical: number;
  major: number;
  minor: number;
}

/** The project dashboard (US-408) and its 12-stage navigator (US-409). */
export interface Dashboard {
  totals: { items: number; approved: number; inReview: number; blocked: number; overdueReviews: number; inTool: number; syncFailures: number; storiesWithoutDesign?: number; criteriaWithoutCase?: number; requirementsWithoutComponent?: number; openDefects?: DefectCounts; featuresReleased?: number; featuresInNoRelease?: number; storiesWithoutImplementation?: number; casesWithoutResult?: number };
  navigator: NavigatorStage[];
  /** US-608: items on the tool's board, by its state. */
  boardStates?: Record<string, number>;
  connections?: DashboardConnections;
  blocked: (ItemRef & { reason: string; since: string | null })[];
  overdueReviews: { item: ItemRef; reviewerName: string | null; kind: 'approver' | 'reviewer'; dueAt: string }[];
  /** US-906: approved stories no approved design covers yet (first 50). */
  storiesWithoutDesign?: (ItemRef & { feature: { id: string; code: string } | null })[];
  /** US-1304: acceptance criteria of approved stories no test case checks, and approved requirements no component covers. */
  criteriaWithoutCase?: { story: ItemRef; ref: string; text: string }[];
  requirementsWithoutComponent?: { spec: ItemRef; ref: string; text: string }[];
  /** US-1507: Features with open defects, the most critical first (first 50). */
  openDefects?: ({ feature: ItemRef } & DefectCounts)[];
  /** US-1703 / US-1704: approved Features no release covers, stories not built, cases without a result. */
  featuresInNoRelease?: ItemRef[];
  storiesWithoutImplementation?: (ItemRef & { feature: { id: string; code: string } | null })[];
  casesWithoutResult?: { run: ItemRef; caseId: string; title: string }[];
  /** US-1607: the latest approved releases and how many items each covers. */
  releases?: { release: ItemRef; name: string; releasedAt: string; items: number }[];
  recent: { item: ItemRef; action: string; versionNumber: number; toStatus: ItemStatus | null; actorName: string | null; at: string }[];
}

/** One line of My work (US-410). */
export interface WorkEntry {
  type: 'approve' | 'review' | 'draft' | 'rework' | 'mention';
  item: ItemRef & { projectName: string };
  dueAt: string | null;
  overdue: boolean;
  at: string | null;
  commentId?: string | null;
  actorName?: string | null;
}

export interface SearchQuery {
  q?: string;
  projectId?: string;
  stage?: string;
  status?: string;
  ownerId?: string;
  tag?: string;
  blocked?: boolean;
  page: number;
  pageSize: number;
}

export interface SearchResult {
  total: number;
  page: number;
  pageSize: number;
  items: (ItemRef & { projectName: string; blockedReason: string | null; updatedAt: string })[];
}

@Injectable({ providedIn: 'root' })
export class WorkApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  dashboard(projectId: string) {
    return firstValueFrom(this.http.get<Dashboard>(`${this.api}/projects/${projectId}/dashboard`));
  }

  myWork() {
    return firstValueFrom(this.http.get<WorkEntry[]>(`${this.api}/me/work`));
  }

  search(query: SearchQuery) {
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '' && v !== null) params[k] = String(v);
    return firstValueFrom(this.http.get<SearchResult>(`${this.api}/items/search`, { params }));
  }
}
