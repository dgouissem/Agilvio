import { identityTag } from './connector.js';

/** One task of an approved plan, as the form stores it. */
export interface PlanTask {
  key: string;
  task: string;
  kind: string | null;
  component: string | null;
  estimate: number | null;
}

/** The tasks of a plan's data that have a number (given on save). */
export function planTasks(data: unknown): PlanTask[] {
  const rows = (data as Record<string, unknown> | null)?.tasks;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const key = typeof row.id === 'string' && /^TSK-\d{2,4}$/.test(row.id) ? row.id : null;
    if (!key) return [];
    return [
      {
        key,
        task: typeof row.task === 'string' && row.task.trim() ? row.task.trim() : key,
        kind: typeof row.kind === 'string' ? row.kind : null,
        component: typeof row.component === 'string' ? row.component : null,
        estimate: typeof row.estimate === 'number' ? row.estimate : null,
      },
    ];
  });
}

/** The label that finds a task's ticket again after a stop mid-job (US-1105). */
export const taskTag = (planId: string, key: string) => `${identityTag(planId)}-${key}`;
