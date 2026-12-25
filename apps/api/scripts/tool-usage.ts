/**
 * US-1911: what the platform's calls to Jira take from the hourly allowance
 * all companies share, per hour (UTC) and per company. Counts only.
 *
 *   npm run tool:usage -w apps/api -- [--hours 24]
 */
import { parseArgs } from 'node:util';
import { ownerClient } from './owner-client.js';

/** What an app gets by default: https://developer.atlassian.com/cloud/jira/platform/rate-limiting */
const ALLOWANCE = 65_000;

const { values } = parseArgs({ options: { hours: { type: 'string', default: '24' } } });
const since = new Date(Date.now() - Number(values.hours) * 3_600_000);
const db = ownerClient();
try {
  const hours = new Map<string, { points: number; refused: number }>();
  const companies: { company: string; calls: number; points: number; refused: number }[] = [];
  for (const tenant of await db.tenant.findMany({ select: { id: true, slug: true } })) {
    // The owner sees one company at a time too.
    const rows = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
      return tx.toolUsage.findMany({ where: { tenantId: tenant.id, system: 'jira', hour: { gte: since } } });
    });
    if (!rows.length) continue;
    const total = { company: tenant.slug, calls: 0, points: 0, refused: 0 };
    for (const r of rows) {
      total.calls += r.calls;
      total.points += r.points;
      total.refused += r.refused;
      const hour = hours.get(r.hour.toISOString()) ?? { points: 0, refused: 0 };
      hours.set(r.hour.toISOString(), { points: hour.points + r.points, refused: hour.refused + r.refused });
    }
    companies.push(total);
  }
  if (!companies.length) console.log('No calls to Jira in this time.');
  else {
    console.table([...hours].sort(([a], [b]) => a.localeCompare(b)).map(([hour, h]) => ({ hour, ...h, allowance: `${((h.points / ALLOWANCE) * 100).toFixed(1)}%` })));
    console.table(companies.sort((a, b) => b.points - a.points));
  }
} finally {
  await db.$disconnect();
}
