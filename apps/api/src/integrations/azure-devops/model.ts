import type { ProjectTypes } from '../project-tools/mapping.js';

/** Azure DevOps' own part of a mapping (F6.1): its processes and their ready-made mappings. */

export type ProcessKind = 'agile' | 'scrum' | 'custom';

/** Azure DevOps system processes, by their fixed type ids. */
export const SYSTEM_PROCESSES: Record<string, 'agile' | 'scrum' | 'cmmi' | 'basic'> = {
  'adcc42ab-9882-485e-a3ed-7678f01f66bc': 'agile',
  '6b724908-ef14-45cf-84f8-768b5384da45': 'scrum',
  '27450541-8e31-4150-9947-dc59f998fc01': 'cmmi',
  'b8a3a935-7e91-48b8-a94c-606d37c3e9f2': 'basic',
};

const COMMON = {
  title: 'System.Title',
  description: 'System.Description',
  acceptance_criteria: 'Microsoft.VSTS.Common.AcceptanceCriteria',
  priority: 'Microsoft.VSTS.Common.Priority',
  business_value: 'Microsoft.VSTS.Common.BusinessValue',
  state: 'System.State',
  sprint: 'System.IterationPath',
  assignee: 'System.AssignedTo',
} as const;

/** Ready-made mappings for the two processes the pilot may use (decision Q2). */
export function defaultTypes(process: 'agile' | 'scrum'): ProjectTypes {
  if (process === 'agile') {
    return {
      epic: { type: 'Epic', fields: { ...COMMON, effort: 'Microsoft.VSTS.Scheduling.Effort', remaining_work: null } },
      feature: { type: 'Feature', fields: { ...COMMON, effort: 'Microsoft.VSTS.Scheduling.Effort', remaining_work: null } },
      user_story: { type: 'User Story', fields: { ...COMMON, effort: 'Microsoft.VSTS.Scheduling.StoryPoints', remaining_work: 'Microsoft.VSTS.Scheduling.RemainingWork' } },
    };
  }
  // Scrum: stories are Product Backlog Items; remaining work lives on their tasks.
  return {
    epic: { type: 'Epic', fields: { ...COMMON, effort: 'Microsoft.VSTS.Scheduling.Effort', remaining_work: null } },
    feature: { type: 'Feature', fields: { ...COMMON, effort: 'Microsoft.VSTS.Scheduling.Effort', remaining_work: null } },
    user_story: { type: 'Product Backlog Item', fields: { ...COMMON, effort: 'Microsoft.VSTS.Scheduling.Effort', remaining_work: null } },
  };
}

export function processKind(typeId: string, parentTypeId: string | null): ProcessKind {
  const base = SYSTEM_PROCESSES[(parentTypeId ?? typeId).toLowerCase()];
  return base === 'agile' || base === 'scrum' ? base : 'custom';
}
