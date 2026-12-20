/**
 * Guards the rule "every company-owned table has a tenant ID protected by
 * row-level security" for tables added later. A new table without forced RLS
 * and a policy fails the build.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { apiRoleClient } from './helpers.js';

/** Tables that are not company-owned, with the reason. */
const GLOBAL_TABLES: Record<string, string> = {
  _prisma_migrations: 'migration bookkeeping, not readable by the API',
  users: 'a person can belong to several companies; exposed only through memberships',
  tenants: 'the company itself; RLS on its id (checked below)',
};

let db: pg.Client;
beforeAll(async () => {
  db = await apiRoleClient();
});
afterAll(() => db.end());

describe('row-level security coverage', () => {
  it('every public table is either company-owned with a tenant_id or listed as global', async () => {
    const { rows } = await db.query<{ table_name: string; has_tenant: boolean }>(`
      SELECT t.table_name,
             EXISTS (SELECT 1 FROM information_schema.columns c
                     WHERE c.table_schema = 'public' AND c.table_name = t.table_name
                       AND c.column_name = 'tenant_id') AS has_tenant
      FROM information_schema.tables t
      WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'`);
    const unexplained = rows.filter((r) => !r.has_tenant && !(r.table_name in GLOBAL_TABLES));
    expect(unexplained.map((r) => r.table_name)).toEqual([]);
  });

  it('every company-owned table has forced RLS and at least one policy', async () => {
    const { rows } = await db.query<{ relname: string; enabled: boolean; forced: boolean; policies: number }>(`
      SELECT c.relname, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND (c.relname = 'tenants' OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id'))`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect({ table: r.relname, enabled: r.enabled, forced: r.forced, hasPolicy: r.policies > 0 }).toEqual({
        table: r.relname,
        enabled: true,
        forced: true,
        hasPolicy: true,
      });
    }
  });

  it('the API role can not bypass RLS and owns nothing', async () => {
    const { rows } = await db.query(`
      SELECT r.rolsuper, r.rolbypassrls,
             (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
      FROM pg_roles r WHERE r.rolname = current_user`);
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, owned: 0 });
  });
});
