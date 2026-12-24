import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { CheckResult, DerivedOption, DraftInput, VersionDetail, FormDefinition, ItemDetail, ItemFileInfo, ItemSummary, LinkCheck, TenantLists } from './items.models';

/** Another test strategy of the project and its cases, ready to copy (US-1204). */
export interface CopyableTestCases {
  id: string;
  code: string;
  title: string;
  cases: Record<string, unknown>[];
}

@Injectable({ providedIn: 'root' })
export class ItemsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;
  private choiceLists?: Promise<Record<string, readonly string[]>>;

  list(projectId: string) {
    return firstValueFrom(this.http.get<ItemSummary[]>(`${this.api}/projects/${projectId}/items`));
  }

  create(projectId: string, body: { stage: string; title: string; parentId?: string }) {
    return firstValueFrom(this.http.post<ItemSummary>(`${this.api}/projects/${projectId}/items`, body));
  }

  get(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemDetail>(`${this.api}/projects/${projectId}/items/${itemId}`));
  }

  /** Choices from linked items for the saved draft (US-403 to US-405). */
  options(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<Record<string, DerivedOption[]>>(`${this.api}/projects/${projectId}/items/${itemId}/options`));
  }

  /** US-1503: what a JUnit XML report gives for a test run's cases; nothing is saved. */
  junit(projectId: string, itemId: string, xml: string) {
    return firstValueFrom(
      this.http.post<JUnitMatch>(`${this.api}/projects/${projectId}/items/${itemId}/junit`, xml, { headers: { 'Content-Type': 'application/xml' } }),
    );
  }

  copyableTestCases(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<CopyableTestCases[]>(`${this.api}/projects/${projectId}/items/${itemId}/copyable-test-cases`));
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

  submit(projectId: string, itemId: string, body: { revision: number; comment?: string; acceptWarnings?: boolean }) {
    return firstValueFrom(this.http.post<{ status: string }>(`${this.item(projectId, itemId)}/submit`, body));
  }

  withdraw(projectId: string, itemId: string, comment?: string) {
    return firstValueFrom(this.http.post<{ status: string }>(`${this.item(projectId, itemId)}/withdraw`, { comment }));
  }

  reopen(projectId: string, itemId: string, comment?: string) {
    return firstValueFrom(this.http.post<{ status: string; versionNumber: number }>(`${this.item(projectId, itemId)}/reopen`, { comment }));
  }

  block(projectId: string, itemId: string, reason: string) {
    return firstValueFrom(this.http.put(`${this.item(projectId, itemId)}/blocked`, { reason }));
  }

  unblock(projectId: string, itemId: string) {
    return firstValueFrom(this.http.delete(`${this.item(projectId, itemId)}/blocked`));
  }

  version(projectId: string, itemId: string, number: number) {
    return firstValueFrom(this.http.get<VersionDetail>(`${this.item(projectId, itemId)}/versions/${number}`));
  }

  private item(projectId: string, itemId: string) {
    return `${this.api}/projects/${projectId}/items/${itemId}`;
  }

  upload(projectId: string, itemId: string, file: File) {
    const body = new FormData();
    body.append('file', file, file.name);
    return firstValueFrom(this.http.post<ItemFileInfo>(`${this.api}/projects/${projectId}/items/${itemId}/files`, body));
  }

  /** US-903: the last answer of each design link of an item. */
  linkChecks(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<{ checks: LinkCheck[] }>(`${this.item(projectId, itemId)}/link-checks`));
  }

  /** US-903: ask once whether a saved link answers. */
  checkLink(projectId: string, itemId: string, url: string) {
    return firstValueFrom(this.http.post<LinkCheck>(`${this.item(projectId, itemId)}/link-checks`, { url }));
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

  /** The company's branch name pattern for development plans (US-1103). */
  branchPattern() {
    return firstValueFrom(this.http.get<{ pattern: string }>(`${this.api}/tenant/branch-pattern`));
  }

  saveBranchPattern(pattern: string) {
    return firstValueFrom(this.http.put<{ pattern: string }>(`${this.api}/tenant/branch-pattern`, { pattern }));
  }

  saveList(key: string, entries: { key?: string; label: string }[]) {
    return firstValueFrom(this.http.put<TenantLists>(`${this.api}/tenant/lists/${key}`, { entries }));
  }
}

/** US-1503: tests of a JUnit report matched to a test run's cases by TC number. */
export interface JUnitMatch {
  tests: number;
  matched: { case: string; result: 'passed' | 'failed' | 'not_run'; tests: string[] }[];
  unmatched: string[];
}
