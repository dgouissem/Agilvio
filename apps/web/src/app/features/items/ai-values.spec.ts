import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '../../core/items.models';
import { draftableKeys, editKind, fromEditText, improvableKeys, isEmptyValue, tableRows, toEditText } from './ai-values';

const fields: FieldDefinition[] = [
  { key: 'parent_epic', type: 'link', target: 'epic', many: false },
  { key: 'description', type: 'long_text' },
  { key: 'target_release', type: 'short_text' },
  { key: 'in_scope', type: 'list' },
  { key: 'priority', type: 'choice', choices: { list: 'priority' } },
  { key: 'open_questions', type: 'repeatable', columns: [{ key: 'question', type: 'short_text' }, { key: 'blocking', type: 'boolean' }] },
  { key: 'dates', type: 'repeatable', columns: [{ key: 'when', type: 'date' }] },
  { key: 'product_owner', type: 'person' },
  { key: 'iteration', type: 'short_text', noAiDraft: true },
  { key: 'answers', type: 'repeatable', columns: [{ key: 'answer', type: 'long_text', noAiDraft: true }] },
];

describe('AI help fields', () => {
  it('offers drafting on text, lists and tables with text columns only', () => {
    expect(draftableKeys(fields)).toEqual(['description', 'target_release', 'in_scope', 'open_questions']);
    expect(improvableKeys(fields)).toEqual(['description', 'target_release']);
  });

  it('edits text as text and lists as one entry per line', () => {
    expect(editKind(fields[1])).toBe('text');
    expect(editKind(fields[3])).toBe('lines');
    expect(editKind(fields[5])).toBe('none');
    expect(toEditText(['a', 'b'], 'lines')).toBe('a\nb');
    expect(fromEditText(' a \n\n b ', 'lines')).toEqual(['a', 'b']);
    expect(fromEditText('  text  ', 'text')).toBe('text');
  });

  it('shows table rows and knows empty values', () => {
    expect(tableRows([{ question: 'Q?', answer: '' }, 'x'])).toEqual([[['question', 'Q?']]]);
    const table: FieldDefinition = { key: 't', type: 'repeatable', columns: [{ key: 'given', type: 'short_text' }, { key: 'when', type: 'short_text' }] };
    expect(tableRows([{ when: 'W', given: 'G' }], table)).toEqual([[['given', 'G'], ['when', 'W']]]);
    expect(isEmptyValue('  ')).toBe(true);
    expect(isEmptyValue([])).toBe(true);
    expect(isEmptyValue('x')).toBe(false);
  });
});
