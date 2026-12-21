/**
 * Local development data: two companies that must never see each other,
 * matching the test users in infra/keycloak/realm-delivery-platform.json.
 * Safe to run twice.
 */
import { createTenant } from '../src/tenancy/create-tenant.js';
import { ownerClient } from './owner-client.js';

const db = ownerClient();

async function seed(slug: string, name: string, adminEmail: string, adminName: string, projects: [string, string][]) {
  const found = await db.$queryRaw<{ id: string }[]>`SELECT id FROM tenants WHERE slug = ${slug}`;
  let tenantId = found[0]?.id;
  if (!tenantId) {
    const created = await createTenant(db, { slug, name, adminEmail, adminName, defaultLanguage: 'en' });
    tenantId = created.tenant.id;
  }
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const admin = await tx.user.findUniqueOrThrow({ where: { email: adminEmail } });
    for (const [key, projectName] of projects) {
      const project = await tx.project.upsert({
        where: { tenantId_key: { tenantId: tenantId!, key } },
        update: {},
        create: { tenantId: tenantId!, key, name: projectName },
      });
      // The admin runs the dev projects as project admin and Product Owner,
      // so items can be created straight away.
      await tx.projectMembership.upsert({
        where: { tenantId_projectId_userId: { tenantId: tenantId!, projectId: project.id, userId: admin.id } },
        update: {},
        create: { tenantId: tenantId!, projectId: project.id, userId: admin.id, roles: ['product_owner'], projectAdmin: true },
      });
    }
  });
  console.log(`${name}: ${projects.length} projects`);
}

try {
  await seed('acme-bank', 'Acme Bank', 'alice@acme.example', 'Alice Martin', [
    ['MOB', 'Mobile onboarding'],
    ['PAY', 'Instant payments'],
  ]);
  await seed('globex', 'Globex Insurance', 'bob@globex.example', 'Bob Durand', [
    ['CLM', 'Claims portal'],
  ]);
} finally {
  await db.$disconnect();
}
