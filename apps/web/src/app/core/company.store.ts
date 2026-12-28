import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { ActiveCompany, Me, ProjectSummary } from './api.models';
import type { AppLanguage } from './languages';

const ACTIVE_KEY = 'dp.activeTenantId';
/** Sign-in refusals the person can act on, shown instead of a generic error. */
const SIGN_IN_REFUSALS = ['SSO_DOMAIN_NOT_ALLOWED', 'ACCOUNT_LINK_REFUSED'];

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
    let me: Me;
    try {
      me = await firstValueFrom(this.http.get<Me>(`${this.api}/me`));
    } catch (e) {
      const code = e instanceof HttpErrorResponse ? (e.error as { code?: string } | null)?.code : undefined;
      this.error.set(code && SIGN_IN_REFUSALS.includes(code) ? `errors.${code}` : 'errors.loadFailed');
      return;
    }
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

  /** Saves the interface language as the person's preference (US-113). */
  async savePreferredLanguage(lang: AppLanguage): Promise<void> {
    const me = this.me();
    if (!me || me.user.preferredLanguage === lang) return;
    this.me.set({ ...me, user: { ...me.user, preferredLanguage: lang } });
    await firstValueFrom(this.http.put(`${this.api}/me/preferences`, { preferredLanguage: lang }));
  }

  /** Saves company settings (US-114) and shows them at once. */
  async saveSettings(settings: NonNullable<ActiveCompany['settings']>): Promise<void> {
    const saved = await firstValueFrom(
      this.http.put<NonNullable<ActiveCompany['settings']>>(`${this.api}/tenant/settings`, settings),
    );
    const company = this.activeCompany();
    if (company) this.activeCompany.set({ ...company, settings: saved });
  }

  /** Updates settings changed elsewhere (the AI switch, US-503) without a reload. */
  patchSettings(patch: Partial<NonNullable<ActiveCompany['settings']>>): void {
    const company = this.activeCompany();
    if (company?.settings) this.activeCompany.set({ ...company, settings: { ...company.settings, ...patch } });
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
