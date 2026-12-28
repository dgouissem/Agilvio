import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../config.js';
import { APP_CONFIG } from '../tokens.js';
import { ProvisioningError, type EntraProvider, type IdentityProvisioner } from './identity-provisioner.js';
import { LANGUAGES, type Language } from '../i18n/languages.js';

/**
 * Keycloak Admin REST API with a service account that may only manage users
 * of this realm. Keycloak sends the emails itself, through the SMTP server
 * set in the realm, so any mail provider works.
 */
@Injectable()
export class KeycloakProvisioner implements IdentityProvisioner {
  private readonly base: string;
  private readonly realm: string;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const issuer = new URL(config.OIDC_ISSUER);
    const match = issuer.pathname.match(/^(.*)\/realms\/([^/]+)\/?$/);
    if (!match) throw new Error('OIDC_ISSUER must end with /realms/<realm>');
    this.base = `${issuer.origin}${match[1]}`;
    this.realm = match[2];
  }

  async ensureAccount(person: { email: string; displayName: string; language: Language }): Promise<string> {
    const found = await this.call<{ id: string }[]>('GET', `/users?email=${encodeURIComponent(person.email)}&exact=true`);
    if (found[0]) return found[0].id;

    const [firstName, ...rest] = person.displayName.trim().split(/\s+/);
    const res = await this.raw('POST', '/users', {
      username: person.email,
      email: person.email,
      firstName,
      lastName: rest.join(' ') || undefined,
      enabled: true,
      emailVerified: false,
      attributes: { locale: [LANGUAGES[person.language].keycloak] },
    });
    const location = res.headers.get('location');
    const id = location?.split('/').pop();
    if (!id) throw new ProvisioningError('Keycloak did not return the new account id');
    return id;
  }

  async sendInvitation(subject: string): Promise<void> {
    const query = new URLSearchParams({
      client_id: this.config.INVITATION_CLIENT_ID,
      redirect_uri: `${this.config.WEB_ORIGIN}/`,
      lifespan: String(this.config.INVITATION_LIFESPAN_HOURS * 3600),
    });
    // Following the link proves the person owns the email address, and lets
    // them choose a password.
    await this.raw('PUT', `/users/${encodeURIComponent(subject)}/execute-actions-email?${query}`, ['VERIFY_EMAIL', 'UPDATE_PASSWORD']);
  }

  async setEnabled(subject: string, enabled: boolean): Promise<void> {
    await this.raw('PUT', `/users/${encodeURIComponent(subject)}`, { enabled });
  }

  async saveEntraProvider(provider: EntraProvider): Promise<void> {
    const fromUrl = this.config.ENTRA_DISCOVERY_URL.replace('{directory}', encodeURIComponent(provider.directoryId));
    // Keycloak reads the directory's endpoints and keys itself.
    const discovered = await this.call<Record<string, string>>('POST', '/identity-provider/import-config', {
      providerId: 'oidc',
      fromUrl,
    });
    const existing = await this.find(`/identity-provider/instances/${encodeURIComponent(provider.alias)}`);
    if (!existing && !provider.clientSecret) throw new ProvisioningError('A client secret is needed to connect');

    const body = {
      alias: provider.alias,
      displayName: provider.displayName,
      providerId: 'oidc',
      enabled: true,
      // Entra has verified the person's work email for the company.
      trustEmail: true,
      // Never listed on the shared sign-in page: people reach it by email domain.
      hideOnLogin: true,
      firstBrokerLoginFlowAlias: 'first broker login',
      config: {
        ...discovered,
        clientId: provider.clientId,
        ...(provider.clientSecret ? { clientSecret: provider.clientSecret } : {}),
        clientAuthMethod: 'client_secret_post',
        defaultScope: 'openid profile email',
        validateSignature: 'true',
        useJwksUrl: 'true',
        pkceEnabled: 'true',
        pkceMethod: 'S256',
        syncMode: 'IMPORT',
        hideOnLoginPage: 'true',
      },
    };
    if (existing) {
      const merged = { ...existing, ...body, config: { ...(existing['config'] as object), ...body.config } };
      await this.raw('PUT', `/identity-provider/instances/${encodeURIComponent(provider.alias)}`, merged);
    } else {
      await this.raw('POST', '/identity-provider/instances', body);
    }
  }

  async removeProvider(alias: string): Promise<void> {
    const existing = await this.find(`/identity-provider/instances/${encodeURIComponent(alias)}`);
    if (existing) await this.raw('DELETE', `/identity-provider/instances/${encodeURIComponent(alias)}`);
  }

  /** Deletes a sign-in account for good (US-419, company erasure). Gone already is fine. */
  async deleteAccount(subject: string): Promise<void> {
    const existing = await this.find(`/users/${encodeURIComponent(subject)}`);
    if (existing) await this.raw('DELETE', `/users/${encodeURIComponent(subject)}`);
  }

  redirectUri(alias: string): string {
    return `${this.config.OIDC_ISSUER}/broker/${alias}/endpoint`;
  }

  private async find(path: string): Promise<Record<string, unknown> | null> {
    const res = await fetch(`${this.base}/admin/realms/${this.realm}${path}`, {
      headers: { authorization: `Bearer ${await this.accessToken()}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new ProvisioningError(`Keycloak GET ${path} answered ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.raw(method, path, body);
    return (await res.json()) as T;
  }

  private async raw(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await fetch(`${this.base}/admin/realms/${this.realm}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new ProvisioningError(`Keycloak ${method} ${path.split('?')[0]} answered ${res.status}`);
    return res;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 10_000) return this.token.value;
    const res = await fetch(`${this.base}/realms/${this.realm}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.config.KEYCLOAK_ADMIN_CLIENT_ID,
        client_secret: this.config.KEYCLOAK_ADMIN_CLIENT_SECRET,
      }),
    });
    if (!res.ok) throw new ProvisioningError(`Keycloak refused the service account (${res.status})`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return json.access_token;
  }
}
