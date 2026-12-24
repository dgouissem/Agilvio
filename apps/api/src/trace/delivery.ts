/**
 * F17.2 (US-1704): the gaps between building, testing and releasing. Stories
 * with no approved implementation record, test cases with no result in the
 * latest test run of their strategy, and approved Features in no release.
 * Rejected and replaced items show nothing.
 */
type Data = Record<string, unknown>;

export interface DeliveryItem {
  id: string;
  code: string;
  title: string;
  stage: string;
  status: string;
  data: Data;
}

const GONE = new Set(['rejected', 'superseded']);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const rows = (v: unknown): Data[] => (Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : []);
const byCode = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code);

/** Approved stories (of one Feature, when given) with no approved implementation record through any of their plans. */
export function storiesWithoutImplementation(items: DeliveryItem[], featureId?: string) {
  const live = items.filter((i) => !GONE.has(i.status));
  const planStory = new Map(live.filter((i) => i.stage === 'development_preparation').map((p) => [p.id, text(p.data.story)]));
  const built = new Set(
    live
      .filter((i) => i.stage === 'implementation' && i.status === 'approved')
      .map((r) => planStory.get(text(r.data.plan) ?? ''))
      .filter((s): s is string => !!s),
  );
  return items
    .filter((i) => i.stage === 'user_story' && i.status === 'approved' && (!featureId || i.data.parent_feature === featureId) && !built.has(i.id))
    .sort(byCode)
    .map((s) => ({ id: s.id, code: s.code, title: s.title, featureId: text(s.data.parent_feature) }));
}

/**
 * Test cases of approved strategies (of one Feature, or one run, when given)
 * with no result in the latest test run of the strategy. A strategy with no
 * run yet is not flagged: testing has not started.
 */
export function casesWithoutResult(items: DeliveryItem[], scope: { featureId?: string; runId?: string } = {}) {
  const live = items.filter((i) => !GONE.has(i.status));
  const strategies = live.filter((i) => i.stage === 'test_strategy' && i.status === 'approved' && (!scope.featureId || i.data.feature === scope.featureId));
  const out: { strategyId: string; strategyCode: string; runId: string; runCode: string; caseId: string; title: string; featureId: string | null }[] = [];
  for (const s of strategies.sort(byCode)) {
    const runs = live.filter((i) => i.stage === 'qa_validation' && i.data.strategy === s.id).sort(byCode);
    const run = runs.at(-1);
    if (!run || (scope.runId && run.id !== scope.runId)) continue;
    const done = new Set(rows(run.data.results).filter((r) => text(r.result)).map((r) => text(r.case)));
    for (const c of rows(s.data.test_cases)) {
      const id = text(c.id);
      if (id && !done.has(id)) out.push({ strategyId: s.id, strategyCode: s.code, runId: run.id, runCode: run.code, caseId: id, title: text(c.title) ?? '', featureId: text(s.data.feature) });
    }
  }
  return out;
}

/** Approved Features no approved release covers yet. */
export function featuresInNoRelease(items: DeliveryItem[], released: Set<string>) {
  return items
    .filter((i) => i.stage === 'feature' && i.status === 'approved' && !released.has(i.id))
    .sort(byCode)
    .map((f) => ({ id: f.id, code: f.code, title: f.title }));
}
