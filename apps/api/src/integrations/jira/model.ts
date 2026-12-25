import type { SyncedStage } from '../project-tools/mapping.js';

/** An issue type a Jira project offers. Level -1: sub-task, 0: story, task or bug, 1: Epic, above 1: a level the company added. */
export interface JiraIssueType {
  id: string;
  name: string;
  level: number;
}

/** A field on the create screen of one issue type. */
export interface JiraField {
  id: string;
  name: string;
  required: boolean;
  hasDefault: boolean;
  type: string;
  /** Which add-on or Jira part a custom field belongs to. */
  custom?: string | null;
  allowed: { id: string; name: string }[];
}

/** The sprint and estimate fields have another id on every site; Jira's own add-on tells which they are. */
export const isSprint = (f: JiraField) => f.custom === 'com.pyxis.greenhopper.jira:gh-sprint';
export const isEstimate = (f: JiraField) =>
  f.custom === 'com.pyxis.greenhopper.jira:jsw-story-points' || (f.type === 'number' && /^story points?( estimate)?$/i.test(f.name));

const STORY_NAMES = ['story', 'user story', 'récit', 'récit utilisateur'];

/**
 * Decision Q1: a Feature becomes the Jira Epic, a User Story a Story. The
 * platform's Epic uses the level just above Epic when the project has one;
 * null: it is shown as a label. A null for the others means that a project
 * admin has to choose.
 */
export function suggestedTypes(types: JiraIssueType[]): Record<SyncedStage, JiraIssueType | null> {
  const above = types.filter((t) => t.level > 1).sort((a, b) => a.level - b.level);
  return {
    epic: above[0] ?? null,
    feature: types.find((t) => t.level === 1) ?? null,
    user_story: types.find((t) => t.level === 0 && STORY_NAMES.includes(t.name.toLowerCase())) ?? null,
  };
}

/** What the platform fills in on every issue. */
const FILLED = ['project', 'issuetype', 'summary', 'description', 'labels', 'parent'];

/** US-1903: fields Jira insists on that nobody would fill in; Jira would refuse every send. */
export const unfilledRequired = (fields: JiraField[], alsoFilled: string[] = []) =>
  // The reporter is set by Jira to the account that approved the app.
  fields.filter((f) => f.required && !f.hasDefault && f.id !== 'reporter' && !FILLED.includes(f.id) && !alsoFilled.includes(f.id));
