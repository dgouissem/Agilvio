import type { FormDefinition } from '../types.js';
import { OPEN_QUESTIONS } from './feature.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 6: UX/UI design (release 3 backlog, Epic 9). Part of one approved
 * Feature (decision Q1) and covers some or all of its approved stories.
 * The real design stays in the design tool; the form keeps the screens,
 * the links to the design files (decision Q2: any https link) and what a
 * reviewer needs to judge them.
 */
export const UX_UI_DESIGN_V1: FormDefinition = {
  key: 'ux_ui_design',
  version: 1,
  codePrefix: 'UX',
  fields: [
    { key: 'feature', type: 'link', target: 'feature', many: false, required: true },
    { key: 'covered_stories', type: 'derived_choice', source: 'feature_stories', many: true, allowOther: false, minItems: 1 },
    {
      key: 'personas',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'persona', type: 'short_text' },
        { key: 'need', type: 'short_text', maxLength: 300 },
      ],
    },
    { key: 'user_journeys', type: 'long_text', required: true },
    { key: 'navigation', type: 'long_text' },
    {
      key: 'screens',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'SCR' },
        { key: 'screen', type: 'short_text' },
        { key: 'purpose', type: 'short_text', maxLength: 300 },
        { key: 'stories', type: 'multi_choice', choices: { options: 'covered_stories' } },
      ],
    },
    {
      key: 'design_links',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'url', type: 'short_text', maxLength: 500, noAiDraft: true },
        { key: 'kind', type: 'choice', choices: { list: 'design_link_kind' } },
        { key: 'screen', type: 'short_text', maxLength: 20 },
      ],
    },
    { key: 'interaction', type: 'long_text' },
    { key: 'responsive', type: 'multi_choice', choices: { list: 'screen_size' }, required: true },
    { key: 'accessibility_target', type: 'choice', choices: { list: 'accessibility_target' }, required: true },
    { key: 'accessibility_notes', type: 'long_text', required: true },
    { key: 'design_system', type: 'long_text' },
    {
      key: 'ux_feedback',
      type: 'repeatable',
      columns: [
        { key: 'source', type: 'short_text' },
        { key: 'finding', type: 'long_text', maxLength: 2000 },
        { key: 'decision', type: 'short_text', maxLength: 300 },
      ],
    },
    OPEN_QUESTIONS,
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'feature_not_approved', severity: 'error', field: 'feature', when: [{ linkedNotApproved: 'feature' }] },
    { id: 'story_not_in_feature', severity: 'error', field: 'covered_stories', when: [{ notInOptions: 'covered_stories' }] },
    {
      id: 'story_without_screen',
      severity: 'error',
      field: 'screens',
      when: [{ choicesNotInColumn: 'covered_stories', table: { field: 'screens', column: 'stories' } }],
    },
    {
      id: 'screen_story_not_covered',
      severity: 'error',
      field: 'screens',
      when: [{ columnChoicesNotIn: { field: 'screens', column: 'stories' }, source: 'covered_stories' }],
    },
    { id: 'link_not_https', severity: 'error', field: 'design_links', when: [{ anyRow: 'design_links', where: [{ notHttps: 'url' }] }] },
    { id: 'link_unreachable', severity: 'warning', field: 'design_links', when: [{ linkUnreachable: { field: 'design_links', column: 'url' } }] },
    { id: 'screen_without_story', severity: 'warning', field: 'screens', when: [{ anyRow: 'screens', where: [{ empty: 'stories' }] }] },
  ],
};
