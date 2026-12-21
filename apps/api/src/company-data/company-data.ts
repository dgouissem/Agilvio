/**
 * A pilot company's data, all of it, on request (US-419): exported in a
 * documented format (docs/company-data.md) and erased from the database,
 * file storage and sign-in. Run by a platform operator through
 * scripts/company-data.ts, as the database owner.
 */
import type { PrismaClient } from '../generated/prisma/client.js';

/** Raised whenever the export layout changes. */
export const EXPORT_FORMAT_VERSION = 1;

type Row = Record<string, unknown>;
type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

export interface CompanyFiles {
  /** Every stored file of the company: path and bytes. */
  list(tenantId: string): AsyncIterable<{ path: string; data: Buffer }>;
  /** Removes the company's whole file container. */
  removeAll(tenantId: string): Promise<void>;
}

export interface CompanyIdentity {
  /** Deletes a sign-in account (Keycloak user id). */
  deleteAccount(subject: string): Promise<void>;
  /** Removes a company's own identity provider (Entra ID). */
  removeProvider(alias: string): Promise<void>;
}

export interface CompanyExport {
  manifest: {
    format: 'delivery-platform-company-export';
    formatVersion: number;
    exportedAt: string;
    company: { id: string; slug: string; name: string };
    /** Row count per table; every table is present, even when empty. */
    tables: Record<string, number>;
    users: number;
    files: number;
  };
  /** Rows per table, in the database's own column names. */
  tables: Record<string, Row[]>;
  /** The people of the company: only what the company may see of them. */
  users: Row[];
  files: { path: string; data: Buffer }[];
}

export interface ErasureReceipt {
  company: { id: string; slug: string; name: string };
  erasedAt: string;
  /** Rows deleted per table. */
  tables: Record<string, number>;
  /** People with no other company, removed with their sign-in account. */
  usersDeleted: number;
  /** People who also belong to another company: only their membership went. */
  usersKept: number;
  filesRemoved: boolean;
  signInAccountsDeleted: number;
  identityProvidersRemoved: string[];
  /** Database backups still hold the data until they expire. */
  backupsExpireBy: string;
}

/** Tables that hold a company's rows: every table with a tenant_id column. */
export async function companyTables(db: PrismaClient | Tx): Promise<string[]> {
  const rows = await db.$queryRaw<{ table_name: string }[]>`
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
    ORDER BY c.table_name`;
  return rows.map((r) => r.table_name);
}

/** Foreign keys between company tables, child → parent, for the deletion order. */
async function foreignKeys(tx: Tx) {
  return tx.$queryRaw<{ child: string; parent: string; columns: string[]; parent_columns: string[] }[]>`
    SELECT cl.relname AS child, pl.relname AS parent,
           array(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n ORDER BY k.i) AS columns,
           array(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                 JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n ORDER BY k.i) AS parent_columns
    FROM pg_constraint con
    JOIN pg_class cl ON cl.oid = con.conrelid
    JOIN pg_class pl ON pl.oid = con.confrelid
    JOIN pg_namespace ns ON ns.oid = cl.relnamespace
    WHERE con.contype = 'f' AND ns.nspname = 'public'`;
}

async function findCompany(db: PrismaClient, slugOrId: string) {
  const rows = await db.$queryRaw<{ id: string; slug: string; name: string }[]>`
    SELECT id::text, slug, name FROM tenants WHERE slug = ${slugOrId} OR id::text = ${slugOrId}`;
  if (!rows[0]) throw new Error(`No company "${slugOrId}"`);
  return rows[0];
}

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unexpected table name ${name}`);
  return `"${name}"`;
};

/** Reads everything the company owns, as the owner, inside the company's context. */
export async function exportCompany(db: PrismaClient, slugOrId: string, files?: CompanyFiles): Promise<CompanyExport> {
  const company = await findCompany(db, slugOrId);
  const { tables, users } = await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${company.id}, true)`;
      const tables: Record<string, Row[]> = {};
      for (const table of await companyTables(tx)) {
        tables[table] = await tx.$queryRawUnsafe<Row[]>(
          `SELECT * FROM ${ident(table)} WHERE tenant_id = $1::uuid ORDER BY 1`,
          company.id,
        );
      }
      const users = await tx.$queryRaw<Row[]>`
        SELECT u.id, u.email, u.display_name, u.preferred_language, u.created_at
        FROM users u WHERE u.id IN (SELECT user_id FROM tenant_memberships WHERE tenant_id = ${company.id}::uuid)
        ORDER BY u.email`;
      return { tables, users };
    },
    { timeout: 120_000 },
  );
  const stored: { path: string; data: Buffer }[] = [];
  if (files) for await (const f of files.list(company.id)) stored.push(f);
  return {
    manifest: {
      format: 'delivery-platform-company-export',
      formatVersion: EXPORT_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      company,
      tables: Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.length])),
      users: users.length,
      files: stored.length,
    },
    tables,
    users,
    files: stored,
  };
}

/**
 * Deletes the company: every row of every company table, children before
 * parents, then people who belong to no other company, the company row, its
 * files and its sign-in accounts. One transaction for the database: it all
 * goes, or nothing does.
 */
export async function eraseCompany(
  db: PrismaClient,
  slugOrId: string,
  options: { files?: CompanyFiles; identity?: CompanyIdentity; backupRetentionDays: number },
): Promise<ErasureReceipt> {
  const company = await findCompany(db, slugOrId);
  const result = await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${company.id}, true)`;
      await tx.$queryRaw`SELECT set_config('app.erasing_tenant', ${company.id}, true)`;

      const idps = await tx.$queryRaw<{ idp_alias: string }[]>`SELECT idp_alias FROM sso_connections WHERE tenant_id = ${company.id}::uuid`;
      const memberRows = await tx.$queryRaw<{ id: string; subject: string | null; operator: boolean }[]>`
        SELECT u.id::text, u.keycloak_subject AS subject, u.platform_operator AS operator
        FROM users u WHERE u.id IN (SELECT user_id FROM tenant_memberships WHERE tenant_id = ${company.id}::uuid)`;
      // A person's memberships elsewhere are visible only as that person.
      const members: { id: string; subject: string | null; operator: boolean; others: number }[] = [];
      for (const m of memberRows) {
        await tx.$queryRaw`SELECT set_config('app.user_id', ${m.id}, true)`;
        const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM tenant_memberships WHERE user_id = ${m.id}::uuid AND tenant_id <> ${company.id}::uuid`;
        members.push({ ...m, others: n });
      }
      await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;

      const tables = await companyTables(tx);
      const fks = (await foreignKeys(tx)).filter((f) => tables.includes(f.child) && tables.includes(f.parent));
      const counts: Record<string, number> = {};
      for (const table of deletionOrder(tables, fks)) {
        const selfRefs = fks.filter((f) => f.child === table && f.parent === table);
        counts[table] = selfRefs.length
          ? await deleteTree(tx, table, company.id, selfRefs)
          : await tx.$executeRawUnsafe(`DELETE FROM ${ident(table)} WHERE tenant_id = $1::uuid`, company.id);
      }

      // People who were only in this company go too, unless they run the platform.
      const leaving = members.filter((m) => m.others === 0 && !m.operator);
      let usersDeleted = 0;
      for (const m of leaving) {
        // Another company's record may still name them (for example a support grant).
        try {
          await tx.$executeRaw`SAVEPOINT erase_user`;
          usersDeleted += await tx.$executeRaw`DELETE FROM users WHERE id = ${m.id}::uuid`;
          await tx.$executeRaw`RELEASE SAVEPOINT erase_user`;
        } catch {
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT erase_user`;
        }
      }
      const deleted = await tx.$executeRaw`DELETE FROM tenants WHERE id = ${company.id}::uuid`;
      if (deleted !== 1) throw new Error('the company row could not be deleted');
      return {
        counts,
        usersDeleted,
        usersKept: members.length - usersDeleted,
        subjects: leaving.map((m) => m.subject).filter((s): s is string => Boolean(s)),
        idps: idps.map((i) => i.idp_alias),
      };
    },
    { timeout: 300_000 },
  );

  // Outside the database: files and sign-in. Each step is safe to run again.
  if (options.files) await options.files.removeAll(company.id);
  let accounts = 0;
  if (options.identity) {
    for (const alias of result.idps) await options.identity.removeProvider(alias);
    for (const subject of result.subjects) {
      await options.identity.deleteAccount(subject);
      accounts++;
    }
  }
  const erasedAt = new Date();
  return {
    company,
    erasedAt: erasedAt.toISOString(),
    tables: result.counts,
    usersDeleted: result.usersDeleted,
    usersKept: result.usersKept,
    filesRemoved: Boolean(options.files),
    signInAccountsDeleted: accounts,
    identityProvidersRemoved: options.identity ? result.idps : [],
    backupsExpireBy: new Date(erasedAt.getTime() + options.backupRetentionDays * 86_400_000).toISOString().slice(0, 10),
  };
}

/** Children before parents. Throws on a cycle between tables. */
export function deletionOrder(tables: string[], fks: { child: string; parent: string }[]): string[] {
  const order: string[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (t: string) => {
    if (done.has(t)) return;
    if (visiting.has(t)) throw new Error(`foreign keys form a cycle through ${t}`);
    visiting.add(t);
    // Tables that point to t must be emptied first.
    for (const f of fks) if (f.parent === t && f.child !== t) visit(f.child);
    visiting.delete(t);
    done.add(t);
    order.push(t);
  };
  for (const t of [...tables].sort()) visit(t);
  return order;
}

/** A table that points to itself (replies to comments): leaves first. */
async function deleteTree(tx: Tx, table: string, tenantId: string, selfRefs: { columns: string[]; parent_columns: string[] }[]) {
  let total = 0;
  for (;;) {
    const referenced = selfRefs
      .map((f) => {
        const col = f.columns.find((c) => c !== 'tenant_id')!;
        const pcol = f.parent_columns[f.columns.indexOf(col)]!;
        return `${ident(pcol)} IN (SELECT ${ident(col)} FROM ${ident(table)} WHERE tenant_id = $1::uuid AND ${ident(col)} IS NOT NULL)`;
      })
      .join(' OR ');
    const n = await tx.$executeRawUnsafe(`DELETE FROM ${ident(table)} WHERE tenant_id = $1::uuid AND NOT (${referenced})`, tenantId);
    total += n;
    if (n === 0) {
      const left = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${ident(table)} WHERE tenant_id = $1::uuid`, tenantId);
      if (left[0]!.n > 0) throw new Error(`rows of ${table} point to each other in a loop`);
      return total;
    }
  }
}
