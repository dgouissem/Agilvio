import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { APP_SETTINGS } from '../app-settings';
import { apiInterceptor } from './api.interceptor';
import { AuthService } from './auth.service';
import { CompanyStore } from './company.store';

describe('apiInterceptor', () => {
  let http: HttpClient;
  let backend: HttpTestingController;
  let store: CompanyStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([apiInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { accessToken: () => 'token-123' } },
      ],
    });
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
    store = TestBed.inject(CompanyStore);
    store.activeTenantId.set('11111111-1111-4111-8111-111111111111');
  });

  afterEach(() => backend.verify());

  it('adds the token and the chosen company to API calls', () => {
    http.get(`${APP_SETTINGS.apiUrl}/projects`).subscribe();
    const req = backend.expectOne(`${APP_SETTINGS.apiUrl}/projects`);
    expect(req.request.headers.get('Authorization')).toBe('Bearer token-123');
    expect(req.request.headers.get('X-Tenant-Id')).toBe('11111111-1111-4111-8111-111111111111');
    req.flush([]);
  });

  it('never sends the token to another site', () => {
    http.get('https://example.com/data.json').subscribe();
    const req = backend.expectOne('https://example.com/data.json');
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.headers.has('X-Tenant-Id')).toBe(false);
    req.flush({});
  });
});
