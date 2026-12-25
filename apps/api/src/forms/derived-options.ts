import type { Tx } from '../db/tenant-db.service.js';
import { closedOnBoard } from '../integrations/project-tools/defects.js';
import { ofTool, projectTool } from '../integrations/project-tools/tools.js';
import { releaseSource, RELEASE_SOURCES } from './release-sources.js';
import type { DerivedSource, FormDefinition } from './types.js';

/** One choice offered by a linked item; the label is what the screen shows. */
export interface DerivedOption {
  value: string;
  label: string;
}

type Data = Record<string, unknown>;

/**
 * Choices that come from other items (US-403 to US-405), per derived_choice
 * field of the form: the capabilities of the parent Epic, or the actors,
 * requirements, use cases and rules of the approved functional specifications that
 * cover the story's parent Feature. Only approved versions count, so a
 * specification being reworked keeps offering what was agreed.
 */
export async function derivedOptions(tx: Tx, projectId: string, form: FormDefinition, data: Data, itemId?: string) {
  const fields = form.fields.flatMap((f) => (f.type === 'derived_choice' ? [f] : []));
  // Table columns that offer choices from other items, found under "@<source>",
  // and sources only the checks read (the merged pull requests).
  const columnSources = [
    ...form.fields.flatMap((f) =>
      f.type === 'repeatable' ? f.columns.flatMap((c) => ((c.type === 'choice' || c.type === 'multi_choice') && 'derived' in c.choices ? [c.choices.derived] : [])) : [],
    ),
    ...checkSources(form),
  ].filter((s, i, all) => all.indexOf(s) === i);
  const result: Record<string, DerivedOption[]> = {};
  if (!fields.length && !columnSources.length) return result;

  const cache = new Map<DerivedSource, DerivedOption[]>();
  const get = async (source: DerivedSource) => {
    if (!cache.has(source)) cache.set(source, await load(tx, projectId, source, data, itemId));
    return cache.get(source)!;
  };
  for (const field of fields) result[field.key] = await get(field.source);
  for (const source of columnSources) result[`@${source}`] = await get(source);
  return result;
}

/** Only the values, for the checks on Submit. */
export function optionValues(options: Record<string, DerivedOption[]>) {
  return Object.fromEntries(Object.entries(options).map(([k, list]) => [k, list.map((o) => o.value)]));
}

/** "@<source>" references in the form's checks. */
function checkSources(form: FormDefinition): DerivedSource[] {
  const found = JSON.stringify(form.checks ?? []).match(/"@[a-z_]+"/g) ?? [];
  return found.map((s) => s.slice(2, -1) as DerivedSource);
}

/** Task states that mean done on the board, in the Agile, Scrum, Basic and CMMI processes. */
const DONE_TASK_STATES = new Set(['closed', 'done', 'completed']);

async function load(tx: Tx, projectId: string, source: DerivedSource, data: Data, itemId?: string): Promise<DerivedOption[]> {
  if (RELEASE_SOURCES.has(source)) return releaseSource(tx, projectId, source, data);
  if (source === 'strategy_test_cases' || source === 'strategy_measures') {
    const strategyId = stringOf(data.strategy);
    if (!strategyId) return [];
    const strategy = (await approvedData(tx, projectId, 'test_strategy', strategyId))[0];
    if (!strategy) return [];
    if (source === 'strategy_test_cases') {
      return rows(strategy.data.test_cases).flatMap((r) => {
        const id = stringOf(r.id);
        return id ? [{ value: id, label: `${id} ${short(stringOf(r.title) ?? '')}`.trim() }] : [];
      });
    }
    const out: DerivedOption[] = [];
    for (const r of rows(strategy.data.non_functional)) {
      const measure = stringOf(r.measure);
      if (measure && !out.some((o) => o.value === measure)) out.push({ value: measure, label: short(`${measure}${stringOf(r.target) ? ` (${r.target})` : ''}`) });
    }
    return out;
  }
  if (source === 'run_defects_fixed_on_board') {
    if (!itemId) return [];
    const bugs = await tx.toolDefect.findMany({ where: { runId: itemId, removedAt: null }, orderBy: { sentAt: 'asc' }, select: { system: true, defectKey: true, boardState: true, boardDone: true } });
    return ofTool(bugs, await projectTool(tx, projectId)).filter((b) => closedOnBoard(b)).map((b) => ({ value: b.defectKey, label: `${b.defectKey} (${b.boardState})` }));
  }
  if (source.startsWith('plan_')) {
    return fromPlan(tx, projectId, source, data, itemId);
  }

  if (source === 'epic_capabilities') {
    const epicId = stringOf(data.parent_epic);
    if (!epicId) return [];
    const epic = await approvedData(tx, projectId, 'epic', epicId);
    return strings(epic[0]?.data.capabilities).map((c) => ({ value: c, label: c }));
  }

  if (source === 'feature_stories') {
    // The approved stories of the design's Feature, kept by code (US-0004) so
    // exports and the trace read the same as the screen (US-901).
    const featureId = stringOf(data.feature);
    if (!featureId) return [];
    const stories = (await approvedData(tx, projectId, 'user_story')).filter((s) => s.data.parent_feature === featureId);
    return stories.map((s) => ({ value: s.code, label: `${s.code} ${short(s.title)}` }));
  }

  if (source === 'feature_story_criteria') {
    // Each acceptance criterion of the Feature's approved stories, by its
    // position in the approved version: "US-0001/AC-2" (US-1202).
    const featureId = stringOf(data.feature);
    if (!featureId) return [];
    const stories = (await approvedData(tx, projectId, 'user_story')).filter((s) => s.data.parent_feature === featureId);
    return stories.flatMap((story) => criteriaOf(story.data).map((text, i) => ({ value: `${story.code}/AC-${i + 1}`, label: `${story.code} AC-${i + 1}: ${short(text)}` })));
  }

  if (source === 'feature_performance_targets') {
    // The measured targets of the Feature's approved technical specifications.
    const featureId = stringOf(data.feature);
    if (!featureId) return [];
    const specs = (await approvedData(tx, projectId, 'technical_spec')).filter((s) => s.data.feature === featureId);
    const out: DerivedOption[] = [];
    for (const spec of specs) {
      for (const row of rows(spec.data.performance)) {
        const measure = stringOf(row.measure)?.trim();
        if (!measure) continue;
        const value = `${spec.code}: ${measure}`.slice(0, 200);
        if (!out.some((o) => o.value === value)) out.push({ value, label: short(`${value}${stringOf(row.target) ? ` (${row.target})` : ''}`) });
      }
    }
    return out;
  }

  if (source === 'story_tech_components') {
    // The components of the approved technical specifications of the story's
    // Feature (US-1102), kept as "TS-0001/CMP-02" like requirements are.
    const storyId = stringOf(data.story);
    if (!storyId) return [];
    const story = (await approvedData(tx, projectId, 'user_story', storyId))[0];
    const featureId = stringOf(story?.data.parent_feature);
    if (!featureId) return [];
    const specs = (await approvedData(tx, projectId, 'technical_spec')).filter((s) => s.data.feature === featureId);
    return specs.flatMap((spec) =>
      rows(spec.data.components).flatMap((row) => {
        const id = stringOf(row.id);
        return id ? [{ value: `${spec.code}/${id}`, label: `${spec.code} ${id}: ${short(stringOf(row.component) ?? '')}` }] : [];
      }),
    );
  }

  // A story names its Feature in parent_feature; a technical specification in feature.
  const featureId = stringOf(source === 'feature_spec_requirements' ? data.feature : data.parent_feature);
  if (!featureId) return [];
  const specs = (await approvedData(tx, projectId, 'functional_spec')).filter((s) =>
    strings(s.data.features).includes(featureId),
  );
  const out: DerivedOption[] = [];
  const seen = new Set<string>();
  const add = (value: string, label: string) => {
    if (seen.has(value)) return;
    seen.add(value);
    out.push({ value, label });
  };
  for (const spec of specs) {
    if (source === 'spec_actors') {
      for (const row of rows(spec.data.actors)) {
        const actor = stringOf(row.actor);
        if (actor) add(actor, actor);
      }
    } else {
      const [table, text] = source === 'spec_rules' ? ['rules', 'rule'] : source === 'spec_use_cases' ? ['use_cases', 'goal'] : ['requirements', 'text'];
      for (const row of rows(spec.data[table])) {
        const id = stringOf(row.id);
        if (!id) continue;
        add(`${spec.code}/${id}`, `${spec.code} ${id}: ${short(stringOf(row[text]) ?? '')}`);
      }
    }
  }
  return out;
}

/** Stage 10 sources, read through the record's approved development plan. */
async function fromPlan(tx: Tx, projectId: string, source: DerivedSource, data: Data, itemId?: string): Promise<DerivedOption[]> {
  const planId = stringOf(data.plan);
  if (!planId) return [];
  const plan = (await approvedData(tx, projectId, 'development_preparation', planId))[0];
  if (!plan) return [];
  const storyId = stringOf(plan.data.story);

  if (source === 'plan_open_tasks') {
    // Tasks sent to the board (F11.2) and not removed, whose state read back is not a done state.
    const tasks = await tx.toolTask.findMany({ where: { planId, removedAt: null }, orderBy: { sentAt: 'asc' } });
    return ofTool(tasks, await projectTool(tx, projectId))
      .sort((a, b) => a.taskKey.localeCompare(b.taskKey))
      .filter((t) => !(t.boardDone ?? DONE_TASK_STATES.has((t.boardState ?? '').toLowerCase())))
      .map((t) => ({ value: t.taskKey, label: `${t.taskKey} ${short(t.title)} (${t.boardState ?? '?'})` }));
  }

  if (source === 'plan_tech_components') {
    if (!storyId) return [];
    return load(tx, projectId, 'story_tech_components', { story: storyId });
  }

  // Pull requests linked by the release 2 code scan or by hand to the story,
  // the plan or this record; the address is the value.
  const itemIds = [storyId, planId, itemId].filter((id): id is string => !!id);
  const links = await tx.codeLink.findMany({
    where: {
      projectId,
      itemId: { in: itemIds },
      kind: 'pull',
      dismissedAt: null,
      ...(source === 'plan_merged_pull_requests' ? { state: 'merged' } : {}),
      ...(source === 'plan_merged_pull_requests_ci_not_passed' ? { state: 'merged', OR: [{ ciState: null }, { ciState: { not: 'passed' } }] } : {}),
    },
    orderBy: [{ repositoryFullName: 'asc' }, { number: 'asc' }],
    select: { url: true, repositoryFullName: true, number: true, title: true, state: true, ciState: true },
  });
  const out: DerivedOption[] = [];
  for (const l of links) {
    if (out.some((o) => o.value === l.url)) continue;
    // GitHub's own words for the state and the CI result (US-1405).
    const ci = l.state === 'closed' ? '' : `, CI ${l.ciState === 'none' || !l.ciState ? 'unknown' : l.ciState}`;
    out.push({ value: l.url, label: `${l.repositoryFullName}#${l.number ?? ''} ${short(l.title ?? '')} (${l.state}${ci})`.replace(/\s+\(/, ' (') });
  }
  return out;
}

/**
 * The latest approved version of each item of a stage (or of one item),
 * oldest code first.
 */
export async function approvedData(tx: Tx, projectId: string, stage: string, itemId?: string) {
  const items = await tx.item.findMany({
    where: { projectId, stage, ...(itemId ? { id: itemId } : {}) },
    select: {
      id: true,
      code: true,
      title: true,
      versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { data: true } },
    },
    orderBy: { code: 'asc' },
  });
  return items.flatMap((i) => (i.versions[0] ? [{ id: i.id, code: i.code, title: i.title, data: (i.versions[0].data ?? {}) as Data }] : []));
}

function stringOf(v: unknown) {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function rows(v: unknown): Data[] {
  return Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : [];
}

/** A story's acceptance criteria as one line each: Given/When/Then, or the free text. */
export function criteriaOf(data: Data): string[] {
  return rows(data.acceptance_criteria).map((r) => {
    const gwt = ['given', 'when', 'then'].map((k) => stringOf(r[k]) ?? '').filter(Boolean);
    return gwt.length ? gwt.join(' / ') : (stringOf(r.text) ?? '');
  });
}

function short(text: string) {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
