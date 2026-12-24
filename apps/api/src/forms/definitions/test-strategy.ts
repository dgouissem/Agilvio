import type { FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 9: test strategy and cases (release 3 backlog, Epic 12). How one
 * approved Feature is tested (decision Q1), and the test cases themselves:
 * every acceptance criterion of every approved story of the Feature needs
 * at least one. Test cases live in the platform and go to GitHub (decision Q4).
 */
export const TEST_STRATEGY_V1: FormDefinition = {
  key: 'test_strategy',
  version: 1,
  codePrefix: 'TP',
  fields: [
    { key: 'feature', type: 'link', target: 'feature', many: false, required: true },
    { key: 'objectives', type: 'long_text', required: true },
    { key: 'levels', type: 'multi_choice', choices: { list: 'test_level' }, required: true },
    { key: 'environments', type: 'multi_choice', choices: { tenantList: 'environments' }, required: true },
    // Described, never pasted: no real personal data.
    { key: 'test_data', type: 'long_text', required: true },
    {
      key: 'test_cases',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'TC' },
        { key: 'title', type: 'short_text', maxLength: 300 },
        { key: 'story', type: 'choice', choices: { derived: 'feature_stories' } },
        { key: 'criterion', type: 'choice', choices: { derived: 'feature_story_criteria' } },
        { key: 'kind', type: 'choice', choices: { list: 'test_case_kind' } },
        { key: 'steps', type: 'long_text', maxLength: 4000 },
        { key: 'expected', type: 'long_text', maxLength: 2000 },
        { key: 'priority', type: 'choice', choices: { list: 'priority' } },
        { key: 'automate', type: 'boolean' },
      ],
    },
    { key: 'regression', type: 'long_text' },
    {
      key: 'non_functional',
      type: 'repeatable',
      columns: [
        { key: 'measure', type: 'choice', choices: { derived: 'feature_performance_targets' } },
        { key: 'target', type: 'short_text', maxLength: 300 },
        { key: 'how', type: 'short_text', maxLength: 300 },
      ],
    },
    { key: 'entry_criteria', type: 'long_text', required: true },
    { key: 'exit_criteria', type: 'long_text', required: true },
    {
      key: 'risks',
      type: 'repeatable',
      columns: [
        { key: 'risk', type: 'short_text', maxLength: 300 },
        { key: 'mitigation', type: 'short_text', maxLength: 300 },
      ],
    },
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'feature_not_approved', severity: 'error', field: 'feature', when: [{ linkedNotApproved: 'feature' }] },
    // Nothing to test yet: the Feature has no approved story with acceptance criteria.
    { id: 'no_approved_story', severity: 'error', field: 'feature', when: [{ empty: '@feature_story_criteria' }] },
    {
      id: 'criterion_without_case',
      severity: 'error',
      field: 'test_cases',
      when: [{ choicesNotInColumn: '@feature_story_criteria', table: { field: 'test_cases', column: 'criterion' } }],
    },
    {
      id: 'criterion_not_offered',
      severity: 'error',
      field: 'test_cases',
      when: [{ columnChoicesNotIn: { field: 'test_cases', column: 'criterion' }, source: '@feature_story_criteria' }],
    },
    { id: 'criterion_other_story', severity: 'error', field: 'test_cases', when: [{ anyRow: 'test_cases', where: [{ notUnder: ['criterion', 'story'] }] }] },
    { id: 'case_incomplete', severity: 'error', field: 'test_cases', when: [{ anyRow: 'test_cases', where: [{ anyEmpty: ['steps', 'expected'] }] }] },
    {
      id: 'few_negative_cases',
      severity: 'warning',
      field: 'test_cases',
      when: [{ shareBelow: 0.5, source: '@feature_stories', table: { field: 'test_cases', column: 'story' }, where: [{ equals: 'kind', value: 'negative' }] }],
    },
    {
      id: 'target_untested',
      severity: 'warning',
      field: 'non_functional',
      when: [{ choicesNotInColumn: '@feature_performance_targets', table: { field: 'non_functional', column: 'measure' } }],
    },
  ],
};
