/**
 * Azure DevOps mapping (F6.1): which work item type each synced stage
 * becomes, which Azure DevOps field holds each value, and which system is
 * in charge of each field (US-603, decision Q1).
 */

/** The stages that go to Azure DevOps (Epic 6 outcome). */
export const SYNCED_STAGES = ['epic', 'feature', 'user_story'] as const;
export type SyncedStage = (typeof SYNCED_STAGES)[number];

/**
 * US-603: the field-ownership table. The platform is in charge of approved
 * content; Azure DevOps of how the work runs. Each side's fields are
 * read-only in the other: the platform never writes an Azure DevOps field,
 * and an edit made in Azure DevOps to a platform field comes back as a
 * proposed new version (US-609), never straight into approved content.
 */
export const FIELD_OWNERSHIP = [
  { key: 'title', owner: 'platform', required: true },
  { key: 'description', owner: 'platform', required: false },
  { key: 'acceptance_criteria', owner: 'platform', required: false },
  { key: 'priority', owner: 'platform', required: false },
  { key: 'business_value', owner: 'platform', required: false },
  { key: 'state', owner: 'azure_devops', required: true },
  { key: 'sprint', owner: 'azure_devops', required: false },
  { key: 'assignee', owner: 'azure_devops', required: false },
  { key: 'effort', owner: 'azure_devops', required: false },
  { key: 'remaining_work', owner: 'azure_devops', required: false },
] as const;
export type MappedField = (typeof FIELD_OWNERSHIP)[number]['key'];
export const MAPPED_FIELDS = FIELD_OWNERSHIP.map((f) => f.key) as MappedField[];

/** One stage's work item type and the Azure DevOps field (reference name) of each value; null: not synced. */
export interface TypeMapping {
  type: string;
  fields: Record<MappedField, string | null>;
}
export type ProcessKind = 'agile' | 'scrum' | 'custom';
export type ProjectTypes = Record<SyncedStage, TypeMapping>;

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

/** What an Azure DevOps project offers, as read for the mapping screen. */
export interface AdoWorkItemType {
  name: string;
  referenceName: string;
  fields: { referenceName: string; name: string }[];
}

export interface MappingCheck {
  /** Problems that stop the mapping from being saved. */
  /** "task": the type development plan tasks become (US-1105). */
  errors: { stage: SyncedStage | 'task' | 'bug'; field: MappedField | null; code: 'TYPE_NOT_FOUND' | 'FIELD_NOT_FOUND' | 'FIELD_REQUIRED' | 'FIELD_TWICE' }[];
  /** Fields that will not be synced. */
  warnings: { stage: SyncedStage; field: MappedField; code: 'FIELD_NOT_FOUND' | 'NOT_MAPPED' }[];
}

/**
 * Checks a mapping against the project's work item types. A missing
 * required field (title, state) or type is an error; a missing optional
 * field is left out of the sync with a warning.
 */
export function checkMapping(types: ProjectTypes, available: AdoWorkItemType[], strict: boolean): MappingCheck {
  const check: MappingCheck = { errors: [], warnings: [] };
  for (const stage of SYNCED_STAGES) {
    const mapping = types[stage];
    const type = available.find((t) => t.name.toLowerCase() === mapping.type.toLowerCase());
    if (!type) {
      check.errors.push({ stage, field: null, code: 'TYPE_NOT_FOUND' });
      continue;
    }
    const fields = new Set(type.fields.map((f) => f.referenceName.toLowerCase()));
    const seen = new Set<string>();
    for (const f of FIELD_OWNERSHIP) {
      const ref = mapping.fields[f.key];
      if (!ref) {
        if (f.required) check.errors.push({ stage, field: f.key, code: 'FIELD_REQUIRED' });
        else check.warnings.push({ stage, field: f.key, code: 'NOT_MAPPED' });
        continue;
      }
      if (seen.has(ref.toLowerCase())) check.errors.push({ stage, field: f.key, code: 'FIELD_TWICE' });
      seen.add(ref.toLowerCase());
      if (!fields.has(ref.toLowerCase())) {
        if (f.required || strict) check.errors.push({ stage, field: f.key, code: 'FIELD_NOT_FOUND' });
        else check.warnings.push({ stage, field: f.key, code: 'FIELD_NOT_FOUND' });
      }
    }
  }
  return check;
}
