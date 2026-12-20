/**
 * US-102 / US-103, database layer: the second wall. These tests talk to
 * PostgreSQL directly as the API's role and try to cross companies.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { apiRoleClient, createCompany, ownerPrisma, type Company } from './helpers.js';

const owner = ownerPrisma();
let a: Company;
let b: Company;
let db: pg.Client;

async function inTenant<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  await db.query('BEGIN');
  try {
    await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const result = await fn();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

beforeAll(async () => {
  a = await createCompany(owner, 'Acme', ['A1', 'A2']);
  b = await createCompany(owner, 'Globex', ['B1']);
  db = await apiRoleClient();
});

afterAll(async () => {
  await db.end();
  await owner.$disconnect();
});

describe('without a tenant context', () => {
  it.each(['projects', 'project_memberships', 'tenant_settings', 'audit_events'])(
    'refuses to read %s',
    async (table) => {
      await expect(db.query(`SELECT * FROM ${table}`)).rejects.toThrow(/tenant context is not set/);
    },
  );

  it('refuses to write', async () => {
    await expect(
      db.query(`INSERT INTO projects (id, tenant_id, key, name) VALUES (gen_random_uuid(), $1, 'X', 'x')`, [a.tenantId]),
    ).rejects.toThrow(/tenant context is not set/);
  });

  it('shows no company and no membership', async () => {
    expect((await db.query('SELECT * FROM tenants')).rowCount).toBe(0);
    expect((await db.query('SELECT * FROM tenant_memberships')).rowCount).toBe(0);
  });
});

describe('with company A active', () => {
  it('reads only A rows in every company-owned table', async () => {
    await inTenant(a.tenantId, async () => {
      for (const table of ['projects', 'tenant_settings', 'tenant_memberships', 'audit_events', 'tenants']) {
        const column = table === 'tenants' ? 'id' : 'tenant_id';
        const { rows } = await db.query(`SELECT DISTINCT ${column} AS t FROM ${table}`);
        expect(rows.map((r) => r.t), table).toEqual([a.tenantId]);
      }
    });
  });

  it('can not read a B project even by its id', async () => {
    const { rowCount } = await inTenant(a.tenantId, () =>
      db.query('SELECT * FROM projects WHERE id = $1', [b.projectIds[0]]),
    );
    expect(rowCount).toBe(0);
  });

  it('can not insert a row for B', async () => {
    await expect(
      inTenant(a.tenantId, () =>
        db.query(`INSERT INTO projects (id, tenant_id, key, name) VALUES (gen_random_uuid(), $1, 'EVIL', 'x')`, [b.tenantId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('can not update or delete B rows', async () => {
    const updated = await inTenant(a.tenantId, () =>
      db.query(`UPDATE projects SET name = 'hacked' WHERE id = $1`, [b.projectIds[0]]),
    );
    const deleted = await inTenant(a.tenantId, () => db.query('DELETE FROM projects WHERE id = $1', [b.projectIds[0]]));
    expect(updated.rowCount).toBe(0);
    expect(deleted.rowCount).toBe(0);
  });

  it('can not move its own row to B', async () => {
    await expect(
      inTenant(a.tenantId, () => db.query('UPDATE projects SET tenant_id = $1 WHERE id = $2', [b.tenantId, a.projectIds[0]])),
    ).rejects.toThrow();
  });

  it('can not link its record to a B record', async () => {
    // Composite foreign keys include tenant_id, so (A, B's project) does not exist.
    await expect(
      inTenant(a.tenantId, () =>
        db.query(
          `INSERT INTO project_memberships (id, tenant_id, project_id, user_id, roles)
           VALUES (gen_random_uuid(), $1, $2, $3, '{}')`,
          [a.tenantId, b.projectIds[0], a.adminUserId],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('can not create a company', async () => {
    await expect(
      inTenant(a.tenantId, () => db.query(`INSERT INTO tenants (id, slug, name) VALUES (gen_random_uuid(), 'evil', 'x')`)),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('tenant context lifetime', () => {
  it('ends with the transaction, so a pooled connection never keeps it', async () => {
    await inTenant(a.tenantId, () => db.query('SELECT 1'));
    await expect(db.query('SELECT * FROM projects')).rejects.toThrow(/tenant context is not set/);
  });
});

describe('audit events', () => {
  it('can not be changed or deleted', async () => {
    await expect(inTenant(a.tenantId, () => db.query(`UPDATE audit_events SET action = 'x'`))).rejects.toThrow(
      /permission denied/,
    );
    await expect(inTenant(a.tenantId, () => db.query('DELETE FROM audit_events'))).rejects.toThrow(/permission denied/);
  });

  it('can not be changed even by the owner', async () => {
    await expect(
      owner.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.tenant_id', ${a.tenantId}, true)`;
        await tx.$executeRaw`UPDATE audit_events SET action = 'x'`;
      }),
    ).rejects.toThrow(/can not be changed/);
  });
});
