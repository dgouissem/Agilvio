/**
 * F15.2 (US-1507): the open defects of the QA validations, per Feature and
 * per story, for the dashboard and the trace. A defect is open while its
 * run says so and its bug is not closed on the board; critical ones come
 * first.
 */
import type { Tx } from '../db/tenant-db.service.js';
import { closedOnBoard } from '../integrations/project-tools/defects.js';
import type { ProjectTool } from '../integrations/project-tools/tools.js';
import type { LiveItem } from './gaps.js';

type Data = Record<string, unknown>;

/** Statuses that no longer count. */
const GONE = new Set(['rejected', 'superseded']);
const SEVERITIES = ['critical', 'major', 'minor'] as const;
type Severity = (typeof SEVERITIES)[number];

export interface OpenDefect {
  run: { id: string; code: string };
  key: string;
  title: string;
  severity: Severity | null;
  caseKey: string | null;
  storyId: string | null;
  featureId: string | null;
  ticket: { tool: ProjectTool; id: string; url: string; state: string | null } | null;
}

const rows = (v: unknown): Data[] => (Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : []);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const rank = (s: Severity | null) => (s ? SEVERITIES.indexOf(s) : SEVERITIES.length);

/** Every open defect of the project's live test runs, critical first. */
export async function openDefects(tx: Tx, items: LiveItem[]): Promise<OpenDefect[]> {
  const runs = items.filter((i) => i.stage === 'qa_validation' && !GONE.has(i.status));
  if (!runs.length) return [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const storyByCode = new Map(items.filter((i) => i.stage === 'user_story').map((i) => [i.code, i.id]));
  const bugs = await tx.toolDefect.findMany({
    where: { runId: { in: runs.map((r) => r.id) }, removedAt: null },
    // A defect sent to two tools counts by the later one (US-1802).
    orderBy: { sentAt: 'asc' },
    select: { system: true, runId: true, defectKey: true, ticketId: true, url: true, boardState: true, boardDone: true },
  });
  const bugOf = new Map(bugs.map((b) => [`${b.runId}/${b.defectKey}`, b]));
  const out: OpenDefect[] = [];
  for (const run of runs) {
    const strategy = byId.get(text(run.data.strategy) ?? '');
    const featureId = text(strategy?.data.feature);
    const caseStory = new Map(rows(strategy?.data.test_cases).flatMap((c) => (text(c.id) && text(c.story) ? [[c.id as string, c.story as string] as const] : [])));
    for (const d of rows(run.data.defects)) {
      const key = text(d.id);
      if (!key || d.status !== 'open') continue;
      const bug = bugOf.get(`${run.id}/${key}`);
      if (bug && closedOnBoard(bug)) continue;
      const caseKey = text(d.case);
      const storyCode = caseKey ? caseStory.get(caseKey) : undefined;
      out.push({
        run: { id: run.id, code: run.code },
        key,
        title: text(d.title) ?? key,
        severity: SEVERITIES.includes(d.severity as Severity) ? (d.severity as Severity) : null,
        caseKey,
        storyId: (storyCode && storyByCode.get(storyCode)) || null,
        featureId,
        ticket: bug ? { tool: bug.system as ProjectTool, id: bug.ticketId, url: bug.url, state: bug.boardState } : null,
      });
    }
  }
  return out.sort((a, b) => rank(a.severity) - rank(b.severity) || a.run.code.localeCompare(b.run.code) || a.key.localeCompare(b.key));
}

/** Counts by severity. */
export function bySeverity(list: OpenDefect[]) {
  return { total: list.length, critical: list.filter((d) => d.severity === 'critical').length, major: list.filter((d) => d.severity === 'major').length, minor: list.filter((d) => d.severity === 'minor').length };
}

/** Per Feature, the Features with the most critical defects first. */
export function defectsPerFeature(list: OpenDefect[]) {
  const groups = new Map<string, OpenDefect[]>();
  for (const d of list) if (d.featureId) groups.set(d.featureId, [...(groups.get(d.featureId) ?? []), d]);
  return [...groups.entries()]
    .map(([featureId, defects]) => ({ featureId, ...bySeverity(defects) }))
    .sort((a, b) => b.critical - a.critical || b.major - a.major || b.total - a.total);
}
