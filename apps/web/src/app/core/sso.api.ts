import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export interface SsoConnection {
  directoryId: string;
  clientId: string;
  enabled: boolean;
  updatedAt: string;
  domains: string[];
}

export interface SsoState {
  /** What the company's IT team registers in Entra as the redirect URI. */
  redirectUri: string;
  connection: SsoConnection | null;
}

export interface SsoInput {
  directoryId: string;
  clientId: string;
  /** Left out to keep the stored secret. Never sent back by the server. */
  clientSecret?: string;
  domains: string[];
}

/** A company's Microsoft Entra ID sign-in (US-107). */
@Injectable({ providedIn: 'root' })
export class SsoApi {
  private readonly http = inject(HttpClient);
  private readonly url = `${APP_SETTINGS.apiUrl}/tenant/sso`;

  get() {
    return firstValueFrom(this.http.get<SsoState>(this.url));
  }

  save(body: SsoInput) {
    return firstValueFrom(this.http.put<SsoState>(this.url, body));
  }

  remove() {
    return firstValueFrom(this.http.delete<void>(this.url));
  }

  /** Before sign-in: the provider for this email's domain, if any. */
  discover(email: string) {
    return firstValueFrom(this.http.get<{ alias: string | null }>(`${APP_SETTINGS.apiUrl}/sso/discover`, { params: { email } }));
  }
}
