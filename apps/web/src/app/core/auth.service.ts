import { Injectable, inject, signal } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { OAuthService } from 'angular-oauth2-oidc';
import { APP_SETTINGS } from '../app-settings';

/**
 * Sign-in through Keycloak (US-105): Authorization Code flow with PKCE,
 * a public client, so no client secret ever reaches the browser.
 */
/** Marks a browser tab that was signed in; holds no token. */
const SESSION_FLAG = 'dp.signedIn';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly oauth = inject(OAuthService);
  private readonly transloco = inject(TranslocoService);
  readonly signedIn = signal(false);
  /** True when Keycloak could not be reached; the page says so. */
  readonly unavailable = signal(false);

  async init(): Promise<void> {
    this.oauth.configure({
      issuer: APP_SETTINGS.oidc.issuer,
      clientId: APP_SETTINGS.oidc.clientId,
      redirectUri: window.location.origin + '/',
      postLogoutRedirectUri: window.location.origin + '/',
      responseType: 'code',
      scope: 'openid profile email',
      requireHttps: 'remoteOnly',
      // Renew the access token with the refresh token before it expires.
      useSilentRefresh: false,
      timeoutFactor: 0.75,
    });
    this.oauth.setupAutomaticSilentRefresh();
    try {
      await this.oauth.loadDiscoveryDocumentAndTryLogin();
    } catch {
      this.unavailable.set(true);
      return;
    }
    // The one-time redirect values are used up once the login completes.
    if (this.oauth.hasValidAccessToken()) {
      // Back to the page the person was on before the sign-in redirect. This
      // runs before the router's first navigation, so it simply lands there.
      const returnTo = decodeURIComponent(this.oauth.state ?? '');
      if (returnTo.startsWith('/') && !returnTo.startsWith('//')) history.replaceState(null, '', returnTo);
      sessionStorage.removeItem('PKCE_verifier');
      sessionStorage.removeItem('nonce');
      sessionStorage.setItem(SESSION_FLAG, '1');
    } else if (sessionStorage.getItem(SESSION_FLAG) && !new URLSearchParams(location.search).has('error')) {
      // Tokens live in memory, so a page reload loses them (ADR 0003). The
      // person was signed in a moment ago: go back through Keycloak, which
      // signs them in again without a form while its session is alive.
      sessionStorage.removeItem(SESSION_FLAG);
      this.login();
      return;
    }
    this.signedIn.set(this.oauth.hasValidAccessToken());
    this.oauth.events.subscribe(() => this.signedIn.set(this.oauth.hasValidAccessToken()));
  }

  login(): void {
    this.oauth.initCodeFlow(location.pathname + location.search, this.signInLanguage());
  }

  /** The sign-in page opens in the language showing now. Keycloak calls Norwegian "no" and leaves regions out. */
  private signInLanguage() {
    const lang = this.transloco.getActiveLang();
    return { ui_locales: lang === 'nb' ? 'no' : lang === 'en_US' ? 'en' : lang.replace('_', '-') };
  }

  /** Goes straight to the company's own sign-in, such as Microsoft Entra ID (US-107). */
  loginWith(identityProvider: string): void {
    this.oauth.initCodeFlow(location.pathname + location.search, { kc_idp_hint: identityProvider, ...this.signInLanguage() });
  }

  logout(): void {
    sessionStorage.removeItem(SESSION_FLAG);
    this.oauth.revokeTokenAndLogout().catch(() => this.oauth.logOut());
  }

  accessToken(): string | null {
    return this.oauth.hasValidAccessToken() ? this.oauth.getAccessToken() : null;
  }
}
