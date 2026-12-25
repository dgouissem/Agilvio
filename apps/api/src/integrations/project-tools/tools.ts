import type { Tx } from '../../db/tenant-db.service.js';

/** US-1801: the project tools the platform knows. GitHub Issues is apart from the GitHub publishing of documents (Epic 7). */
export const PROJECT_TOOLS = ['azure_devops', 'jira', 'github_issues'] as const;
export type ProjectTool = (typeof PROJECT_TOOLS)[number];

/** Product names, the same in every language. */
export const TOOL_NAMES: Record<ProjectTool, string> = { azure_devops: 'Azure DevOps', jira: 'Jira', github_issues: 'GitHub Issues' };

/** US-1902: the notification to company admins; only Jira's approval can run out. */
export const APPROVAL_NEEDED = 'tool_approval_needed';

/** The tool the project sends to; null: none. */
export async function projectTool(tx: Tx, projectId: string) {
  const project = await tx.project.findFirst({ where: { id: projectId }, select: { projectTool: true } });
  return (project?.projectTool ?? null) as ProjectTool | null;
}

/** The mapping the project sends with, if its tool is mapped. */
export async function currentMapping(tx: Tx, projectId: string) {
  const tool = await projectTool(tx, projectId);
  if (!tool) return null;
  const mapping = await tx.toolMapping.findFirst({ where: { projectId, system: tool }, include: { connection: { select: { status: true, settings: true } } } });
  return mapping && { ...mapping, tool };
}

/** The current tool's rows; the last tool's while the current one has none (US-1802: old links stay). Rows go oldest first. */
export function ofTool<T extends { system: string }>(rows: T[], tool: ProjectTool | null): T[] {
  const mine = rows.filter((r) => r.system === tool);
  if (mine.length || !rows.length) return mine;
  const last = rows[rows.length - 1]!.system;
  return rows.filter((r) => r.system === last);
}

/**
 * Per item, the tool its latest edit was made in, for the notifications of
 * kind ado_edit (named when Azure DevOps was the only tool; every tool uses it).
 */
export async function toolsOfEdits(tx: Tx, notifications: { kind: string; itemId: string | null }[]) {
  const itemIds = notifications.flatMap((n) => (n.kind === 'ado_edit' && n.itemId ? [n.itemId] : []));
  if (!itemIds.length) return new Map<string, ProjectTool>();
  const edits = await tx.toolProposal.findMany({ where: { itemId: { in: itemIds } }, orderBy: { createdAt: 'asc' }, select: { itemId: true, system: true } });
  return new Map(edits.map((e) => [e.itemId, e.system as ProjectTool]));
}
