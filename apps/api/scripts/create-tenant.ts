/**
 * Pilot set-up script (US-101): creates a company, its settings and its
 * first tenant admin. There is no sign-up page in release 1.
 *
 *   npm run tenant:create -- --slug acme-bank --name "Acme Bank" \
 *     --admin-email admin@acme.example --admin-name "Ada Admin" --language fr
 *
 * The admin signs in through Keycloak with the same (verified) email; the
 * first sign-in links the Keycloak account to this user.
 */
import { parseArgs } from 'node:util';
import { createTenant } from '../src/tenancy/create-tenant.js';
import { ownerClient } from './owner-client.js';
import type { Language } from '../src/i18n/languages.js';

const { values } = parseArgs({
  options: {
    slug: { type: 'string' },
    name: { type: 'string' },
    'admin-email': { type: 'string' },
    'admin-name': { type: 'string' },
    language: { type: 'string', default: 'en' },
    'product-name': { type: 'string' },
  },
});

const db = ownerClient();
try {
  const { tenant, admin } = await createTenant(db, {
    slug: values.slug ?? '',
    name: values.name ?? '',
    adminEmail: values['admin-email'] ?? '',
    adminName: values['admin-name'] ?? '',
    defaultLanguage: values.language as Language,
    productName: values['product-name'],
  });
  console.log(`Created company "${tenant.name}" (${tenant.slug}), id ${tenant.id}`);
  console.log(`First tenant admin: ${admin.email}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
