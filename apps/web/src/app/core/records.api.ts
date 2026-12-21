import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export type RecordKind = 'risk' | 'dependency' | 'decision';
export type Level = 'low' | 'medium' | 'high';

/** A risk, dependency or decision of a project (US-407). */
export interface ProjectRecord {
  id: string;
  kind: RecordKind;
  code: string;
  title: string;
  description: string | null;
  status: 'open' | 'closed';
  ownerId: string | null;
  ownerName: string | null;
  likelihood: Level | null;
  impact: Level | null;
  mitigation: string | null;
  /** Dependency: needed by. Decision: decided on. Risk: review by. */
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ItemRecords {
  direct: ProjectRecord[];
  /** Linked to a parent item, shown here too. */
  inherited: (ProjectRecord & { via: { id: string; code: string; title: string }[] })[];
  canEdit: boolean;
}

export type RecordInput = Partial<Pick<ProjectRecord, 'title' | 'description' | 'ownerId' | 'likelihood' | 'impact' | 'mitigation' | 'dueDate'>> & {
  status?: 'open' | 'closed';
};

@Injectable({ providedIn: 'root' })
export class RecordsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  private item(projectId: string, itemId: string) {
    return `${this.api}/projects/${projectId}/items/${itemId}/records`;
  }

  forItem(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemRecords>(this.item(projectId, itemId)));
  }

  list(projectId: string) {
    return firstValueFrom(this.http.get<(ProjectRecord & { items: { id: string; code: string }[] })[]>(`${this.api}/projects/${projectId}/records`));
  }

  create(projectId: string, itemId: string, body: RecordInput & { kind: RecordKind; title: string }) {
    return firstValueFrom(this.http.post<ProjectRecord>(this.item(projectId, itemId), body));
  }

  update(projectId: string, recordId: string, body: RecordInput) {
    return firstValueFrom(this.http.patch<ProjectRecord>(`${this.api}/projects/${projectId}/records/${recordId}`, body));
  }

  link(projectId: string, itemId: string, recordId: string) {
    return firstValueFrom(this.http.post<{ linked: boolean }>(`${this.item(projectId, itemId)}/${recordId}`, {}));
  }

  unlink(projectId: string, itemId: string, recordId: string) {
    return firstValueFrom(this.http.delete<{ linked: boolean }>(`${this.item(projectId, itemId)}/${recordId}`));
  }
}
