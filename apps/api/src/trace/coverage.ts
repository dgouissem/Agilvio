/**
 * F10.2: which components of the technical specifications cover each
 * functional requirement (US-1005), and telling people when a newly
 * approved functional specification adds a requirement no component covers
 * (US-1006). A component names requirements as "<spec code>/<FR-xx>".
 */
import type { TenantContext } from '../common/request-context.js';
import type { Tx } from '../db/tenant-db.service.js';

type Data = Record<string, unknown>;

export interface TechSpecItem {
  id: string;
  code: string;
  title: string;
  status: string;
  data: Data;
}

/** Statuses that no longer count. */
const GONE = new Set(['rejected', 'superseded']);

/** US-1005: for each requirement of a specification, the components that cover it. */
export function requirementCoverage(spec: { code: string; data: Data }, techSpecs: TechSpecItem[]) {
  const live = techSpecs.filter((t) => !GONE.has(t.status)).sort((a, b) => a.code.localeCompare(b.code));
  return rows(spec.data.requirements)
    .filter((r) => typeof r.id === 'string')
    .map((r) => {
      const ref = `${spec.code}/${r.id as string}`;
      const components = live.flatMap((t) =>
        rows(t.data.components)
          .filter((c) => strings(c.requirements).includes(ref))
          .map((c) => ({ itemId: t.id, itemCode: t.code, status: t.status, id: text(c.id), component: text(c.component) })),
      );
      return { id: r.id as string, text: text(r.text), components };
    });
}

/** The requirements ("FS-0001/FR-01") of approved specifications that a technical specification's components leave out. */
export function uncoveredBy(techSpecData: Data, specs: { code: string; data: Data }[]) {
  const covered = new Set(rows(techSpecData.components).flatMap((c) => strings(c.requirements)));
  return specs
    .sort((a, b) => a.code.localeCompare(b.code))
    .flatMap((s) =>
      rows(s.data.requirements)
        .filter((r) => typeof r.id === 'string' && !covered.has(`${s.code}/${r.id as string}`))
        .map((r) => ({ ref: `${s.code}/${r.id as string}`, specCode: s.code, id: r.id as string, text: text(r.text) })),
    );
}

/** The approved version's data of each functional specification covering this Feature. */
export async function approvedSpecsOf(tx: Tx, projectId: string, featureId: string) {
  const specs = await tx.item.findMany({
    where: { projectId, stage: 'functional_spec', status: { notIn: ['rejected', 'superseded'] } },
    select: { id: true, code: true, versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
  });
  return specs.flatMap((s) => {
    const data = (s.versions[0]?.data ?? null) as Data | null;
    return data && strings(data.features).includes(featureId) ? [{ id: s.id, code: s.code, data }] : [];
  });
}

/**
 * US-1006: a functional specification was just approved. For each Feature it
 * covers, the owners of the live technical specifications, and the
 * specification's owner, hear about requirements this version added that a
 * technical specification does not cover yet.
 */
export async function notifyNewUncovered(
  tx: Tx,
  ctx: TenantContext,
  spec: { id: string; projectId: string; code: string; ownerId: string },
  versionNumber: number,
) {
  const versions = await tx.itemVersion.findMany({
    where: { itemId: spec.id, number: { lte: versionNumber } },
    orderBy: { number: 'desc' },
    select: { number: true, status: true, data: true },
  });
  const current = versions.find((v) => v.number === versionNumber);
  if (!current) return [];
  const data = (current.data ?? {}) as Data;
  // The version approved before this one, now replaced; none for a first approval.
  const previous = versions.find((v) => v.number < versionNumber && v.status === 'superseded');
  const before = new Set(rows(((previous?.data ?? {}) as Data).requirements).map((r) => r.id));
  const added = rows(data.requirements).filter((r) => typeof r.id === 'string' && !before.has(r.id));
  if (!previous || !added.length) return [];

  const techSpecs = await tx.item.findMany({
    where: { projectId: spec.projectId, stage: 'technical_spec', status: { notIn: ['rejected', 'superseded'] } },
    select: { id: true, ownerId: true, versions: { orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
  });
  const told: { techSpecId: string; userIds: string[]; requirements: string[] }[] = [];
  for (const t of techSpecs) {
    const tData = (t.versions[0]?.data ?? {}) as Data;
    if (typeof tData.feature !== 'string' || !strings(data.features).includes(tData.feature)) continue;
    const covered = new Set(rows(tData.components).flatMap((c) => strings(c.requirements)));
    const missing = added.map((r) => `${spec.code}/${r.id as string}`).filter((ref) => !covered.has(ref));
    if (!missing.length) continue;
    const userIds = [...new Set([t.ownerId, spec.ownerId])];
    for (const userId of userIds) {
      await tx.notification.create({ data: { tenantId: ctx.tenantId, userId, kind: 'requirement_uncovered', actorId: ctx.userId, itemId: t.id } });
    }
    told.push({ techSpecId: t.id, userIds, requirements: missing });
  }
  return told;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [];
}

function rows(v: unknown): Data[] {
  return Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : [];
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
