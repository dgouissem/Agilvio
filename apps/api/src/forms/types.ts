/**
 * Stage forms are data, not screen code (US-201). A form definition lists the
 * fields of one stage in order; the API checks saved data against it and the
 * web app draws the form from it. Labels are not here: each field key has a
 * label and help text in the translation files (US-203), so the definition
 * stays the same in every language.
 */
import type { Stage } from '../access/permissions.js';
import type { CheckDefinition } from './checks.js';

/** Lists the platform defines; their entries are translated keys. */
export type ChoiceListKey =
  | 'urgency'
  | 'benefit_type'
  | 'priority'
  | 'size'
  | 'story_points'
  | 'requirement_priority'
  | 'actor_kind'
  | 'nfr_category'
  | 'question_state'
  | 'currency'
  | 'design_link_kind'
  | 'screen_size'
  | 'accessibility_target'
  | 'interface_direction'
  | 'risk_impact'
  | 'task_kind'
  | 'test_level'
  | 'test_case_kind'
  | 'test_result'
  | 'defect_severity'
  | 'defect_status'
  | 'qa_recommendation';

/** Lists each company edits itself (US-204). */
export type TenantListKey = 'strategic_goals' | 'definition_of_ready' | 'definition_of_done' | 'environments' | 'go_live_checklist';

/**
 * Where a choice's entries come from: a platform list, a company list, or
 * the choices a derived_choice field of the same form offers (a screen picks
 * among the Feature's stories, US-902).
 */
/**
 * options: the choices made in a derived field of the same form (a screen's stories).
 * derived: choices from other items, like a derived_choice field, offered in a
 * table column (a component's requirements); the screen finds them under "@<source>".
 */
export type ChoiceSource = { list: ChoiceListKey } | { tenantList: TenantListKey } | { options: string } | { derived: DerivedSource };

/** What "Required" means for Submit (enforced by the checks of F2.3). */
export interface Requirement {
  required?: boolean;
  /** For lists and tables: at least this many entries. */
  minItems?: number;
  /** Required only when another field has one of these values. */
  requiredWhen?: { field: string; in: string[] };
}

interface Base extends Requirement {
  key: string;
  /**
   * AI never drafts this field or column (US-506): planning and execution
   * values (release, iteration), links people must supply, and answers to
   * questions only people can give.
   */
  noAiDraft?: true;
}

/** Simple types that may also be a column of a repeatable table. */
export type ColumnField =
  | (Base & { type: 'short_text'; maxLength?: number })
  | (Base & { type: 'long_text'; maxLength?: number })
  | (Base & { type: 'choice'; choices: ChoiceSource })
  /** Several choices; in a table cell too, such as the stories a screen serves. */
  | (Base & { type: 'multi_choice'; choices: ChoiceSource })
  | (Base & { type: 'number'; min?: number; max?: number; integer?: boolean })
  | (Base & { type: 'date' })
  | (Base & { type: 'person' })
  | (Base & { type: 'boolean' })
  /** A row number the platform gives, such as FR-03; stable once given (US-404). */
  | (Base & { type: 'auto_id'; prefix: string });

/**
 * Choices that come from other items (US-403 to US-405): the parent Epic's
 * capabilities, or the requirements, actors and rules of the approved
 * functional specifications covering the parent Feature.
 */
export type DerivedSource =
  | 'epic_capabilities'
  | 'spec_requirements'
  | 'spec_actors'
  | 'spec_rules'
  /** Use cases of the approved specifications covering the parent Feature (US-2102). */
  | 'spec_use_cases'
  | 'feature_stories'
  /** Requirements of the approved specifications of the item's Feature (field "feature"), for stage 7. */
  | 'feature_spec_requirements'
  /** Components of the approved technical specifications of the story's Feature (field "story"), for stage 8. */
  | 'story_tech_components'
  /** Acceptance criteria of the Feature's approved stories ("US-0001/AC-2", by position), for stage 9. */
  | 'feature_story_criteria'
  /** Performance targets of the Feature's approved technical specifications, for stage 9. */
  | 'feature_performance_targets'
  /**
   * Stage 10 (US-1402, US-1403), all from the approved development plan in
   * field "plan": the pull requests linked to its story, the plan or the
   * record itself (release 2 code links, by address); the merged ones only;
   * the plan's tasks not done on the board; the components of its story's
   * technical specifications.
   */
  | 'plan_pull_requests'
  | 'plan_merged_pull_requests'
  /** Merged ones whose CI result is not "passed" (failed, running, none or not read), US-1405. */
  | 'plan_merged_pull_requests_ci_not_passed'
  | 'plan_open_tasks'
  | 'plan_tech_components'
  /** Stage 11 (US-1501), from the approved test strategy in field "strategy": its test cases (TC-01) and its non-functional measures. */
  | 'strategy_test_cases'
  | 'strategy_measures'
  /** Checks only: the defects of this run whose Bug is closed on the board (F15.2). */
  | 'run_defects_fixed_on_board'
  /**
   * Stage 12 (US-1601, US-1602, US-1604): Features whose latest QA validation
   * is approved (by code, FE-0001); the accepted defects of the chosen Features'
   * test runs ("QA-0001/DEF-02"); checks only, the chosen Features with an
   * open critical or major defect, and their approved stories with no
   * approved implementation record.
   */
  | 'ready_features'
  | 'release_accepted_defects'
  | 'release_open_defect_features'
  | 'release_stories_without_implementation';

export type FieldDefinition =
  | ColumnField
  /** Free words for filtering, such as "regulatory". */
  | (Base & { type: 'tags' })
  /** Several project members. */
  | (Base & { type: 'people' })
  /** Other items of the same project, of one stage. */
  | (Base & { type: 'link'; target: Stage; many: boolean })
  /** A small table: one row per measure, risk, requirement... */
  /** total: a number column the screen adds up under the table (hours of the tasks). */
  | (Base & { type: 'repeatable'; columns: ColumnField[]; maxRows?: number; total?: string })
  /** A list of one-line entries, such as "In scope". */
  | (Base & { type: 'list'; maxLength?: number; maxItems?: number })
  /** Links to outside documents. Uploaded files come with US-208. */
  | (Base & { type: 'attachments' })
  /** Tick boxes from a company list, such as the Definition of Ready. */
  | (Base & { type: 'checklist'; items: { tenantList: TenantListKey } })
  /** Choices from linked items; allowOther also takes free text. */
  | (Base & { type: 'derived_choice'; source: DerivedSource; many: boolean; allowOther: boolean })
  /** Shown, never typed: "As a …, I want … so that …" built from three fields. */
  | (Base & { type: 'statement'; parts: [string, string, string] });

export type FieldType = FieldDefinition['type'];

export interface FormDefinition {
  /** The stage this form is for; also the translation prefix forms.<key>. */
  key: Stage;
  /** Raised whenever fields change. Saved versions keep the version they used. */
  version: number;
  /** Item code prefix, such as BR for BR-0012. */
  codePrefix: string;
  fields: FieldDefinition[];
  /** Checks on Submit besides "required" (US-210), in the order shown. */
  checks?: CheckDefinition[];
}
