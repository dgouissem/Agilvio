import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { AppLanguage } from '../../core/languages';
import { APP_SETTINGS } from '../../app-settings';

export type PersonStatus = 'invited' | 'active' | 'deactivated';

export interface CompanyMember {
  id: string;
  email: string;
  displayName: string;
  status: PersonStatus;
  tenantAdmin: boolean;
  hasSignedIn: boolean;
}

@Injectable({ providedIn: 'root' })
export class PeopleApi {
  private readonly http = inject(HttpClient);
  private readonly url = `${APP_SETTINGS.apiUrl}/tenant/people`;

  list() {
    return firstValueFrom(this.http.get<CompanyMember[]>(this.url));
  }

  invite(body: { email: string; displayName: string; tenantAdmin: boolean; language: AppLanguage }) {
    return firstValueFrom(this.http.post(`${this.url}/invitations`, body));
  }

  resend(userId: string) {
    return firstValueFrom(this.http.post(`${this.url}/${userId}/invitation`, {}));
  }

  setStatus(userId: string, status: 'active' | 'deactivated') {
    return firstValueFrom(this.http.put(`${this.url}/${userId}/status`, { status }));
  }
}
