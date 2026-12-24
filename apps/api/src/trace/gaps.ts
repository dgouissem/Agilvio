/**
 * F13.2: what the new stages leave open, for the trace and the dashboard
 * (US-1304). Each item of stages 6 to 9 shows how many parts it holds
 * (screens, components, tasks, test cases), and a Feature lists the
 * acceptance criteria of its approved stories that no test case checks and
 * the approved requirements no component covers.
 */
import type { Tx } from '../db/tenant-db.service.js';
import { approvedData, criteriaOf } from '../forms/derived-options.js';

type Data = Record<string, unknown>;

/** Statuses that no longer count. */
const GONE = new Set(['rejected', 'superseded']);

/** The table holding each new stage's parts, read on the trace. */
const PARTS: Record<string, { field: string; kind: 'screens' | 'components' | 'tasks' | 'test_cases' }> = {
  ux_ui_design: { field: 'screens', kind: 'screens' },
  technical_spec: { field: 'components', kind: 'components' },
  development_preparation: { field: 'tasks', kind: 'tasks' },
  test_strategy: { field: 'test_cases', kind: 'test_cases' },
};

/** How many screens, components, tasks or test cases an item holds; null for other stages. */
export function partsOf(stage: string, data: Data) {
  const p = PARTS[stage];
  return p ? { kind: p.kind, count: rows(data[p.field]).length } : null;
}

export interface LiveItem {
  id: string;
  code: string;
  title: string;
  stage: string;
  status: string;
  data: Data;
}

/**
 * Acceptance criteria ("US-0001/AC-2") of approved stories that no case of a
 * live test strategy checks. With a Feature, only its stories.
 */
export async function criteriaWithoutCase(tx: Tx, projectId: string, items: LiveItem[], featureId?: string) {
  const checked = new Set(
    items.filter((i) => i.stage === 'test_strategy' && !GONE.has(i.status)).flatMap((i) => rows(i.data.test_cases).map((r) => text(r.criterion))),
  );
  const stories = (await approvedData(tx, projectId, 'user_story')).filter((s) => !featureId || s.data.parent_feature === featureId);
  const live = new Set(items.filter((i) => !GONE.has(i.status)).map((i) => i.id));
  return stories
    .filter((s) => live.has(s.id))
    .flatMap((s) =>
      criteriaOf(s.data).flatMap((t, n) => {
        const ref = `${s.code}/AC-${n + 1}`;
        const featureOf = typeof s.data.parent_feature === 'string' ? s.data.parent_feature : null;
        return checked.has(ref) ? [] : [{ storyId: s.id, storyCode: s.code, featureId: featureOf, ref, text: t }];
      }),
    );
}

/**
 * Requirements ("FS-0001/FR-02") of approved functional specifications that
 * no component of a live technical specification covers. With a Feature,
 * only specifications covering it and technical specifications built on it.
 */
export async function requirementsWithoutComponent(tx: Tx, projectId: string, items: LiveItem[], featureId?: string) {
  const covered = new Set(
    items
      .filter((i) => i.stage === 'technical_spec' && !GONE.has(i.status) && (!featureId || i.data.feature === featureId))
      .flatMap((i) => rows(i.data.components).flatMap((c) => strings(c.requirements))),
  );
  const live = new Set(items.filter((i) => !GONE.has(i.status)).map((i) => i.id));
  const specs = (await approvedData(tx, projectId, 'functional_spec')).filter((s) => live.has(s.id) && (!featureId || strings(s.data.features).includes(featureId)));
  return specs.flatMap((s) =>
    rows(s.data.requirements)
      .filter((r) => typeof r.id === 'string' && !covered.has(`${s.code}/${r.id as string}`))
      .map((r) => ({ specId: s.id, specCode: s.code, ref: `${s.code}/${r.id as string}`, text: text(r.text) })),
  );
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
