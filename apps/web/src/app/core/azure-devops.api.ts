import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export type AuthMethod = 'service_principal' | 'pat';

/** The company's Azure DevOps connection, without its secret (US-601). */
export interface AdoConnection {
  id: string;
  status: 'active' | 'disconnected';
  organizationUrl: string;
  authMethod: AuthMethod;
  entraTenantId: string | null;
  clientId: string | null;
  hasSecret: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  updatedAt: string;
}

export interface ConnectRequest {
  organizationUrl: string;
  authMethod: AuthMethod;
  entraTenantId?: string;
  clientId?: string;
  secret?: string;
}

@Injectable({ providedIn: 'root' })
export class AzureDevOpsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  connection() {
    return firstValueFrom(this.http.get<{ connection: AdoConnection | null }>(`${this.api}/tenant/azure-devops`));
  }

  connect(body: ConnectRequest) {
    return firstValueFrom(this.http.put<AdoConnection>(`${this.api}/tenant/azure-devops`, body));
  }

  test() {
    return firstValueFrom(this.http.post<{ ok: boolean; code: string | null; message: string; projects: number }>(`${this.api}/tenant/azure-devops/test`, {}));
  }

  disconnect() {
    return firstValueFrom(this.http.delete<AdoConnection>(`${this.api}/tenant/azure-devops`));
  }
}
