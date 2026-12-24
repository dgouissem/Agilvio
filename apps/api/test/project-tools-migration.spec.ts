/**
 * US-1803: a company that already uses Azure DevOps keeps its mapping, links
 * and history when the tables become the tables of every tool. Runs the real
 * migration on a database that holds data from before it.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

const MIGRATION = '20261225100000_project_tools';
/** F18.2: ticket keys, areas only where the tool has them, and the tool of each sync. */
const CONNECTORS = '20261225120000_tool_connectors';
const dir = join(import.meta.dirname, '../prisma/migrations');
const url = new URL(process.env.MIGRATION_DATABASE_URL!);
const name = `${url.pathname.slice(1)}_tools`;
const at = (db: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return new pg.Client({ connectionString: u.toString() });
};
const admin = at('postgres');
let db: pg.Client;

const ids = { tenant: randomUUID(), user: randomUUID(), mapped: randomUUID(), other: randomUUID(), item: randomUUID(), connection: randomUUID() };
const read = (file: string) => readFileSync(join(dir, file, 'migration.sql'), 'utf8');
const insert = (table: string, row: Record<string, unknown>) =>
  db.query(
    `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
const one = async (sql: string) => (await db.query(sql)).rows[0];
const asCompany = () => db.query(`SELECT set_config('app.tenant_id', $1, false)`, [ids.tenant]);

beforeAll(async () => {
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  db = at(name);
  await db.connect();
  const before = readdirSync(dir).filter((f) => /^\d/.test(f) && f < MIGRATION).sort();
  // Prisma's own table, which one migration touches.
  await db.query('CREATE TABLE _prisma_migrations (id TEXT)');
  for (const f of before) await db.query(read(f));

  await asCompany();
  const { tenant: tenant_id, user, mapped: project_id, item, connection } = ids;
  await insert('tenants', { id: tenant_id, slug: 'acme', name: 'Acme' });
  await insert('users', { id: user, email: 'a@example.test', display_name: 'A' });
  await insert('projects', { id: project_id, tenant_id, key: 'MOB', name: 'Mobile' });
  await insert('projects', { id: ids.other, tenant_id, key: 'CRM', name: 'Not mapped' });
  await insert('items', { id: item, tenant_id, project_id, stage: 'development_preparation', code: 'DP-0001', title: 'Plan', owner_id: user, created_by: user });
  await insert('integration_connections', { id: connection, tenant_id, kind: 'azure_devops', status: 'active', settings: '{}', created_by: user, updated_by: user });
  await insert('ado_project_mappings', { id: randomUUID(), tenant_id, project_id, connection_id: connection, ado_project_id: 'p-1', ado_project_name: 'Mobile Banking', area_path: 'Mobile', process: 'agile', process_name: 'Agile', types: '{"epic":1}', task_type: 'Task', bug_type: 'Bug', created_by: user, updated_by: user });
  await insert('external_references', { id: randomUUID(), tenant_id, project_id, item_id: item, system: 'azure_devops', external_id: '101', url: 'https://dev.azure.com/1', ado_rev: 4, ado_state: 'Active', ado_sprint: 'Sprint 3', ado_effort: 8 });
  const ticket = { tenant_id, project_id, title: 'T', url: 'https://dev.azure.com/2', external_project: 'p-1', sent_at: new Date(), ado_state: 'Closed', ado_assignee: 'Dana' };
  await insert('ado_tasks', { ...ticket, id: randomUUID(), plan_id: item, task_key: 'TSK-01', work_item_id: 501, sent_version: 1, ado_remaining_work: 2 });
  await insert('ado_defects', { ...ticket, id: randomUUID(), run_id: item, defect_key: 'DEF-01', work_item_id: 601, sent_hash: 'h' });
  await insert('ado_proposals', { id: randomUUID(), tenant_id, project_id, item_id: item, work_item_id: '101', ado_rev: 5, approved_version: 1, fields: '{}' });
  for (const kind of ['push_item', 'publish_github']) await insert('sync_jobs', { id: randomUUID(), tenant_id, project_id, item_id: item, kind, dedupe_key: kind, payload: '{}', status: 'succeeded', created_by: user });
  await db.query(`SELECT set_config('app.tenant_id', '', false)`);

  await db.query(read(MIGRATION));
}, 60_000);

afterAll(async () => {
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

it('keeps every mapping, link, task, defect and proposal, now under Azure DevOps', async () => {
  await asCompany();
  expect(await one('SELECT * FROM tool_project_mappings')).toMatchObject({ system: 'azure_devops', external_project_id: 'p-1', external_project_name: 'Mobile Banking', area_path: 'Mobile', types: { epic: 1 }, task_type: 'Task', bug_type: 'Bug' });
  expect(await one('SELECT * FROM external_references')).toMatchObject({ external_id: '101', board_rev: 4, board_state: 'Active', board_sprint: 'Sprint 3', board_effort: 8 });
  expect(await one('SELECT * FROM tool_tasks')).toMatchObject({ system: 'azure_devops', work_item_id: 501, board_state: 'Closed', board_assignee: 'Dana', board_remaining_work: 2 });
  expect(await one('SELECT * FROM tool_defects')).toMatchObject({ system: 'azure_devops', work_item_id: 601, board_state: 'Closed' });
  expect(await one('SELECT * FROM tool_proposals')).toMatchObject({ system: 'azure_devops', board_rev: 5, status: 'open' });
});

it('a mapped project keeps Azure DevOps as its tool; another one has none yet', async () => {
  await asCompany();
  expect((await db.query('SELECT key, project_tool FROM projects ORDER BY key')).rows).toEqual([
    { key: 'CRM', project_tool: null },
    { key: 'MOB', project_tool: 'azure_devops' },
  ]);
});

it('the companies stay apart, and the API still cannot delete what was sent', async () => {
  await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [randomUUID()]);
  for (const t of ['projects', 'tool_project_mappings', 'tool_tasks', 'tool_defects', 'tool_proposals']) {
    expect((await one(`SELECT count(*)::int AS n FROM ${t}`)).n, t).toBe(0);
    expect(await one(`SELECT relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class WHERE oid = '${t}'::regclass`), t).toEqual({ on: true, forced: true });
  }
  for (const t of ['tool_tasks', 'tool_defects', 'tool_proposals']) {
    expect((await one(`SELECT has_table_privilege('dp_app', '${t}', 'DELETE') AS can`)).can, t).toBe(false);
  }
  const left = await db.query(`SELECT conname AS n FROM pg_constraint WHERE conname LIKE 'ado\\_%' UNION SELECT indexname FROM pg_indexes WHERE indexname LIKE 'ado\\_%' UNION SELECT polname FROM pg_policy WHERE polname LIKE 'ado\\_%'`);
  expect(left.rows).toEqual([]);
});

it('then takes tickets of any tool, and still keeps everything', async () => {
  await db.query(read(CONNECTORS));
  await asCompany();
  expect(await one('SELECT * FROM tool_project_mappings')).toMatchObject({ area: 'Mobile', process: 'agile', process_name: 'Agile', priorities: null, types: { epic: 1 } });
  expect(await one('SELECT * FROM tool_tasks')).toMatchObject({ ticket_id: '501', board_state: 'Closed' });
  expect(await one('SELECT * FROM tool_defects')).toMatchObject({ ticket_id: '601' });
  expect(await one('SELECT * FROM tool_proposals')).toMatchObject({ ticket_id: '101', board_rev: 5 });
  expect(await one('SELECT * FROM external_references')).toMatchObject({ external_id: '101', board_rev: 4 });
  // Earlier syncs say which tool they were for; GitHub publishing is not a project tool.
  expect((await db.query('SELECT kind, tool FROM sync_jobs ORDER BY kind')).rows).toEqual([
    { kind: 'publish_github', tool: null },
    { kind: 'push_item', tool: 'azure_devops' },
  ]);
  expect((await one(`SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = 'sync_jobs'::regclass`)).forced).toBe(true);
});
