import type { Stage } from '../access/permissions.js';
import type { FormDefinition } from '../forms/types.js';
import type { ByLanguage, Language } from '../i18n/languages.js';
import type { LabelSet } from './labels.js';

export type { Language };

/** Everything one item contributes to an export, already looked up. */
export interface ExportItem {
  code: string;
  title: string;
  stage: Stage;
  form: FormDefinition;
  version: {
    number: number;
    status: string;
    contentLanguage: Language;
    data: Record<string, unknown>;
    tags: string[];
    /** The company lists the version was written with. */
    lists: Record<string, { key: string; label?: string }[]>;
    submittedAt: Date | null;
    decidedAt: Date | null;
  };
  ownerName: string;
  contributorNames: string[];
  /** Approvals of the version's last review round, in decision order. */
  approvals: { name: string; decidedAt: Date }[];
  /** Names for the ids the form data holds. */
  people: Record<string, string>;
  linked: Record<string, { code: string; title: string }>;
  files: Record<string, string>;
}

/** What the template is asked to write. The same input gives the same file. */
export interface ExportInput {
  scope: 'item' | 'stage';
  stage: Stage;
  language: Language;
  approvedOnly: boolean;
  project: { key: string; name: string };
  exportedAt: Date;
  exportedBy: string;
  items: ExportItem[];
}

/** The fixed words of a template's layout, per language. */
export interface Words {
  project: string;
  item: string;
  stage: string;
  version: string;
  status: string;
  approvedBy: string;
  submitted: string;
  decided: string;
  contentLanguage: string;
  documentLanguage: string;
  exported: string;
  template: string;
  owner: string;
  contributors: string;
  tags: string;
  notFilled: string;
  yes: string;
  no: string;
  none: string;
  onlyApproved: string;
  allVersions: string;
  versions: string;
  items: string;
  noItems: string;
}

export interface ExportTemplate {
  version: number;
  labels: LabelSet;
  words: ByLanguage<Words>;
  render(input: ExportInput, template: ExportTemplate): string;
}
