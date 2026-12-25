import { identityTag } from './connector.js';

const SEVERITIES = ['critical', 'major', 'minor'];

/** Bug states, for a tool that does not say itself what is finished, that mean the defect is fixed (US-1506): the Agile, Scrum, Basic and CMMI processes of Azure DevOps. */
const CLOSED_STATES = new Set(['resolved', 'closed', 'done', 'completed']);
export const closedOnBoard = (bug: { boardState: string | null; boardDone: boolean | null }) => bug.boardDone ?? CLOSED_STATES.has((bug.boardState ?? '').trim().toLowerCase());

/** One defect of a test run, as the form stores it. */
export interface RunDefect {
  key: string;
  title: string;
  severity: string | null;
  caseKey: string | null;
}

export const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The defects of a run's data that have a number (given on save) and a title. */
export function runDefects(data: unknown): RunDefect[] {
  const rows = (data as Record<string, unknown> | null)?.defects;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const key = typeof row.id === 'string' && /^DEF-\d{2,4}$/.test(row.id) ? row.id : null;
    const title = str(row.title);
    if (!key || !title) return [];
    const severity = typeof row.severity === 'string' && SEVERITIES.includes(row.severity) ? row.severity : null;
    return [{ key, title, severity, caseKey: str(row.case) }];
  });
}

/** The label that finds a defect's ticket again after a stop mid-job. */
export const defectTag = (runId: string, key: string) => `${identityTag(runId)}-${key}`;
