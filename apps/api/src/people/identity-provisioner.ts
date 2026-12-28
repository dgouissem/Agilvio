import type { Language } from '../i18n/languages.js';

/**
 * What the platform needs from the sign-in system to manage people (US-106).
 * Keycloak implements it; tests use a fake. Keeping it small means another
 * identity provider could replace Keycloak without touching the people module.
 */
export interface IdentityProvisioner {
  /** Finds or creates the sign-in account for this email; returns its subject. */
  ensureAccount(person: { email: string; displayName: string; language: Language }): Promise<string>;
  /** Sends the "set your password" email for this account. */
  sendInvitation(subject: string): Promise<void>;
  /** Blocks or allows signing in at all, for every company. */
  setEnabled(subject: string, enabled: boolean): Promise<void>;
  /**
   * Creates or updates a company's Microsoft Entra ID sign-in (US-107).
   * Without a secret, the secret already stored in the sign-in system is kept.
   */
  saveEntraProvider(provider: EntraProvider): Promise<void>;
  removeProvider(alias: string): Promise<void>;
  /** The address to register in Entra as the app's redirect URI. */
  redirectUri(alias: string): string;
}

export interface EntraProvider {
  alias: string;
  displayName: string;
  directoryId: string;
  clientId: string;
  clientSecret?: string;
}

export class ProvisioningError extends Error {}
