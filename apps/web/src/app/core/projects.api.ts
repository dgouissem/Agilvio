import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { ApiError, CompanyPerson, ProjectDetail, ProjectMember, ProjectRole, ProjectSummary } from './api.models';
import type { AppLanguage } from './languages';

@Injectable({ providedIn: 'root' })
export class ProjectsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  get(id: string) {
    return firstValueFrom(this.http.get<ProjectDetail>(`${this.api}/projects/${id}`));
  }

  create(body: { key: string; name: string; projectAdminUserId: string }) {
    return firstValueFrom(this.http.post<ProjectSummary>(`${this.api}/projects`, body));
  }

  /** US-416: the project's export language; null follows each person. */
  setLanguage(id: string, language: AppLanguage | null) {
    return firstValueFrom(this.http.patch<ProjectSummary>(`${this.api}/projects/${id}`, { language }));
  }

  members(id: string) {
    return firstValueFrom(this.http.get<ProjectMember[]>(`${this.api}/projects/${id}/members`));
  }

  setMember(id: string, userId: string, body: { roles: ProjectRole[]; projectAdmin: boolean }) {
    return firstValueFrom(this.http.put(`${this.api}/projects/${id}/members/${userId}`, body));
  }

  removeMember(id: string, userId: string) {
    return firstValueFrom(this.http.delete(`${this.api}/projects/${id}/members/${userId}`));
  }

  companyPeople() {
    return firstValueFrom(this.http.get<CompanyPerson[]>(`${this.api}/tenant/members`));
  }
}

/** Turns an API error into a translation key under errors.* */
export function errorKey(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    const body = error.error as ApiError | null;
    if (body?.code) return `errors.${body.code}`;
    if (error.status === 0) return 'errors.NETWORK';
  }
  return 'errors.UNKNOWN';
}
