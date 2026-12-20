import { Injectable } from '@angular/core';
import { OAuthStorage } from 'angular-oauth2-oidc';

/**
 * Browser session model (ADR 0003): access and refresh tokens live in memory
 * only, never in localStorage or sessionStorage, so a script injected into
 * the page later can't read a stored token.
 *
 * The one-time PKCE verifier and nonce must survive the redirect to Keycloak
 * and back, so only those two short-lived values use sessionStorage.
 */
const REDIRECT_KEYS = new Set(['PKCE_verifier', 'nonce']);

@Injectable()
export class MemoryTokenStorage implements OAuthStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    if (REDIRECT_KEYS.has(key)) return sessionStorage.getItem(key);
    return this.values.get(key) ?? null;
  }

  setItem(key: string, data: string): void {
    if (REDIRECT_KEYS.has(key)) sessionStorage.setItem(key, data);
    else this.values.set(key, data);
  }

  removeItem(key: string): void {
    if (REDIRECT_KEYS.has(key)) sessionStorage.removeItem(key);
    else this.values.delete(key);
  }
}
