import '../src/load-env.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

/** A client connected as the database owner, for operator scripts only. */
export function ownerClient() {
  const url =
    process.env.MIGRATION_DATABASE_URL ??
    'postgresql://dp_owner:dp_owner@localhost:5432/delivery_platform';
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}
