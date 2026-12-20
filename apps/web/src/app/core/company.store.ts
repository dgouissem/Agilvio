import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { ActiveCompany, Me, ProjectSummary } from './api.models';

const ACTIVE_KEY = 'dp.activeTenantId';

/**
 * Who is signed in, which companies they can use, which one is active, and
 * the data loaded for it (US-104). Switching company clears every cached
 * piece of company data before anything of the new company is loaded.
 */
@Injectable({ providedIn: 'root' })
export class CompanyStore {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  readonly me = signal<Me | null>(null);
  readonly activeTenantId = signal<string | null>(sessionStorage.getItem(ACTIVE_KEY));
  readonly activeCompany = signal<ActiveCompany | null>(null);
  readonly projects = signal<ProjectSummary[] | null>(null);
  readonly error = signal<string | null>(null);

  readonly companies = computed(() => this.me()?.tenants ?? []);
  readonly productName = computed(
    () => this.activeCompany()?.settings?.productName ?? APP_SETTINGS.defaultProductName,
  );

  /** Loads the person, then picks the remembered company or the only one. */
  async load(): Promise<void> {
    const me = await firstValueFrom(this.http.get<Me>(`${this.api}/me`));
    this.me.set(me);
    const remembered = this.activeTenantId();
    const stillMember = me.tenants.some((t) => t.id === remembered);
    const next = stillMember ? remembered : me.tenants.length === 1 ? me.tenants[0].id : null;
    await this.switchTo(next);
  }

  async switchTo(tenantId: string | null): Promise<void> {
    this.clearCompanyData();
    this.activeTenantId.set(tenantId);
    if (tenantId) sessionStorage.setItem(ACTIVE_KEY, tenantId);
    else sessionStorage.removeItem(ACTIVE_KEY);
    if (!tenantId) return;

    try {
      const [company, projects] = await Promise.all([
        firstValueFrom(this.http.get<ActiveCompany>(`${this.api}/tenant`)),
        firstValueFrom(this.http.get<ProjectSummary[]>(`${this.api}/projects`)),
      ]);
      // Ignore answers that arrive after the person switched again.
      if (this.activeTenantId() !== tenantId) return;
      this.activeCompany.set(company);
      this.projects.set(projects);
    } catch {
      if (this.activeTenantId() === tenantId) this.error.set('errors.loadFailed');
    }
  }

  /** Reloads the project list of the active company, for example after creating one. */
  async refreshProjects(): Promise<void> {
    const tenantId = this.activeTenantId();
    if (!tenantId) return;
    const projects = await firstValueFrom(this.http.get<ProjectSummary[]>(`${this.api}/projects`));
    if (this.activeTenantId() === tenantId) this.projects.set(projects);
  }

  clearCompanyData(): void {
    this.activeCompany.set(null);
    this.projects.set(null);
    this.error.set(null);
  }
}
