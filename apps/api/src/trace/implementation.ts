/**
 * F14.2: implementation on the trace (US-1407). An implementation record
 * (stage 10) follows one development plan, which follows one story. On the
 * story, these helpers list its records, whether each is approved, and the
 * pull requests each names, with their state and CI result as the code
 * search last saw them (US-1405).
 */
import type { Tx } from '../db/tenant-db.service.js';

type Data = Record<string, unknown>;

export interface TraceItem {
  id: string;
  code: string;
  title: string;
  stage: string;
  status: string;
  data: Data;
}

/** A rejected or replaced record or plan shows nothing. */
const GONE = new Set(['rejected', 'superseded']);

export async function implementationsOfStory(tx: Tx, projectId: string, storyId: string, items: TraceItem[]) {
  const live = items.filter((i) => !GONE.has(i.status));
  const plans = new Map(live.filter((i) => i.stage === 'development_preparation' && i.data.story === storyId).map((p) => [p.id, p]));
  const records = live.filter((i) => i.stage === 'implementation' && typeof i.data.plan === 'string' && plans.has(i.data.plan)).sort((a, b) => a.code.localeCompare(b.code));
  const urlsOf = (r: TraceItem) =>
    [...new Set(rows(r.data.pull_requests).map((row) => row.pull_request).filter((u): u is string => typeof u === 'string' && u !== ''))];
  const urls = [...new Set(records.flatMap(urlsOf))];
  const links = urls.length
    ? await tx.codeLink.findMany({
        where: { projectId, kind: 'pull', url: { in: urls } },
        select: { url: true, repositoryFullName: true, number: true, title: true, state: true, ciState: true },
      })
    : [];
  const byUrl = new Map(links.map((l) => [l.url, l]));
  return records.map((r) => {
    const plan = plans.get(r.data.plan as string)!;
    return {
      id: r.id,
      code: r.code,
      title: r.title,
      status: r.status,
      plan: { id: plan.id, code: plan.code },
      pullRequests: urlsOf(r).map((url) => {
        const l = byUrl.get(url);
        return { url, repository: l?.repositoryFullName ?? null, number: l?.number ?? null, title: l?.title ?? null, state: l?.state ?? null, ci: l?.ciState ?? null };
      }),
    };
  });
}

function rows(v: unknown): Data[] {
  return Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : [];
}
