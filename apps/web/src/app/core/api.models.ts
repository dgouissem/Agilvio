import type { AppLanguage } from './languages';
export interface CompanySummary {
  id: string;
  name: string;
  slug: string;
  tenantAdmin: boolean;
}

export interface Me {
  user: { id: string; email: string; displayName: string; preferredLanguage: AppLanguage | null };
  tenants: CompanySummary[];
}

export interface ActiveCompany {
  id: string;
  name: string;
  slug: string;
  tenantAdmin: boolean;
  supportAccess?: boolean;
  settings: { productName: string; logoUrl: string | null; defaultLanguage: AppLanguage; aiEnabled?: boolean } | null;
}

export interface ProjectSummary {
  id: string;
  key: string;
  name: string;
  /** Language this project's documents are exported in; null follows each person (US-416). */
  language?: AppLanguage | null;
  /** AI may be used here when the company has it on (US-503). */
  aiEnabled?: boolean;
  createdAt: string;
  myRoles?: ProjectRole[];
  iAmProjectAdmin?: boolean;
}

/** The 13 project roles; keys match the API, names live in i18n under roles.* */
export const PROJECT_ROLES = [
  'requester',
  'product_owner',
  'sponsor',
  'business_analyst',
  'solution_architect',
  'scrum_master',
  'ux_designer',
  'tech_lead',
  'developer',
  'qa_engineer',
  'devops_engineer',
  'stakeholder',
  'release_owner',
] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export type Action =
  | 'view' | 'create' | 'edit' | 'submit' | 'comment' | 'request_changes'
  | 'approve' | 'reject' | 'reopen' | 'export' | 'administer';

export interface ProjectDetail extends ProjectSummary {
  /** What the signed-in person may do; the server checks again on every call. */
  permissions: { project: Action[]; stages: Record<string, Action[]> };
}

export interface Person {
  id: string;
  email: string;
  displayName: string;
}

export interface ProjectMember extends Person {
  roles: ProjectRole[];
  projectAdmin: boolean;
}

export interface CompanyPerson extends Person {
  tenantAdmin: boolean;
}

/** Error body of the API: a code the screen translates under errors.* */
export interface ApiError {
  code: string;
  reason?: string;
}
