/** Mirrors apps/api/src/forms/types.ts: the form definitions the API serves. */

export type ChoiceSource = { list: string } | { tenantList: string };

interface Base {
  key: string;
  required?: boolean;
  minItems?: number;
  requiredWhen?: { field: string; in: string[] };
}

export type ColumnField =
  | (Base & { type: 'short_text'; maxLength?: number })
  | (Base & { type: 'long_text'; maxLength?: number })
  | (Base & { type: 'choice'; choices: ChoiceSource })
  | (Base & { type: 'number'; min?: number; max?: number; integer?: boolean })
  | (Base & { type: 'date' })
  | (Base & { type: 'person' })
  | (Base & { type: 'boolean' });

export type FieldDefinition =
  | ColumnField
  | (Base & { type: 'multi_choice'; choices: ChoiceSource })
  | (Base & { type: 'tags' })
  | (Base & { type: 'people' })
  | (Base & { type: 'link'; target: string; many: boolean })
  | (Base & { type: 'repeatable'; columns: ColumnField[]; maxRows?: number })
  | (Base & { type: 'list'; maxLength?: number; maxItems?: number })
  | (Base & { type: 'attachments' })
  | (Base & { type: 'checklist'; items: { tenantList: string } });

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
    formKey: string;
    formVersion: number;
    contentLanguage: 'en' | 'fr';
    contributorIds: string[];
    tags: string[];
    data: Record<string, unknown>;
    revision: number;
    updatedAt: string;
  };
  form: FormDefinition;
  lists: TenantLists;
  linkable: Record<string, LinkableItem[]>;
  files: ItemFileInfo[];
  canEdit: boolean;
  permissions: string[];
}

export interface DraftInput {
  revision: number;
  title: string;
  ownerId: string;
  contributorIds: string[];
  contentLanguage: 'en' | 'fr';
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
  /** Files uploaded to this item (US-208). */
  files?: ItemFileInfo[];
  upload?: (file: File) => Promise<ItemFileInfo>;
  openFile?: (fileId: string) => Promise<void>;
}
