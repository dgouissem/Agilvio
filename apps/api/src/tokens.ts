export const APP_CONFIG = Symbol('APP_CONFIG');
export const OIDC_OPTIONS = Symbol('OIDC_OPTIONS');
export const IDENTITY_PROVISIONER = Symbol('IDENTITY_PROVISIONER');
export const FILE_STORE = Symbol('FILE_STORE');
export const MAILER = Symbol('MAILER');
/** The configured AiProvider, or null when AI_PROVIDER=off (US-502). */
export const AI_PROVIDER = Symbol('AI_PROVIDER');
export const PROMPT_LIBRARY = Symbol('PROMPT_LIBRARY');
/** Where integration secrets are kept (US-601). */
export const SECRET_STORE = Symbol('SECRET_STORE');
/** What each project tool adds: a ToolConnector per tool that can be connected (F18.2). */
export const TOOL_CONNECTORS = Symbol('TOOL_CONNECTORS');
/** Calls to Azure DevOps (Epic 6). */
export const ADO_CLIENT = Symbol('ADO_CLIENT');
/** Calls to Jira Cloud (Epic 19). */
export const JIRA_CLIENT = Symbol('JIRA_CLIENT');
/** The sync job handlers, by kind (F6.4); sending and reading back add theirs. */
export const SYNC_HANDLERS = Symbol('SYNC_HANDLERS');
/** Calls to GitHub (Epic 7). */
export const GITHUB_CLIENT = Symbol('GITHUB_CLIENT');
/** Checks that an outside link answers (US-903). */
export const LINK_CHECKER = Symbol('LINK_CHECKER');
