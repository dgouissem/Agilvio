import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { CheckResult, DraftInput, FormDefinition, ItemDetail, ItemFileInfo, ItemSummary, TenantLists } from './items.models';

@Injectable({ providedIn: 'root' })
export class ItemsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;
  private choiceLists?: Promise<Record<string, readonly string[]>>;

  list(projectId: string) {
    return firstValueFrom(this.http.get<ItemSummary[]>(`${this.api}/projects/${projectId}/items`));
  }

  create(projectId: string, body: { stage: string; title: string }) {
    return firstValueFrom(this.http.post<ItemSummary>(`${this.api}/projects/${projectId}/items`, body));
  }

  get(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemDetail>(`${this.api}/projects/${projectId}/items/${itemId}`));
  }

  saveDraft(projectId: string, itemId: string, body: DraftInput) {
    return firstValueFrom(
      this.http.put<{ revision: number; data: Record<string, unknown>; savedAt: string }>(`${this.api}/projects/${projectId}/items/${itemId}/draft`, body),
    );
  }

  /** Runs the checks on Submit against the saved draft. */
  check(projectId: string, itemId: string) {
    return firstValueFrom(this.http.post<CheckResult>(`${this.api}/projects/${projectId}/items/${itemId}/check`, {}));
  }

  upload(projectId: string, itemId: string, file: File) {
    const body = new FormData();
    body.append('file', file, file.name);
    return firstValueFrom(this.http.post<ItemFileInfo>(`${this.api}/projects/${projectId}/items/${itemId}/files`, body));
  }

  /** A download link valid for a few minutes. */
  fileLink(projectId: string, itemId: string, fileId: string) {
    return firstValueFrom(this.http.get<{ url: string }>(`${this.api}/projects/${projectId}/items/${itemId}/files/${fileId}`));
  }

  /** Platform choice lists never change while the app runs: loaded once. */
  choices() {
    this.choiceLists ??= firstValueFrom(
      this.http.get<{ forms: FormDefinition[]; choiceLists: Record<string, readonly string[]> }>(`${this.api}/forms`),
    ).then((r) => r.choiceLists);
    return this.choiceLists;
  }

  lists() {
    return firstValueFrom(this.http.get<TenantLists>(`${this.api}/tenant/lists`));
  }

  saveList(key: string, entries: { key?: string; label: string }[]) {
    return firstValueFrom(this.http.put<TenantLists>(`${this.api}/tenant/lists/${key}`, { entries }));
  }
}
