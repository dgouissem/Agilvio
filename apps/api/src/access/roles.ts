/**
 * The 13 project roles of spec v0.8 section 3.1. Keys are language-neutral;
 * display names live in the web app's translation files.
 */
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

export function isProjectRole(value: string): value is ProjectRole {
  return (PROJECT_ROLES as readonly string[]).includes(value);
}
