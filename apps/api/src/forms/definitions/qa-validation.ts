import type { FormDefinition } from '../types.js';
import { SHARED_TAIL } from './shared.js';

/**
 * Stage 11: QA validation (release 4 backlog, Epic 15). One test run of a
 * Feature's approved test strategy, in one environment on one build: the
 * result of every case of the strategy's approved version, the defects
 * found (DEF-01), the non-functional results, and whether the Feature is
 * ready to go. Results are typed or imported from JUnit XML (decision Q3).
 */
export const QA_VALIDATION_V1: FormDefinition = {
  key: 'qa_validation',
  version: 1,
  codePrefix: 'QA',
  fields: [
    { key: 'strategy', type: 'link', target: 'test_strategy', many: false, required: true },
    { key: 'environment', type: 'choice', choices: { tenantList: 'environments' }, required: true },
    { key: 'build', type: 'short_text', maxLength: 200, required: true, noAiDraft: true },
    {
      key: 'results',
      type: 'repeatable',
      minItems: 1,
      columns: [
        { key: 'case', type: 'choice', choices: { derived: 'strategy_test_cases' }, noAiDraft: true },
        { key: 'result', type: 'choice', choices: { list: 'test_result' }, noAiDraft: true },
        { key: 'evidence', type: 'short_text', maxLength: 500, noAiDraft: true },
        { key: 'notes', type: 'short_text', maxLength: 500 },
      ],
    },
    {
      key: 'defects',
      type: 'repeatable',
      columns: [
        { key: 'id', type: 'auto_id', prefix: 'DEF' },
        { key: 'title', type: 'short_text', maxLength: 300 },
        { key: 'severity', type: 'choice', choices: { list: 'defect_severity' } },
        { key: 'case', type: 'choice', choices: { derived: 'strategy_test_cases' } },
        { key: 'status', type: 'choice', choices: { list: 'defect_status' }, noAiDraft: true },
        { key: 'board_link', type: 'short_text', maxLength: 500, noAiDraft: true },
      ],
    },
    {
      key: 'non_functional',
      type: 'repeatable',
      columns: [
        { key: 'measure', type: 'choice', choices: { derived: 'strategy_measures' } },
        { key: 'measured', type: 'short_text', maxLength: 200, noAiDraft: true },
        { key: 'met', type: 'boolean', noAiDraft: true },
      ],
    },
    { key: 'exit_criteria_met', type: 'boolean', required: true, noAiDraft: true },
    { key: 'exit_criteria', type: 'long_text', required: true },
    { key: 'recommendation', type: 'choice', choices: { list: 'qa_recommendation' }, required: true, noAiDraft: true },
    { key: 'summary', type: 'long_text', required: true },
    ...SHARED_TAIL,
  ],
  checks: [
    { id: 'strategy_not_approved', severity: 'error', field: 'strategy', when: [{ linkedNotApproved: 'strategy' }] },
    {
      id: 'case_missing',
      severity: 'error',
      field: 'results',
      when: [{ choicesNotInColumn: '@strategy_test_cases', table: { field: 'results', column: 'case' } }],
    },
    { id: 'result_missing', severity: 'error', field: 'results', when: [{ anyRow: 'results', where: [{ anyEmpty: ['case', 'result'] }] }] },
    {
      id: 'case_not_in_strategy',
      severity: 'error',
      field: 'results',
      when: [{ columnChoicesNotIn: { field: 'results', column: 'case' }, source: '@strategy_test_cases' }],
    },
    {
      id: 'failed_without_defect',
      severity: 'error',
      field: 'results',
      when: [{ columnNotIn: { field: 'results', column: 'case' }, source: { field: 'defects', column: 'case' }, where: [{ equals: 'result', value: 'failed' }] }],
    },
    { id: 'defect_incomplete', severity: 'error', field: 'defects', when: [{ anyRow: 'defects', where: [{ anyEmpty: ['title', 'severity', 'status'] }] }] },
    {
      id: 'ready_with_open_defect',
      severity: 'error',
      field: 'recommendation',
      when: [{ valueIn: 'recommendation', values: ['ready'] }, {
          anyRow: 'defects',
          // F15.2: a defect whose Bug is closed on the board counts as fixed.
          where: [{ in: 'severity', values: ['critical', 'major'] }, { equals: 'status', value: 'open' }, { notInSource: 'id', source: '@run_defects_fixed_on_board' }],
        },
      ],
    },
    {
      id: 'measure_missing',
      severity: 'error',
      field: 'non_functional',
      when: [{ choicesNotInColumn: '@strategy_measures', table: { field: 'non_functional', column: 'measure' } }],
    },
    { id: 'many_not_run', severity: 'warning', field: 'results', when: [{ rowShareAbove: 'results', where: [{ equals: 'result', value: 'not_run' }], share: 0.1 }] },
    { id: 'target_missed', severity: 'warning', field: 'non_functional', when: [{ anyRow: 'non_functional', where: [{ equals: 'met', value: false }] }] },
  ],
};
