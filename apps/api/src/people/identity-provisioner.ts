/**
 * What the platform needs from the sign-in system to manage people (US-106).
 * Keycloak implements it; tests use a fake. Keeping it small means another
 * identity provider could replace Keycloak without touching the people module.
 */
export interface IdentityProvisioner {
  /** Finds or creates the sign-in account for this email; returns its subject. */
  ensureAccount(person: { email: string; displayName: string; language: 'en' | 'fr' }): Promise<string>;
  /** Sends the "set your password" email for this account. */
  sendInvitation(subject: string): Promise<void>;
  /** Blocks or allows signing in at all, for every company. */
  setEnabled(subject: string, enabled: boolean): Promise<void>;
}

export class ProvisioningError extends Error {}
