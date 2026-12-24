/** US-1801: the project tools the platform knows. GitHub Issues is apart from the GitHub publishing of documents (Epic 7). */
export const PROJECT_TOOLS = ['azure_devops', 'jira', 'github_issues'] as const;
export type ProjectTool = (typeof PROJECT_TOOLS)[number];

/** The tools that can be connected today; the others come with Epics 19 and 20. */
export const AVAILABLE_TOOLS: readonly ProjectTool[] = ['azure_devops'];

/** The project's mapping to this tool, only while the project uses the tool (US-1802). */
export const mappingInUse = (projectId: string, tool: ProjectTool) => ({ projectId, system: tool, project: { projectTool: tool } });
