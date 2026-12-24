/**
 * Stage 12 choices and check sources (release 4, F16.1): which Features can
 * go into a release, the accepted defects of the chosen ones, and what
 * should stop or warn the release.
 */
import type { Tx } from '../db/tenant-db.service.js';
import { openDefects } from '../trace/defects.js';
import type { LiveItem } from '../trace/gaps.js';
import type { DerivedOption } from './derived-options.js';
import type { DerivedSource } from './types.js';

type Data = Record<string, unknown>;

/** Statuses that no longer count. */
const GONE = new Set(['rejected', 'superseded']);

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const rows = (v: unknown): Data[] => (Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : []);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const short = (s: string) => (s.length > 80 ? `${s.slice(0, 79)}…` : s);

interface Live extends LiveItem {
  approved: Data | null;
  createdAt: Date;
}

/** Items of these stages with their latest data and their latest approved data. */
async function live(tx: Tx, projectId: string, stages: string[]): Promise<Live[]> {
  const items = await tx.item.findMany({
    where: { projectId, stage: { in: stages } },
    select: {
      id: true,
      code: true,
      title: true,
      stage: true,
      status: true,
      createdAt: true,
      versions: { orderBy: { number: 'desc' }, select: { status: true, data: true } },
    },
    orderBy: { code: 'asc' },
  });
  return items
    .filter((i) => !GONE.has(i.status))
    .map((i) => ({
      id: i.id,
      code: i.code,
      title: i.title,
      stage: i.stage,
      status: i.status,
      createdAt: i.createdAt,
      data: (i.versions[0]?.data ?? {}) as Data,
      approved: (i.versions.find((v) => v.status === 'approved')?.data as Data | undefined) ?? null,
    }));
}

/** The Feature each test run checks, through its strategy. */
function runsByFeature(items: Live[]) {
  const strategyFeature = new Map(items.filter((i) => i.stage === 'test_strategy').map((s) => [s.id, text((s.approved ?? s.data).feature)]));
  const out = new Map<string, Live[]>();
  for (const run of items.filter((i) => i.stage === 'qa_validation').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const feature = strategyFeature.get(text(run.data.strategy) ?? '');
    if (feature) out.set(feature, [...(out.get(feature) ?? []), run]);
  }
  return out;
}

export async function releaseSource(tx: Tx, projectId: string, source: DerivedSource, data: Data): Promise<DerivedOption[]> {
  // Features are kept by code (FE-0001), like the stories of a design, so exports read well.
  const codes = new Set(strings(data.features));

  if (source === 'ready_features') {
    // US-1601: an approved Feature whose latest QA validation is approved.
    const items = await live(tx, projectId, ['feature', 'test_strategy', 'qa_validation']);
    const runs = runsByFeature(items);
    return items
      .filter((f) => f.stage === 'feature' && f.approved && runs.get(f.id)?.at(-1)?.approved)
      .map((f) => ({ value: f.code, label: short(`${f.code} ${f.title}`) }));
  }

  if (!codes.size) return [];
  const features = await tx.item.findMany({ where: { projectId, stage: 'feature', code: { in: [...codes] } }, select: { id: true, code: true } });
  const chosen = new Set(features.map((f) => f.id));
  const codeOf = new Map(features.map((f) => [f.id, f.code]));

  if (source === 'release_accepted_defects') {
    // US-1602: defects the Product Owner accepted, in the latest data of the chosen Features' runs.
    const runs = runsByFeature(await live(tx, projectId, ['test_strategy', 'qa_validation']));
    const out: DerivedOption[] = [];
    for (const featureId of chosen) {
      for (const run of runs.get(featureId) ?? []) {
        for (const d of rows(run.data.defects)) {
          const id = text(d.id);
          if (id && d.status === 'accepted') out.push({ value: `${run.code}/${id}`, label: short(`${run.code}/${id} ${text(d.title) ?? ''}`.trim()) });
        }
      }
    }
    return out;
  }

  if (source === 'release_open_defect_features') {
    const items = await live(tx, projectId, ['user_story', 'test_strategy', 'qa_validation']);
    const open = (await openDefects(tx, items)).filter((d) => (d.severity === 'critical' || d.severity === 'major') && d.featureId && chosen.has(d.featureId));
    return [...new Set(open.map((d) => codeOf.get(d.featureId!)!))].map((code) => ({ value: code, label: code }));
  }

  if (source === 'release_stories_without_implementation') {
    // US-1604: an approved story of a chosen Feature with no approved implementation record.
    const items = await live(tx, projectId, ['user_story', 'development_preparation', 'implementation']);
    const planStory = new Map(items.filter((i) => i.stage === 'development_preparation').map((p) => [p.id, text((p.approved ?? p.data).story)]));
    const built = new Set(items.filter((i) => i.stage === 'implementation' && i.approved).map((i) => planStory.get(text(i.approved!.plan) ?? '')));
    return items
      .filter((s) => s.stage === 'user_story' && s.approved && chosen.has(text(s.approved.parent_feature) ?? '') && !built.has(s.id))
      .map((s) => ({ value: s.code, label: short(`${s.code} ${s.title}`) }));
  }
  return [];
}

export const RELEASE_SOURCES = new Set<DerivedSource>(['ready_features', 'release_accepted_defects', 'release_open_defect_features', 'release_stories_without_implementation']);
