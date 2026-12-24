/**
 * F16.2 (US-1607): once a release is approved, each item it covers is
 * marked "released in" it: its Features, their approved stories, and the
 * approved designs, specifications, plans, implementation records, test
 * strategies and test runs of those Features and stories. Rows are written
 * once and never changed (decision Q6: states stay with the team).
 */
import type { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import type { Tx } from '../db/tenant-db.service.js';
import { releaseName } from '../exports/release-notes.js';

type Data = Record<string, unknown>;
export const RELEASE_STAGE = 'acceptance_release';

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The approved items a release covers, by id. */
export async function coveredItems(tx: Tx, projectId: string, data: Data): Promise<string[]> {
  const codes = Array.isArray(data.features) ? data.features.filter((c): c is string => typeof c === 'string') : [];
  if (!codes.length) return [];
  const items = await tx.item.findMany({
    where: { projectId, stage: { in: ['feature', 'user_story', 'ux_ui_design', 'technical_spec', 'test_strategy', 'development_preparation', 'implementation', 'qa_validation'] } },
    select: { id: true, code: true, stage: true, versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
  });
  const approved = items.filter((i) => i.versions[0]).map((i) => ({ id: i.id, code: i.code, stage: i.stage, data: (i.versions[0]!.data ?? {}) as Data }));
  const of = (stage: string, field: string, parents: Set<string>) => new Set(approved.filter((i) => i.stage === stage && parents.has(text(i.data[field]) ?? '')).map((i) => i.id));
  const features = new Set(approved.filter((i) => i.stage === 'feature' && codes.includes(i.code)).map((i) => i.id));
  const stories = of('user_story', 'parent_feature', features);
  const strategies = of('test_strategy', 'feature', features);
  const plans = of('development_preparation', 'story', stories);
  return [
    ...features,
    ...stories,
    ...of('ux_ui_design', 'feature', features),
    ...of('technical_spec', 'feature', features),
    ...strategies,
    ...plans,
    ...of('implementation', 'plan', plans),
    ...of('qa_validation', 'strategy', strategies),
  ];
}

/** Called in the release's approval transaction. */
export async function markReleased(tx: Tx, ctx: TenantContext, audit: AuditService, release: { id: string; projectId: string; code: string }, version: { number: number; data: unknown }) {
  const data = (version.data ?? {}) as Data;
  const ids = await coveredItems(tx, release.projectId, data);
  const name = releaseName(data, release.code).slice(0, 100);
  const releasedAt = new Date();
  const made = await tx.itemRelease.createMany({
    data: ids.map((itemId) => ({ tenantId: ctx.tenantId, projectId: release.projectId, itemId, releaseId: release.id, releaseVersion: version.number, releaseName: name, releasedAt })),
    skipDuplicates: true,
  });
  await audit.record(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action: 'release.items_marked',
    recordType: 'Item',
    recordId: release.id,
    correlationId: ctx.correlationId,
    details: { code: release.code, version: version.number, items: made.count },
  });
  return made.count;
}

/** The releases an item went out in, latest first. */
export async function releasedIn(tx: Tx, itemId: string) {
  const rows = await tx.itemRelease.findMany({
    where: { itemId },
    orderBy: { releasedAt: 'desc' },
    select: { releaseId: true, releaseName: true, releaseVersion: true, releasedAt: true, release: { select: { code: true } } },
  });
  return rows.map((r) => ({ id: r.releaseId, code: r.release.code, name: r.releaseName, version: r.releaseVersion, releasedAt: r.releasedAt }));
}
