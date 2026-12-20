import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { APP_SETTINGS } from '../app-settings';
import { AuthService } from './auth.service';
import { CompanyStore } from './company.store';

export const TENANT_HEADER = 'X-Tenant-Id';

/**
 * Adds the access token and the chosen company to calls to our own API only.
 * The server checks the company against the person's memberships; this
 * header is a choice, never a proof.
 */
export const apiInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith(APP_SETTINGS.apiUrl)) return next(req);

  const token = inject(AuthService).accessToken();
  const tenantId = inject(CompanyStore).activeTenantId();
  let headers = req.headers;
  if (token) headers = headers.set('Authorization', `Bearer ${token}`);
  if (tenantId && !headers.has(TENANT_HEADER)) headers = headers.set(TENANT_HEADER, tenantId);
  return next(req.clone({ headers }));
};
