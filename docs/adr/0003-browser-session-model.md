# ADR 0003: Browser session model

- Status: accepted (release 1)
- Date: 2026-12-20
- Spec: v0.8 section 12.1 (Sign-in), story US-105

## Context

The options were tokens held by the browser (Authorization Code with PKCE) or
a server-side session where the API keeps the tokens (backend for frontend).

## Decision

Tokens held by the browser, **in memory only**:

1. The Angular app is a public OpenID Connect client of Keycloak
   (`delivery-platform-web`) using Authorization Code with PKCE (S256). There
   is no client secret anywhere in the browser.
2. Access and refresh tokens live in memory (`MemoryTokenStorage`), never in
   localStorage or sessionStorage. Only the one-time PKCE verifier and nonce
   use sessionStorage, to survive the redirect, and are removed after login.
3. Access tokens last 5 minutes and are renewed with the refresh token before
   they expire. Reloading the page sends the person back through Keycloak,
   which signs them in again silently while their Keycloak session is alive.
4. The API checks signature (realm keys), issuer, audience
   (`delivery-platform-api`, added by an audience mapper) and expiry on every
   call. Tokens are sent only to the platform's own API URL.
5. Keycloak links to the platform user by its subject; the first sign-in of a
   person created by the set-up script or an invitation links by **verified**
   email only.

## Why not a server-side session now

It adds a stateful component and CSRF handling for limited gain while the app
has a strict Content Security Policy and no third-party scripts. It stays the
fallback if a customer's security review requires that no token ever reaches
the browser; the API would not change.

## Consequences

- A page reload costs one quick redirect through Keycloak.
- Production must serve the app with a strict Content Security Policy.
