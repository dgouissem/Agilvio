/**
 * Where the browser finds Keycloak and the API. Local development values;
 * a deployment replaces this file (or serves its values) per environment.
 */
export const APP_SETTINGS = {
  /** Shown until the active company's own product name is loaded. */
  defaultProductName: 'Delivery Platform (pilot)',
  apiUrl: 'http://localhost:3000/api/v1',
  oidc: {
    issuer: 'http://localhost:8080/realms/delivery-platform',
    clientId: 'delivery-platform-web',
  },
  languages: ['en', 'fr'] as const,
};

export type AppLanguage = (typeof APP_SETTINGS.languages)[number];
