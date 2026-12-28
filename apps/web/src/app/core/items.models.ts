import type { AppLanguage } from './languages';
/** Mirrors apps/api/src/forms/types.ts: the form definitions the API serves. */

/** options: the choices offered by a derived_choice field of the same form, limited to those chosen there. */
/** derived: choices from other items offered in a table column, found under "@<source>" in the options. */
export type ChoiceSource = { list: string } | { tenantList: string } | { options: string } | { derived: string };

interface Base {
  key: string;
  /** AI never drafts this field or column (US-506). */
  noAiDraft?: true;
  required?: boolean;
  minItems?: number;
  requiredWhen?: { field: string; in: string[] };
}

export type ColumnField =
  | (Base & { type: 'short_text'; maxLength?: number })
  | (Base & { type: 'long_text'; maxLength?: number })
  | (Base & { type: 'choice'; choices: ChoiceSource })
  | (Base & { type: 'multi_choice'; choices: ChoiceSource })
  | (Base & { type: 'number'; min?: number; max?: number; integer?: boolean })
  | (Base & { type: 'date' })
  | (Base & { type: 'person' })
  | (Base & { type: 'boolean' })
  /** A row number the platform gives, such as FR-03 (US-404). */
  | (Base & { type: 'auto_id'; prefix: string });

export type FieldDefinition =
  | ColumnField
  | (Base & { type: 'tags' })
  | (Base & { type: 'people' })
  | (Base & { type: 'link'; target: string; many: boolean })
  | (Base & { type: 'repeatable'; columns: ColumnField[]; maxRows?: number; total?: string })
  | (Base & { type: 'list'; maxLength?: number; maxItems?: number })
  | (Base & { type: 'attachments' })
  | (Base & { type: 'checklist'; items: { tenantList: string } })
  /** Choices from linked items (US-403 to US-405); allowOther also takes free text. */
  | (Base & { type: 'derived_choice'; source: string; many: boolean; allowOther: boolean })
  /** Shown, never typed: "As a …, I want … so that …" from three fields. */
  | (Base & { type: 'statement'; parts: [string, string, string] });

/** One choice offered by a linked item. */
export interface DerivedOption {
  value: string;
  label: string;
}

export interface CheckDefinition {
  id: string;
  severity: 'error' | 'warning';
  field: string;
}

export interface FormDefinition {
  key: string;
  version: number;
  codePrefix: string;
  fields: FieldDefinition[];
  /** Checks on Submit besides "required"; the conditions stay on the server. */
  checks?: CheckDefinition[];
}

/** One finding of the checks on Submit (US-209). */
export interface CheckFinding {
  /** 'required', or the id of a declared check. */
  check: string;
  field: string;
}

export interface CheckResult {
  revision: number;
  errors: CheckFinding[];
  warnings: CheckFinding[];
}

export interface ListEntry {
  key: string;
  /** Typed by the company; platform defaults have no label and are translated. */
  label?: string;
}

export type TenantLists = Record<string, ListEntry[]>;

export type ItemStatus = 'not_started' | 'draft' | 'in_review' | 'changes_requested' | 'approved' | 'rejected' | 'superseded';

export interface ItemSummary {
  id: string;
  projectId: string;
  stage: string;
  code: string;
  title: string;
  status: ItemStatus;
  /** Set while the item is flagged Blocked (US-212). */
  blockedReason: string | null;
  blockedAt: string | null;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface LinkableItem {
  id: string;
  code: string;
  title: string;
  status: ItemStatus;
}

export interface ItemDetail {
  item: ItemSummary;
  version: {
    id: string;
    number: number;
    status: ItemStatus;
    submittedAt: string | null;
    formKey: string;
    formVersion: number;
    contentLanguage: AppLanguage;
    contributorIds: string[];
    tags: string[];
    data: Record<string, unknown>;
    revision: number;
    updatedAt: string;
  };
  form: FormDefinition;
  lists: TenantLists;
  linkable: Record<string, LinkableItem[]>;
  /** Choices from linked items, per derived_choice field. */
  options: Record<string, DerivedOption[]>;
  files: ItemFileInfo[];
  canEdit: boolean;
  permissions: string[];
  /** Stages this person may start from this item (US-406). */
  startable: string[];
  /** US-1607: the approved releases this item went out in. */
  releasedIn?: ReleasedIn[];
  /** Moves this person may make now (US-211 to US-213). */
  moves: { submit: boolean; withdraw: boolean; reopen: boolean; block: boolean };
  versions: VersionSummary[];
  history: HistoryEntry[];
}

export interface VersionSummary {
  number: number;
  status: ItemStatus;
  submittedAt: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface HistoryEntry {
  versionNumber: number;
  /** submitted, withdrawn, approved, changes_requested, rejected, reopened, superseded, blocked, unblocked */
  action: string;
  fromStatus: ItemStatus | null;
  toStatus: ItemStatus | null;
  comment: string | null;
  actorName: string | null;
  at: string;
}

/** One version as it was saved, to compare with another (US-214). */
export interface VersionDetail {
  number: number;
  status: ItemStatus;
  formKey: string;
  formVersion: number;
  contentLanguage: AppLanguage;
  contributorIds: string[];
  tags: string[];
  data: Record<string, unknown>;
  submittedAt: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  form: FormDefinition;
  lists: TenantLists;
}

export interface DraftInput {
  revision: number;
  title: string;
  ownerId: string;
  contributorIds: string[];
  contentLanguage: AppLanguage;
  tags: string[];
  data: Record<string, unknown>;
}

export type ScanStatus = 'pending' | 'clean' | 'malicious' | 'failed';

export interface ItemFileInfo {
  id: string;
  name: string;
  contentType: string;
  size: number;
  scanStatus: ScanStatus;
  createdAt: string;
}

/** What a field needs besides its value: people, lists and items to pick from. */
export interface FieldContext {
  members: { id: string; displayName: string }[];
  lists: TenantLists;
  linkable: Record<string, LinkableItem[]>;
  choiceLists: Record<string, readonly string[]>;
  /** Choices from linked items, per derived_choice field. */
  options?: Record<string, DerivedOption[]>;
  /** The whole draft, for fields shown from other fields (the story statement). */
  data?: Record<string, unknown>;
  /** Files uploaded to this item (US-208). */
  files?: ItemFileInfo[];
  upload?: (file: File) => Promise<ItemFileInfo>;
  openFile?: (fileId: string) => Promise<void>;
  /** Last answer of each outside link, by address (US-903). */
  linkChecks?: Record<string, LinkCheck>;
  /** Ask once whether a saved link answers; absent when the person can't edit. */
  checkLink?: (url: string) => Promise<LinkCheck>;
}

/** Whether a design link answered when last checked (US-903). */
export interface LinkCheck {
  url: string;
  ok: boolean;
  reason: string | null;
  status: number | null;
  checkedAt: string;
}

/** An approved release an item went out in (US-1607). */
export interface ReleasedIn {
  id: string;
  code: string;
  name: string;
  version: number;
  releasedAt: string;
}
