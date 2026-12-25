/**
 * US-1805: a failed sync is explained the same way for every tool. The same
 * six things go wrong with each of them, so ADO_NO_ACCESS and JIRA_NO_ACCESS
 * are both sync.code.TOOL_NO_ACCESS, said with the tool's name.
 */
const GENERAL = ['TOOL_SIGN_IN_FAILED', 'TOOL_NO_ACCESS', 'TOOL_NOT_FOUND', 'TOOL_UNREACHABLE', 'TOOL_ERROR', 'TOOL_REJECTED'] as const;
const OTHERS = [
  'NOT_CONNECTED',
  'SECRET_MISSING',
  'SECRET_STORE_NOT_CONFIGURED',
  'NOT_MAPPED',
  'TASKS_NOT_MAPPED',
  'BUGS_NOT_MAPPED',
  'MAPPING_INVALID',
  'NO_HANDLER',
  'INTERNAL',
  'PARENT_NOT_SENT',
  'NO_ITEM',
  'JIRA_APPROVAL_NEEDED',
  'JIRA_CHOOSE_SITE',
] as const;
/** GitHub is also where documents are published: these differ from the general texts. */
const OWN_CODES = new Set(['GITHUB_NOT_FOUND', 'GITHUB_NOT_MAPPED']);
const OWN_STEPS = new Set(['ADO_NO_ACCESS', 'GITHUB_NO_ACCESS', 'GITHUB_NOT_FOUND', 'GITHUB_NOT_MAPPED', 'GITHUB_REJECTED']);
const KNOWN = new Set<string>([...GENERAL, ...OTHERS]);

/** The sync.code.* text of a failure. */
export function syncCodeKey(code: string | null): string {
  if (!code) return 'other';
  if (KNOWN.has(code) || OWN_CODES.has(code)) return code;
  if (code === 'GITHUB_NOT_CONNECTED') return 'NOT_CONNECTED';
  // Busy is the general "was busy or had a problem".
  if (code === 'JIRA_BUSY' || code === 'GITHUB_BUSY') return 'TOOL_ERROR';
  // No clear answer: the send looks for the ticket before it makes one.
  if (code === 'JIRA_ANSWER_LOST' || code === 'GITHUB_ANSWER_LOST') return 'TOOL_UNREACHABLE';
  const general = code.replace(/^(ADO|JIRA|GITHUB_ISSUES|GITHUB)_/, 'TOOL_');
  return KNOWN.has(general) ? general : 'other';
}

/** The sync.steps.* text that says how to fix it: a tool's own steps when it has some. */
export function syncStepsKey(code: string | null): string {
  return code && OWN_STEPS.has(code) ? code : syncCodeKey(code);
}
