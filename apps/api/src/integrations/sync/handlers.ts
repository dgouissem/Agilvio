import type { TenantContext } from '../../common/request-context.js';

export const SYNC_KINDS = ['push_item', 'pull_changes', 'link_item', 'publish_github', 'publish_prompts', 'scan_code', 'push_tasks', 'push_defects', 'tag_release'] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];
/** The ones that go to the project's tool; the GitHub ones publish documents and find code links. */
export const TOOL_JOBS: readonly SyncKind[] = ['push_item', 'push_tasks', 'push_defects', 'tag_release', 'pull_changes', 'link_item'];

/** What a handler is given: the job, and a context in the job's own company. */
export interface SyncJobRun {
  id: string;
  tenantId: string;
  projectId: string;
  itemId: string | null;
  kind: SyncKind;
  payload: Record<string, unknown>;
  /** 1 on the first run. */
  attempt: number;
  /** The company of the job only: every read and write goes through row-level security. */
  ctx: TenantContext;
}

/**
 * One kind of sync (sending an item, reading back changes, linking). A
 * handler must give the same result when run twice for the same job, for
 * example by looking up the external reference it created before.
 */
export type SyncHandler = (job: SyncJobRun) => Promise<Record<string, unknown> | void>;
export type SyncHandlers = Partial<Record<SyncKind, SyncHandler>>;

/**
 * A failure a handler reports. Retryable ones (the tool busy or not
 * reachable) are tried again with back-off; the others need a person, and
 * the status page shows the fix steps for the code.
 */
export class SyncError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

/** Codes that a person has to fix; anything else is tried again. A project tool's own failures say it themselves (ToolConnector.failure). */
export const NEEDS_A_PERSON = new Set([
  'NOT_CONNECTED',
  'SECRET_MISSING',
  'JIRA_CHOOSE_SITE',
  'SECRET_STORE_NOT_CONFIGURED',
  'NOT_MAPPED',
  'MAPPING_INVALID',
  'TASKS_NOT_MAPPED',
  'BUGS_NOT_MAPPED',
  'NO_HANDLER',
  'NO_ITEM',
  'GITHUB_NOT_CONNECTED',
  'GITHUB_NOT_CONFIGURED',
  'GITHUB_SIGN_IN_FAILED',
  'GITHUB_NO_ACCESS',
  'GITHUB_NOT_FOUND',
  'GITHUB_REJECTED',
  'GITHUB_NOT_MAPPED',
  'GITHUB_REPOSITORY_NOT_ALLOWED',
]);

/** Wait before try n+1: 1, 2, 4, 8, 16 minutes, then at most an hour. */
export function backoffSeconds(attempt: number) {
  return Math.min(60 * 2 ** Math.max(0, attempt - 1), 3600);
}
