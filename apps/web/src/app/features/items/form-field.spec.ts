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
  options: {
    capability: [{ value: 'Identity check', label: 'Identity check' }],
    reqs: [{ value: 'FS-0001/FR-01', label: 'FS-0001 FR-01: Scan the ID card' }],
  },
  data: { persona: 'new customer', need: 'to open an account on my phone', benefit: 'I do not visit a branch' },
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
  { key: 'capability', type: 'derived_choice', source: 'epic_capabilities', many: false, allowOther: true },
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

  it('numbers filled rows of a table with platform numbers, as the API does', () => {
    const table: FieldDefinition = {
      key: 'requirements',
      type: 'repeatable',
      columns: [{ key: 'id', type: 'auto_id', prefix: 'FR' }, { key: 'text', type: 'long_text' }],
    };
    const el = render(table, [{ id: 'FR-02', text: 'Scan the ID card' }, {}]);
    expect(el.textContent).toContain('FR-02');
    const cell = el.querySelectorAll('tbody textarea')[1] as HTMLTextAreaElement;
    cell.value = 'Take a selfie';
    cell.dispatchEvent(new Event('input'));
    expect(emitted).toEqual([[{ id: 'FR-02', text: 'Scan the ID card' }, { id: 'FR-03', text: 'Take a selfie' }]]);
  });

  it('keeps a requirement that is no longer offered visible, marked', () => {
    const field: FieldDefinition = { key: 'reqs', type: 'derived_choice', source: 'spec_requirements', many: true, allowOther: false };
    render(field, ['FS-0001/FR-01', 'FS-0001/FR-09']);
    const options = (fixture.componentInstance as unknown as { derived(): { value: string; gone?: boolean }[] }).derived();
    expect(options).toEqual([
      { value: 'FS-0001/FR-01', label: 'FS-0001 FR-01: Scan the ID card' },
      { value: 'FS-0001/FR-09', label: 'FS-0001/FR-09', gone: true },
    ]);
  });

  it('takes a capability typed by hand when none fits', () => {
    const el = render({ key: 'capability', type: 'derived_choice', source: 'epic_capabilities', many: false, allowOther: true }, null);
    const other = el.querySelector('input') as HTMLInputElement;
    other.value = 'Video call with an adviser';
    other.dispatchEvent(new Event('input'));
    expect(emitted).toEqual(['Video call with an adviser']);
  });

  it('shows the story statement from three fields', () => {
    const el = render({ key: 'statement', type: 'statement', parts: ['persona', 'need', 'benefit'] });
    expect(el.textContent).toContain('As a new customer, I want to open an account on my phone so that I do not visit a branch.');
  });
});
