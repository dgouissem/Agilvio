#!/usr/bin/env node
/**
 * Makes the staging/production realm from infra/keycloak/realm-delivery-platform.json:
 * no test users, no development secret, no localhost addresses. Values written
 * as ${NAME} are filled in by Keycloak from its environment at import.
 *
 *   node scripts/production-realm.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const source = new URL('../infra/keycloak/realm-delivery-platform.json', import.meta.url);
const folder = new URL('../infra/keycloak/production/', import.meta.url);
const realm = JSON.parse(readFileSync(source, 'utf8'));

// Only the API's service account stays; people arrive by invitation.
realm.users = realm.users.filter((u) => u.serviceAccountClientId);

const client = (id) => realm.clients.find((c) => c.clientId === id);
const web = client('delivery-platform-web');
web.redirectUris = ['${DP_WEB_ORIGIN}/*'];
web.webOrigins = ['${DP_WEB_ORIGIN}'];
web.attributes['post.logout.redirect.uris'] = '${DP_WEB_ORIGIN}/*';
client('delivery-platform-admin').secret = '${DP_ADMIN_CLIENT_SECRET}';

realm.smtpServer = {
  host: '${DP_SMTP_HOST}',
  port: '${DP_SMTP_PORT}',
  from: '${DP_SMTP_FROM}',
  fromDisplayName: 'Delivery Platform (pilot)',
  ssl: 'false',
  starttls: 'true',
  auth: 'true',
  user: '${DP_SMTP_USER}',
  password: '${DP_SMTP_PASSWORD}',
};

// Password rules and sign-in event logs, which the development realm leaves out.
realm.passwordPolicy = 'length(12) and notUsername(undefined) and notEmail(undefined)';
realm.eventsEnabled = true;
realm.eventsExpiration = 7776000; // 90 days
realm.adminEventsEnabled = true;

const text = JSON.stringify(realm, null, 2) + '\n';
if (/localhost|dev-only|-dev"/.test(text)) throw new Error('A development value is left in the realm');
mkdirSync(folder, { recursive: true });
writeFileSync(new URL('realm-delivery-platform.json', folder), text);
console.log('Wrote infra/keycloak/production/realm-delivery-platform.json');
