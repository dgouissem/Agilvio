import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Same rule as src/load-env.ts, which the image build does not have yet at this point.
if (process.env.NODE_ENV !== 'production' && existsSync('.env')) process.loadEnvFile('.env');

// Migrations run as the database owner (MIGRATION_DATABASE_URL).
// The API itself connects with DATABASE_URL as the restricted dp_app role.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url:
      process.env.MIGRATION_DATABASE_URL ??
      'postgresql://dp_owner:dp_owner@localhost:5432/delivery_platform',
  },
});
