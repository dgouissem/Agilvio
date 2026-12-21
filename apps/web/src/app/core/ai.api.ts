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

export interface AiStatus {
  /** false when the platform has no AI provider set up. */
  configured: boolean;
  provider: AiProviderInfo | null;
  enabled: boolean;
  acceptedTerms: AcceptedTerms | null;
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

  setProject(projectId: string, enabled: boolean) {
    return firstValueFrom(this.http.put<{ id: string; aiEnabled: boolean }>(`${this.api}/projects/${projectId}/ai`, { enabled }));
  }
}
