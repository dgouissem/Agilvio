/**
 * F12.2: test coverage. A test case of a test strategy (stage 9) names the
 * acceptance criterion it checks as "<story code>/AC-<n>", n being the
 * criterion's place in the story's approved version (US-1202). These helpers
 * read that back: the cases checking each criterion of a story (US-1205), and
 * the cases to review because an approved story version changed their
 * criterion after the strategy was last approved (US-1206).
 */
import type { TenantContext } from '../common/request-context.js';
import type { Tx } from '../db/tenant-db.service.js';
import { criteriaOf } from '../forms/derived-options.js';

type Data = Record<string, unknown>;

/** Statuses that no longer count. */
const GONE = new Set(['rejected', 'superseded']);
/** Versions that were approved at some point: the current one, and those it replaced. */
const WAS_APPROVED = ['approved', 'superseded'];

export interface StoryVersion {
  number: number;
  data: Data;
  decidedAt: Date | null;
}

export interface StrategyItem {
  id: string;
  code: string;
  title: string;
  status: string;
  data: Data;
  /** When its cases were last agreed: its latest approval, or its creation when never approved. */
  baseline: Date;
}

/**
 * When each criterion of a story last changed, by place (1, 2…): a later
 * approved version that words it differently, or drops it. The first
 * approved version changes nothing; cases are written against it.
 */
export function criterionChanges(versions: StoryVersion[]): Map<number, Date> {
  const approved = versions.filter((v) => v.decidedAt).sort((a, b) => a.number - b.number);
  const changes = new Map<number, Date>();
  for (let i = 1; i < approved.length; i++) {
    const before = criteriaOf(approved[i - 1]!.data);
    const after = criteriaOf(approved[i]!.data);
    for (let n = 0; n < Math.max(before.length, after.length); n++) {
      if (before[n] !== after[n]) changes.set(n + 1, approved[i]!.decidedAt!);
    }
  }
  return changes;
}

/** The place n of "US-0001/AC-n" when it is a criterion of this story. */
function placeOf(ref: unknown, storyCode: string) {
  if (typeof ref !== 'string' || !ref.startsWith(`${storyCode}/AC-`)) return null;
  const n = Number(ref.slice(storyCode.length + 4));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * US-1205: each acceptance criterion of the story (as last approved) with
 * the cases of live strategies that check it. A criterion the approved
 * story no longer has is listed too while cases still point to it.
 */
export function testCoverage(story: { code: string; data: Data }, strategies: StrategyItem[], changes: Map<number, Date>) {
  const criteria = criteriaOf(story.data);
  const cases = new Map<number, ReturnType<typeof caseOf>[]>();
  for (const s of strategies.filter((x) => !GONE.has(x.status)).sort((a, b) => a.code.localeCompare(b.code))) {
    for (const row of rows(s.data.test_cases)) {
      const n = placeOf(row.criterion, story.code);
      if (n === null) continue;
      const changed = changes.get(n);
      (cases.get(n) ?? cases.set(n, []).get(n)!).push(caseOf(s, row, !!changed && changed > s.baseline));
    }
  }
  const places = [...new Set([...criteria.map((_, i) => i + 1), ...cases.keys()])].sort((a, b) => a - b);
  return places.map((n) => ({ id: `AC-${n}`, text: criteria[n - 1] ?? null, cases: cases.get(n) ?? [] }));
}

function caseOf(s: StrategyItem, row: Data, toReview: boolean) {
  return { itemId: s.id, itemCode: s.code, status: s.status, id: text(row.id), title: text(row.title), kind: text(row.kind) || null, toReview };
}

/** US-1206: the cases of one strategy whose criterion changed after it was last approved. */
export function casesToReview(strategy: StrategyItem, changesByStory: Map<string, Map<number, Date>>) {
  return rows(strategy.data.test_cases).flatMap((row) => {
    const ref = text(row.criterion);
    const slash = ref.lastIndexOf('/AC-');
    if (slash < 0) return [];
    const storyCode = ref.slice(0, slash);
    const n = placeOf(ref, storyCode);
    const changed = n === null ? undefined : changesByStory.get(storyCode)?.get(n);
    return changed && changed > strategy.baseline ? [{ id: text(row.id), title: text(row.title), criterion: ref }] : [];
  });
}

/** The approved-ever versions of stories, for criterionChanges. */
export async function storyVersions(tx: Tx, storyIds: string[]) {
  const versions = await tx.itemVersion.findMany({
    where: { itemId: { in: storyIds }, status: { in: WAS_APPROVED as never } },
    select: { itemId: true, number: true, data: true, decidedAt: true },
  });
  const out = new Map<string, StoryVersion[]>();
  for (const v of versions) (out.get(v.itemId) ?? out.set(v.itemId, []).get(v.itemId)!).push({ number: v.number, data: (v.data ?? {}) as Data, decidedAt: v.decidedAt });
  return out;
}

/** When each strategy's cases were last agreed (see StrategyItem.baseline). */
export async function strategyBaselines(tx: Tx, strategyIds: string[]) {
  const [items, approved] = await Promise.all([
    tx.item.findMany({ where: { id: { in: strategyIds } }, select: { id: true, createdAt: true } }),
    tx.itemVersion.groupBy({ by: ['itemId'], where: { itemId: { in: strategyIds }, status: { in: WAS_APPROVED as never } }, _max: { decidedAt: true } }),
  ]);
  const last = new Map(approved.map((a) => [a.itemId, a._max.decidedAt]));
  return new Map(items.map((i) => [i.id, last.get(i.id) ?? i.createdAt]));
}

/**
 * US-1206: a user story was just approved. When this version words a
 * criterion differently from the version it replaces, or drops it, the
 * owners of live test strategies with cases on that criterion are told.
 */
export async function notifyChangedCriteria(
  tx: Tx,
  ctx: TenantContext,
  story: { id: string; projectId: string; code: string },
  versionNumber: number,
) {
  const versions = await tx.itemVersion.findMany({
    where: { itemId: story.id, number: { lte: versionNumber }, OR: [{ number: versionNumber }, { status: 'superseded' }] },
    orderBy: { number: 'desc' },
    take: 2,
    select: { number: true, data: true, decidedAt: true },
  });
  if (versions.length < 2 || versions[0]!.number !== versionNumber) return [];
  const changed = [...criterionChanges(versions.map((v) => ({ ...v, data: (v.data ?? {}) as Data, decidedAt: v.decidedAt ?? new Date() }))).keys()];
  if (!changed.length) return [];
  const refs = new Set(changed.map((n) => `${story.code}/AC-${n}`));

  const strategies = await tx.item.findMany({
    where: { projectId: story.projectId, stage: 'test_strategy', status: { notIn: ['rejected', 'superseded'] } },
    select: { id: true, ownerId: true, versions: { orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
  });
  const told: { strategyId: string; userId: string; criteria: string[] }[] = [];
  for (const s of strategies) {
    const hit = [...new Set(rows(((s.versions[0]?.data ?? {}) as Data).test_cases).map((r) => text(r.criterion)).filter((c) => refs.has(c)))].sort();
    if (!hit.length) continue;
    await tx.notification.create({ data: { tenantId: ctx.tenantId, userId: s.ownerId, kind: 'criterion_changed', actorId: ctx.userId, itemId: s.id } });
    told.push({ strategyId: s.id, userId: s.ownerId, criteria: hit });
  }
  return told;
}

function rows(v: unknown): Data[] {
  return Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : [];
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
