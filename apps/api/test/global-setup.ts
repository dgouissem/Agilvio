import { execSync } from 'node:child_process';
import pg from 'pg';

/**
 * Recreates the test database and applies every migration, so the tests run
 * against exactly the schema and policies that production gets.
 */
export default async function setup() {
  const ownerUrl =
    process.env.TEST_MIGRATION_DATABASE_URL ??
    'postgresql://dp_owner:dp_owner@localhost:5432/delivery_platform_test';
  const url = new URL(ownerUrl);
  const dbName = url.pathname.slice(1);
  const adminUrl = new URL(ownerUrl);
  adminUrl.pathname = '/postgres';

  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  // Through a shell, because npx is npx.cmd on Windows.
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl },
    stdio: 'pipe',
  });
}
