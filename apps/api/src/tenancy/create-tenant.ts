import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../generated/prisma/client.js';
import { languageInput } from '../i18n/languages.js';

export const createTenantInput = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'lowercase letters, digits and dashes'),
  name: z.string().min(1).max(200),
  adminEmail: z.email().transform((e) => e.toLowerCase()),
  adminName: z.string().min(1).max(200),
  defaultLanguage: languageInput.default('en'),
  productName: z.string().min(1).max(100).default('Delivery Platform (pilot)'),
});

export type CreateTenantInput = z.input<typeof createTenantInput>;

/**
 * Creates a company, its settings and its first tenant admin (US-101).
 * Runs as the database owner, which is the only role allowed to insert into
 * tenants. Everything else is written with the new company's context set,
 * so row-level security checks it like any other write.
 */
export async function createTenant(owner: PrismaClient, raw: CreateTenantInput) {
  const input = createTenantInput.parse(raw);
  const tenantId = randomUUID();

  // The slug's unique index works across companies even though RLS hides
  // other companies' rows, so a duplicate fails on insert.
  return owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;

    const tenant = await tx.tenant
      .create({ data: { id: tenantId, slug: input.slug, name: input.name } })
      .catch((error: unknown) => {
        if ((error as { code?: string }).code === 'P2002') {
          throw new Error(`A company with slug "${input.slug}" already exists`);
        }
        throw error;
      });
    await tx.tenantSettings.create({
      data: {
        tenantId,
        productName: input.productName,
        defaultLanguage: input.defaultLanguage,
      },
    });
    // Approvals work from day one: version 1 of the default template (US-302).
    await tx.$executeRaw`SELECT app.seed_default_approval_rules(${tenantId}::uuid)`;
    const admin = await tx.user.upsert({
      where: { email: input.adminEmail },
      update: {},
      create: { email: input.adminEmail, displayName: input.adminName },
    });
    await tx.tenantMembership.create({
      data: { tenantId, userId: admin.id, tenantAdmin: true, status: 'active' },
    });
    await tx.auditEvent.create({
      data: {
        tenantId,
        actorUserId: null,
        action: 'tenant.created',
        recordType: 'Tenant',
        recordId: tenantId,
      },
    });
    return { tenant, admin };
  });
}
