import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { APP_SETTINGS } from '../app-settings';
import type { Me } from './api.models';
import { CompanyStore } from './company.store';

const api = APP_SETTINGS.apiUrl;
const ACME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GLOBEX = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function me(tenants: string[]): Me {
  return {
    user: { id: 'u1', email: 'carol@example.test', displayName: 'Carol', preferredLanguage: null },
    tenants: tenants.map((id) => ({ id, name: id === ACME ? 'Acme' : 'Globex', slug: id, tenantAdmin: false })),
  };
}

async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('CompanyStore (US-104)', () => {
  let store: CompanyStore;
  let backend: HttpTestingController;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    store = TestBed.inject(CompanyStore);
    backend = TestBed.inject(HttpTestingController);
  });

  it('picks the only company automatically', async () => {
    const loading = store.load();
    backend.expectOne(`${api}/me`).flush(me([ACME]));
    await settle();
    backend.expectOne(`${api}/tenant`).flush({ id: ACME, name: 'Acme', slug: 'acme', tenantAdmin: false, settings: null });
    backend.expectOne(`${api}/projects`).flush([{ id: 'p1', key: 'MOB', name: 'Mobile onboarding', createdAt: '' }]);
    await loading;
    expect(store.activeTenantId()).toBe(ACME);
    expect(store.projects()?.length).toBe(1);
  });

  it('explains a refused Microsoft sign-in instead of loading forever', async () => {
    const loading = store.load();
    backend.expectOne(`${api}/me`).flush({ code: 'SSO_DOMAIN_NOT_ALLOWED' }, { status: 403, statusText: 'Forbidden' });
    await loading;
    expect(store.me()).toBeNull();
    expect(store.error()).toBe('errors.SSO_DOMAIN_NOT_ALLOWED');
  });

  it('asks a person in two companies to choose', async () => {
    const loading = store.load();
    backend.expectOne(`${api}/me`).flush(me([ACME, GLOBEX]));
    await loading;
    expect(store.activeTenantId()).toBeNull();
    backend.verify();
  });

  it('clears the previous company data as soon as the person switches', async () => {
    store.activeTenantId.set(ACME);
    store.projects.set([{ id: 'p1', key: 'MOB', name: 'Acme project', createdAt: '' }]);
    store.activeCompany.set({ id: ACME, name: 'Acme', slug: 'acme', tenantAdmin: false, settings: null });

    const switching = store.switchTo(GLOBEX);
    expect(store.projects()).toBeNull();
    expect(store.activeCompany()).toBeNull();
    expect(sessionStorage.getItem('dp.activeTenantId')).toBe(GLOBEX);

    backend.expectOne(`${api}/tenant`).flush({ id: GLOBEX, name: 'Globex', slug: 'globex', tenantAdmin: false, settings: null });
    backend.expectOne(`${api}/projects`).flush([]);
    await switching;
    expect(store.activeCompany()?.name).toBe('Globex');
  });

  it('drops a late answer from the company the person left', async () => {
    const first = store.switchTo(ACME);
    const tenantReq = backend.expectOne(`${api}/tenant`);
    const projectsReq = backend.expectOne(`${api}/projects`);
    const second = store.switchTo(GLOBEX);
    tenantReq.flush({ id: ACME, name: 'Acme', slug: 'acme', tenantAdmin: false, settings: null });
    projectsReq.flush([{ id: 'p1', key: 'MOB', name: 'Acme project', createdAt: '' }]);
    await first;
    expect(store.projects()).toBeNull();
    backend.match(() => true).forEach((r) => r.flush(r.request.url.endsWith('/projects') ? [] : { id: GLOBEX, name: 'Globex', slug: 'g', tenantAdmin: false, settings: null }));
    await second;
    expect(store.activeCompany()?.id).toBe(GLOBEX);
  });
});
