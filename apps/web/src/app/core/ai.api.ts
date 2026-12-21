import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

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

export interface AiStatus {
  /** false when the platform has no AI provider set up. */
  configured: boolean;
  provider: AiProviderInfo | null;
  enabled: boolean;
  acceptedTerms: AcceptedTerms | null;
  usage: AiUsage;
}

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

  setProject(projectId: string, enabled: boolean) {
    return firstValueFrom(this.http.put<{ id: string; aiEnabled: boolean }>(`${this.api}/projects/${projectId}/ai`, { enabled }));
  }
}
