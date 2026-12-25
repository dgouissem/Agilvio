/**
 * How a project's items become tickets, whatever the tool (US-1804): the
 * ticket type of each synced stage, the tool's field for each value, its
 * priorities, and which side is in charge of each field (US-603, decision Q1).
 */

/** The stages that become tickets. */
export const SYNCED_STAGES = ['epic', 'feature', 'user_story'] as const;
export type SyncedStage = (typeof SYNCED_STAGES)[number];
export const isSynced = (stage: string): stage is SyncedStage => (SYNCED_STAGES as readonly string[]).includes(stage);

/**
 * US-603: the field-ownership table. The platform is in charge of approved
 * content; the tool of how the work runs. Each side's fields are read-only
 * in the other: the platform never writes a tool field, and an edit made in
 * the tool to a platform field comes back as a proposed new version
 * (US-609), never straight into approved content.
 */
export const FIELD_OWNERSHIP = [
  { key: 'title', owner: 'platform', required: true },
  { key: 'description', owner: 'platform', required: false },
  { key: 'acceptance_criteria', owner: 'platform', required: false },
  { key: 'priority', owner: 'platform', required: false },
  { key: 'business_value', owner: 'platform', required: false },
  { key: 'state', owner: 'tool', required: true },
  { key: 'sprint', owner: 'tool', required: false },
  { key: 'assignee', owner: 'tool', required: false },
  { key: 'effort', owner: 'tool', required: false },
  { key: 'remaining_work', owner: 'tool', required: false },
] as const;
export type MappedField = (typeof FIELD_OWNERSHIP)[number]['key'];
export const MAPPED_FIELDS = FIELD_OWNERSHIP.map((f) => f.key) as MappedField[];
export const PLATFORM_FIELDS = FIELD_OWNERSHIP.filter((f) => f.owner === 'platform').map((f) => f.key) as MappedField[];
/** Compared and shown as plain text: tools change the markup of long text. */
export const LONG_TEXT: readonly MappedField[] = ['description', 'acceptance_criteria'];

/** One stage's ticket type and the tool's field (its own reference) for each value; null: not synced. */
export interface TypeMapping {
  /** null: the stage has no ticket of its own there; its code is a label on the tickets below it. */
  type: string | null;
  fields: Record<MappedField, string | null>;
}
export type ProjectTypes = Record<SyncedStage, TypeMapping>;

export const PRIORITIES = ['1', '2', '3', '4'] as const;
export type Priority = (typeof PRIORITIES)[number];
/** The tool's priority for each of the platform's; null: the tool counts from 1 to 4 too. */
export type PriorityMapping = Record<Priority, string>;

export const toolPriority = (priorities: PriorityMapping | null, value: number): string => priorities?.[String(value) as Priority] ?? String(value);

/** The platform's priority for one of the tool's; undefined when none is mapped to it. */
export function platformPriority(priorities: PriorityMapping | null, value: unknown): number | undefined {
  const found = PRIORITIES.find((p) => (priorities?.[p] ?? p) === String(value));
  return found && Number(found);
}

/** A ticket type a tool project offers, with the fields it has. */
export interface TicketType {
  name: string;
  referenceName: string;
  fields: { referenceName: string; name: string }[];
  /** Where the tool has fixed levels: a parent is always exactly one level up. */
  level?: number;
  /** Fields the tool insists on that nobody would fill in: every send would be refused. */
  unfilled?: { referenceName: string; name: string }[];
}

/** What one of the tool's projects offers, for the mapping page. */
export interface ToolProjectDetails {
  project: { id: string; name: string };
  /** Azure DevOps only: the process, and the areas that work items can go to. */
  process: string | null;
  processName: string | null;
  areas: string[];
  /** US-2002: boards the tickets can also be placed on. Left out: the tool has none apart from its projects; null: they cannot be read. */
  boards?: { id: string; name: string }[] | null;
  ticketTypes: TicketType[];
  /** The tool's own priorities, highest first. */
  priorities: { id: string; name: string }[];
  suggested: ProjectTypes;
  suggestedPriorities: PriorityMapping;
  suggestedTaskType: string | null;
  suggestedBugType: string | null;
  /** Values that always go to the suggested field: not a choice. */
  fixedFields?: MappedField[];
  /** Values the connector writes in the description. */
  inDescription?: MappedField[];
  /** Stages that may have no ticket of their own in this project. */
  labelStages?: SyncedStage[];
  /** False: the suggestion is only a start, and a person has to confirm the mapping. */
  readyMade: boolean;
  /** Anyone on the internet can read the tickets there. */
  public?: boolean;
}

export type ProblemCode = 'TYPE_NOT_FOUND' | 'FIELD_NOT_FOUND' | 'FIELD_REQUIRED' | 'FIELD_TWICE' | 'NOT_MAPPED' | 'PRIORITY_NOT_FOUND' | 'AREA_NOT_FOUND' | 'BOARD_NOT_FOUND' | 'WRONG_LEVEL' | 'FIELDS_UNFILLED';

export interface MappingCheck {
  /** Problems that stop the mapping from being saved. "task" and "bug": the types tasks (US-1105) and QA defects (US-1505) become. */
  errors: { stage: SyncedStage | 'task' | 'bug' | 'priority' | 'area' | 'board'; field: MappedField | Priority | null; code: ProblemCode; /** FIELDS_UNFILLED: which. */ names?: string }[];
  /** Fields that will not be synced. */
  warnings: { stage: SyncedStage; field: MappedField; code: ProblemCode }[];
}

export interface MappingDraft {
  area: string | null;
  /** Null: none is used. */
  board?: string | null;
  types: ProjectTypes;
  priorities: PriorityMapping;
  taskType: string | null;
  bugType: string | null;
}

export const typeNamed = (types: TicketType[], name: string | null) => (name ? types.find((t) => t.name.toLowerCase() === name.toLowerCase()) : undefined);

/**
 * Checks a mapping against what the tool's project has. A missing type or
 * required field (title, state) is an error; a missing optional field is
 * left out of the sync with a warning.
 */
export function checkMapping(draft: MappingDraft, details: Pick<ToolProjectDetails, 'ticketTypes' | 'areas' | 'boards' | 'priorities' | 'inDescription' | 'labelStages'>): MappingCheck {
  const check: MappingCheck = { errors: [], warnings: [] };
  let sendsPriority = false;
  for (const stage of SYNCED_STAGES) {
    const mapping = draft.types[stage];
    if (!mapping.type && details.labelStages?.includes(stage)) continue;
    const type = typeNamed(details.ticketTypes, mapping.type);
    if (!type) {
      check.errors.push({ stage, field: null, code: 'TYPE_NOT_FOUND' });
      continue;
    }
    if (type.unfilled?.length) check.errors.push({ stage, field: null, code: 'FIELDS_UNFILLED', names: type.unfilled.map((f) => f.name).join(', ') });
    const fields = new Set(type.fields.map((f) => f.referenceName.toLowerCase()));
    const seen = new Set<string>();
    for (const f of FIELD_OWNERSHIP) {
      const ref = mapping.fields[f.key]?.toLowerCase();
      if (!ref) {
        if (f.required) check.errors.push({ stage, field: f.key, code: 'FIELD_REQUIRED' });
        else if (!details.inDescription?.includes(f.key)) check.warnings.push({ stage, field: f.key, code: 'NOT_MAPPED' });
        continue;
      }
      if (seen.has(ref)) check.errors.push({ stage, field: f.key, code: 'FIELD_TWICE' });
      seen.add(ref);
      if (!fields.has(ref)) {
        if (f.required) check.errors.push({ stage, field: f.key, code: 'FIELD_NOT_FOUND' });
        else check.warnings.push({ stage, field: f.key, code: 'FIELD_NOT_FOUND' });
      } else if (f.key === 'priority') sendsPriority = true;
    }
  }
  if (sendsPriority) {
    for (const p of PRIORITIES) {
      if (!details.priorities.some((x) => x.id === draft.priorities[p])) check.errors.push({ stage: 'priority', field: p, code: 'PRIORITY_NOT_FOUND' });
    }
  }
  for (const [stage, name] of [
    ['task', draft.taskType],
    ['bug', draft.bugType],
  ] as const) {
    if (!name) continue;
    const type = typeNamed(details.ticketTypes, name);
    if (!type) check.errors.push({ stage, field: null, code: 'TYPE_NOT_FOUND' });
    else if (type.unfilled?.length) check.errors.push({ stage, field: null, code: 'FIELDS_UNFILLED', names: type.unfilled.map((f) => f.name).join(', ') });
  }
  // A task goes under its story; a defect stands beside it.
  const level = (name: string | null) => typeNamed(details.ticketTypes, name)?.level;
  const { epic, feature, user_story: story } = draft.types;
  for (const [stage, child, above, steps] of [
    ['feature', feature.type, epic.type, 1],
    ['user_story', story.type, feature.type, 1],
    ['task', draft.taskType, story.type, 1],
    ['bug', draft.bugType, story.type, 0],
  ] as const) {
    const [mine, theirs] = [level(child), level(above)];
    if (mine !== undefined && theirs !== undefined && mine !== theirs - steps) check.errors.push({ stage, field: null, code: 'WRONG_LEVEL' });
  }
  if (details.areas.length && !details.areas.some((a) => a.toLowerCase() === (draft.area ?? '').toLowerCase())) check.errors.push({ stage: 'area', field: null, code: 'AREA_NOT_FOUND' });
  if (draft.board && !details.boards?.some((b) => b.id === draft.board)) check.errors.push({ stage: 'board', field: null, code: 'BOARD_NOT_FOUND' });
  return check;
}
