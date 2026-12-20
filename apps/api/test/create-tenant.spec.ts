/** US-101: the pilot set-up script. */
import { afterAll, describe, expect, it } from 'vitest';
import { createTenant } from '../src/tenancy/create-tenant.js';
import { ownerPrisma, unique } from './helpers.js';

const owner = ownerPrisma();
afterAll(() => owner.$disconnect());

async function readAs<T>(tenantId: string, fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) {
  return owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}

describe('create-tenant script', () => {
  it('creates the company, its settings and its first tenant admin, and audits it', async () => {
    const slug = unique('bank');
    const { tenant, admin } = await createTenant(owner, {
      slug,
      name: 'Banque Exemple',
      adminEmail: `Admin@${slug}.example`,
      adminName: 'Ada Admin',
      defaultLanguage: 'fr',
    });

    expect(admin.email).toBe(`admin@${slug}.example`);
    const [settings, membership, events] = await readAs(tenant.id, (tx) =>
      Promise.all([
        tx.tenantSettings.findUnique({ where: { tenantId: tenant.id } }),
        tx.tenantMembership.findFirst({ where: { tenantId: tenant.id } }),
        tx.auditEvent.findMany({ where: { tenantId: tenant.id } }),
      ]),
    );
    expect(settings).toMatchObject({ defaultLanguage: 'fr', productName: 'Delivery Platform (pilot)' });
    expect(membership).toMatchObject({ userId: admin.id, tenantAdmin: true, status: 'active' });
    expect(events.map((e) => e.action)).toEqual(['tenant.created']);
  });

  it('never shows "AGILIVIO" as the default product name (US-114)', async () => {
    const { tenant } = await createTenant(owner, {
      slug: unique('brand'),
      name: 'Brand Check',
      adminEmail: `${unique('a')}@example.test`,
      adminName: 'A',
    });
    const settings = await readAs(tenant.id, (tx) => tx.tenantSettings.findUnique({ where: { tenantId: tenant.id } }));
    expect(settings?.productName).not.toMatch(/agilivio/i);
  });

  it('refuses a duplicate slug', async () => {
    const slug = unique('dup');
    const input = { slug, name: 'Dup', adminEmail: `${slug}@example.test`, adminName: 'D' };
    await createTenant(owner, input);
    await expect(createTenant(owner, input)).rejects.toThrow(/already exists/);
  });

  it('refuses an invalid slug or email', async () => {
    await expect(
      createTenant(owner, { slug: 'Not Valid!', name: 'x', adminEmail: 'a@b.test', adminName: 'x' }),
    ).rejects.toThrow();
    await expect(
      createTenant(owner, { slug: unique('ok'), name: 'x', adminEmail: 'not-an-email', adminName: 'x' }),
    ).rejects.toThrow();
  });
});
