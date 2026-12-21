/**
 * US-201 / US-202: a form is drawn from its definition alone, one control per
 * field type, and every change comes back as the stored value shape.
 */
import { ComponentRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import type { FieldContext, FieldDefinition } from '../../core/items.models';
import { FormField } from './form-field';

const context: FieldContext = {
  members: [{ id: 'm1', displayName: 'Rita Requester' }],
  lists: { definition_of_ready: [{ key: 'estimated' }, { key: 'c-1', label: 'Security reviewed' }], strategic_goals: [] },
  linkable: { business_request: [{ id: 'i1', code: 'BR-0001', title: 'Mobile account opening', status: 'approved' }] },
  choiceLists: { urgency: ['low', 'medium', 'high', 'critical'] },
};

const ALL_TYPES: FieldDefinition[] = [
  { key: 'description', type: 'long_text', required: true },
  { key: 'urgency_reason', type: 'short_text' },
  { key: 'urgency', type: 'choice', choices: { list: 'urgency' } },
  { key: 'benefit_types', type: 'multi_choice', choices: { list: 'urgency' } },
  { key: 'requester', type: 'person' },
  { key: 'contributors', type: 'people' },
  { key: 'requested_by', type: 'date' },
  { key: 'score', type: 'number', min: 1, max: 100 },
  { key: 'sources', type: 'link', target: 'business_request', many: true },
  { key: 'tags', type: 'tags' },
  { key: 'in_scope', type: 'list', minItems: 1 },
  { key: 'success_measures', type: 'repeatable', columns: [{ key: 'measure', type: 'short_text' }, { key: 'by_when', type: 'date' }] },
  { key: 'attachments', type: 'attachments' },
  { key: 'ready', type: 'checklist', items: { tenantList: 'definition_of_ready' } },
  { key: 'must', type: 'boolean' },
];

describe('FormField', () => {
  let fixture: ComponentFixture<FormField>;
  let ref: ComponentRef<FormField>;
  let emitted: unknown[];

  function render(field: FieldDefinition, value?: unknown, readonly = false) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [FormField, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    });
    fixture = TestBed.createComponent(FormField);
    ref = fixture.componentRef;
    ref.setInput('field', field);
    ref.setInput('value', value);
    ref.setInput('labelKey', `forms.business_request.fields.${field.key}.label`);
    ref.setInput('helpKey', `forms.business_request.fields.${field.key}.help`);
    ref.setInput('context', context);
    ref.setInput('readonly', readonly);
    emitted = [];
    fixture.componentInstance.valueChange.subscribe((v) => emitted.push(v));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it.each(ALL_TYPES.map((f) => [f.type, f] as const))('draws a %s field from its definition', (_type, field) => {
    const el = render(field);
    expect(el.textContent?.trim().length).toBeGreaterThan(0);
    expect(el.querySelector('input, textarea, mat-select, mat-checkbox, button')).not.toBeNull();
  });

  it('shows the translated label, help and required mark', () => {
    const el = render(ALL_TYPES[0]);
    expect(el.textContent).toContain('Description *');
    expect(el.textContent).toContain('What is being asked');
  });

  it('emits typed text', () => {
    const el = render({ key: 'urgency_reason', type: 'short_text' }, '');
    const input = el.querySelector('input')!;
    input.value = 'Competitor launched';
    input.dispatchEvent(new Event('input'));
    expect(emitted).toEqual(['Competitor launched']);
  });

  it('emits numbers as numbers and an empty box as nothing', () => {
    const el = render({ key: 'score', type: 'number' });
    const input = el.querySelector('input')!;
    input.value = '42';
    input.dispatchEvent(new Event('input'));
    input.value = '';
    input.dispatchEvent(new Event('input'));
    expect(emitted).toEqual([42, null]);
  });

  it('adds and edits rows of a repeatable table', () => {
    const table: FieldDefinition = { key: 'success_measures', type: 'repeatable', columns: [{ key: 'measure', type: 'short_text' }] };
    let el = render(table, []);
    (el.querySelector('button') as HTMLButtonElement).click();
    expect(emitted).toEqual([[{}]]);
    el = render(table, [{ measure: 'Abandonment' }]);
    expect(el.textContent).toContain('Measure');
    const cell = el.querySelector('tbody input') as HTMLInputElement;
    expect(cell.value).toBe('Abandonment');
    cell.value = 'Abandonment rate';
    cell.dispatchEvent(new Event('input'));
    expect(emitted).toEqual([[{ measure: 'Abandonment rate' }]]);
  });

  it('shows company list entries, translated or as typed', () => {
    const el = render({ key: 'ready', type: 'checklist', items: { tenantList: 'definition_of_ready' } }, ['estimated']);
    expect(el.textContent).toContain('The team has estimated it');
    expect(el.textContent).toContain('Security reviewed');
  });

  it('has no add or remove buttons when read only', () => {
    const el = render({ key: 'in_scope', type: 'list' }, ['Current accounts'], true);
    expect(el.querySelectorAll('button').length).toBe(0);
    expect((el.querySelector('input') as HTMLInputElement).readOnly).toBe(true);
  });

  it('shows errors for its own value and for its cells', () => {
    const el = render({ key: 'success_measures', type: 'repeatable', columns: [{ key: 'by_when', type: 'date' }] }, [{ by_when: 'x' }]);
    fixture.componentRef.setInput('errors', [{ path: '0.by_when', code: 'NOT_A_DATE' }]);
    fixture.detectChanges();
    expect(el.textContent).toContain('Enter a real date.');
  });
});
