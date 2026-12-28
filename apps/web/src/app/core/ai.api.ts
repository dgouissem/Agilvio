import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { AppLanguage } from './languages';

export interface AiProviderInfo {
  id: string;
  label: string;
  model: string;
  region: string;
  dataTermsUrl: string | null;
  dataTermsVersion: string;
}

export interface AcceptedTerms {
  provider: string;
  model: string;
  region: string;
  termsVersion: string;
  acceptedBy: string;
  acceptedAt: string;
}

/** This month's AI spending against the company's limit (US-519). */
export interface AiUsage {
  month: string;
  spentEur: number;
  limitEur: number;
  warning: boolean;
  paused: boolean;
}

/** The company's writing style for AI help (US-509). */
export interface AiStyle {
  tone: 'plain' | 'formal' | 'friendly';
  detail: 'brief' | 'standard' | 'detailed';
  /** translation: the approved word in the other language, empty when there is none (US-515). */
  glossary: { term: string; meaning: string; translation: string }[];
}

export interface AiStatus {
  /** false when the platform has no AI provider set up. */
  configured: boolean;
  provider: AiProviderInfo | null;
  enabled: boolean;
  acceptedTerms: AcceptedTerms | null;
  usage: AiUsage;
  style: AiStyle;
}

/** Whether AI help is offered in a project now, and why not. */
export interface AiAvailability {
  available: boolean;
  reason: string | null;
  usage: AiUsage;
}

/** What the AI was shown. */
export interface AiSource {
  kind: 'item_version' | 'item_draft' | 'knowledge_centre' | 'none';
  id?: string;
  code?: string;
  versionNumber?: number;
}

/** What the AI proposed for an item (US-508); open until the person decides. */
export interface AiSuggestion {
  id: string;
  kind: 'draft' | 'improve' | 'complete' | 'translate' | 'test_cases';
  /** improve: how to rewrite; translate: the language it goes into. */
  mode: 'clearer' | 'shorter' | 'more_precise' | AppLanguage | null;
  aiRequestId: string;
  versionNumber: number;
  contentLanguage: string;
  fieldKeys: string[];
  original: Record<string, unknown>;
  proposed: Record<string, unknown>;
  openQuestions: string[];
  sources: AiSource[];
  status: string;
  createdAt: string;
}

export interface AiDecision {
  id: string;
  status: 'accepted' | 'partly_accepted' | 'rejected';
  acceptedFields: string[];
  edited: boolean;
  applied: Record<string, unknown> | null;
  /** A translation: the item's language from now on, and whether an approved item is reopened first (US-515). */
  contentLanguage?: AppLanguage;
  newVersion?: boolean;
}

/** What the AI quality review found (US-510). */
export interface AiFinding {
  id: string;
  versionNumber: number;
  kind: 'missing' | 'vague' | 'contradictory' | 'duplicate' | 'glossary';
  field: string | null;
  text: string;
  suggestion: string | null;
  status: string;
  createdAt: string;
}

/** US-512 */
export interface AiComparison {
  notCovered: { text: string; parentCode: string | null }[];
  notInParent: { text: string; field: string | null }[];
  sources: AiSource[];
  usage: AiUsage;
}

/** US-513 */
export interface AiCommentSummary {
  commentCount: number;
  points: { text: string; commentIds: string[] }[];
  usage: AiUsage;
}

/** US-1709: a test run in short; read-only. */
export interface AiTestRunSummary {
  summary: string;
  failed: { case: string; defect?: string; text: string }[];
  atRisk: { story: string; text: string }[];
  retest: { case: string; text: string }[];
  usage: AiUsage;
}

export type ImproveMode = 'clearer' | 'shorter' | 'more_precise';

export interface AiReportLine {
  requests: number;
  costEur: number;
  inputTokens: number;
  outputTokens: number;
}

export interface AiReportRequest {
  id: string;
  createdAt: string;
  personName: string | null;
  projectName: string | null;
  itemCode: string | null;
  purpose: string;
  promptId: string;
  promptVersion: number;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costEur: number;
  outcome: string;
  errorCode: string | null;
}

/** Who used AI on what, for one month (US-517). */
export interface AiReport {
  month: string;
  total: AiReportLine;
  usage: AiUsage;
  byPerson: (AiReportLine & { userId: string; name: string | null })[];
  byProject: (AiReportLine & { projectId: string | null; name: string | null })[];
  byPurpose: (AiReportLine & { purpose: string })[];
  byOutcome: (AiReportLine & { outcome: string })[];
  requests: AiReportRequest[];
}

/** AI set-up for tenant admins (US-503). */
@Injectable({ providedIn: 'root' })
export class AiApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  status() {
    return firstValueFrom(this.http.get<AiStatus>(`${this.api}/tenant/ai`));
  }

  /** Switching on needs the data terms version the admin was shown. */
  setCompany(enabled: boolean, termsVersion?: string) {
    return firstValueFrom(this.http.put<AiStatus>(`${this.api}/tenant/ai`, { enabled, termsVersion }));
  }

  test() {
    return firstValueFrom(this.http.post<{ ok: boolean; provider: string; model: string }>(`${this.api}/tenant/ai/test`, {}));
  }

  setLimit(monthlyLimitEur: number) {
    return firstValueFrom(this.http.put<AiStatus>(`${this.api}/tenant/ai/limit`, { monthlyLimitEur }));
  }

  report(month?: string) {
    const params: Record<string, string> = month ? { month } : {};
    return firstValueFrom(this.http.get<AiReport>(`${this.api}/tenant/ai/report`, { params }));
  }

  usage() {
    return firstValueFrom(this.http.get<AiUsage>(`${this.api}/tenant/ai/usage`));
  }

  setStyle(style: AiStyle) {
    return firstValueFrom(this.http.put<AiStyle>(`${this.api}/tenant/ai/style`, style));
  }

  availability(projectId: string) {
    return firstValueFrom(this.http.get<AiAvailability>(`${this.api}/projects/${projectId}/ai`));
  }

  /** US-505: what a stage or field needs, in the person's language. */
  explain(projectId: string, body: { stage: string; field?: string; question?: string; language: string }) {
    return firstValueFrom(this.http.post<{ text: string; usage: AiUsage }>(`${this.api}/projects/${projectId}/ai/explain`, body));
  }

  /** US-506: no fields drafts every empty text field. */
  draft(projectId: string, itemId: string, body: { fields?: string[]; replaces?: string }) {
    return firstValueFrom(this.http.post<AiSuggestion>(`${this.api}/projects/${projectId}/items/${itemId}/ai/draft`, body));
  }

  /** US-507 */
  improve(projectId: string, itemId: string, body: { field: string; text: string; mode: ImproveMode; replaces?: string }) {
    return firstValueFrom(this.http.post<AiSuggestion>(`${this.api}/projects/${projectId}/items/${itemId}/ai/improve`, body));
  }

  suggestions(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<AiSuggestion[]>(`${this.api}/projects/${projectId}/items/${itemId}/ai/suggestions`));
  }

  /** US-508: accept all or part (possibly edited) or reject. */
  /** US-515: the item's text in the other language, as a suggestion. */
  translate(projectId: string, itemId: string, body: { to: AppLanguage; replaces?: string }) {
    return firstValueFrom(this.http.post<AiSuggestion & { untranslated: string[] }>(this.itemUrl(projectId, itemId, 'translate'), body));
  }

  decide(projectId: string, itemId: string, suggestionId: string, body: { decision: 'accept' | 'reject'; fields?: string[]; values?: Record<string, unknown>; rows?: number[] }) {
    return firstValueFrom(
      this.http.post<AiDecision>(`${this.api}/projects/${projectId}/items/${itemId}/ai/suggestions/${suggestionId}/decision`, body),
    );
  }

  private itemUrl(projectId: string, itemId: string, path: string) {
    return `${this.api}/projects/${projectId}/items/${itemId}/ai/${path}`;
  }

  /** US-510 */
  review(projectId: string, itemId: string, language: string) {
    return firstValueFrom(this.http.post<{ findings: AiFinding[]; usage: AiUsage }>(this.itemUrl(projectId, itemId, 'review'), { language }));
  }

  findings(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<AiFinding[]>(this.itemUrl(projectId, itemId, 'findings')));
  }

  dismissFinding(projectId: string, itemId: string, findingId: string, reason: string) {
    return firstValueFrom(this.http.post<{ id: string }>(this.itemUrl(projectId, itemId, `findings/${findingId}/dismiss`), { reason }));
  }

  /** US-511 */
  complete(projectId: string, itemId: string, body: { replaces?: string } = {}) {
    return firstValueFrom(this.http.post<AiSuggestion>(this.itemUrl(projectId, itemId, 'complete'), body));
  }

  /** US-1309: test cases proposed from the acceptance criteria of the Feature's stories (or one story, by code). */
  testCases(projectId: string, itemId: string, body: { story?: string; replaces?: string } = {}) {
    return firstValueFrom(this.http.post<AiSuggestion>(this.itemUrl(projectId, itemId, 'test-cases'), body));
  }

  /** US-512 */
  compare(projectId: string, itemId: string, language: string) {
    return firstValueFrom(this.http.post<AiComparison>(this.itemUrl(projectId, itemId, 'compare'), { language }));
  }

  /** US-513 */
  summariseComments(projectId: string, itemId: string, language: string) {
    return firstValueFrom(this.http.post<AiCommentSummary>(this.itemUrl(projectId, itemId, 'comments-summary'), { language }));
  }

  /** US-1709 */
  testRunSummary(projectId: string, itemId: string, language: string) {
    return firstValueFrom(this.http.post<AiTestRunSummary>(this.itemUrl(projectId, itemId, 'test-run-summary'), { language }));
  }

  /** US-514 */
  explainChecks(projectId: string, itemId: string, language: string, findings: { check: string; field: string; severity: 'error' | 'warning' }[]) {
    return firstValueFrom(
      this.http.post<{ explanations: (string | null)[] }>(this.itemUrl(projectId, itemId, 'explain-checks'), { language, findings }),
    );
  }

  setProject(projectId: string, enabled: boolean) {
    return firstValueFrom(this.http.put<{ id: string; aiEnabled: boolean }>(`${this.api}/projects/${projectId}/ai`, { enabled }));
  }
}
