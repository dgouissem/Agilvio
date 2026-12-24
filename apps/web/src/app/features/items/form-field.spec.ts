/**
 * US-201 / US-202: a form is drawn from its definition alone, one control per
 * field type, and every change comes back as the stored value shape.
 */
import { ComponentRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import type { FieldDefinition } from '../../core/items.models';
import { ALL_TYPES, context } from '../../testing/field-samples';
import { FormField } from './form-field';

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

  it('offers a screen only the stories chosen in the design (US-902)', () => {
    const stories = [
      { value: 'US-0004', label: 'US-0004 Scan my ID card' },
      { value: 'US-0005', label: 'US-0005 Take a selfie' },
    ];
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [FormField, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    });
    fixture = TestBed.createComponent(FormField);
    ref = fixture.componentRef;
    ref.setInput('field', { key: 'stories', type: 'multi_choice', choices: { options: 'covered_stories' } });
    ref.setInput('labelKey', 'forms.ux_ui_design.fields.screens.columns.stories');
    ref.setInput('context', { ...context, options: { covered_stories: stories }, data: { covered_stories: ['US-0005'] } });
    ref.setInput('compact', true);
    fixture.detectChanges();
    const offered = (fixture.componentInstance as unknown as { choices(s: unknown): { key: string; label: string }[] }).choices({ options: 'covered_stories' });
    expect(offered).toEqual([{ key: 'US-0005', label: 'US-0005 Take a selfie' }]);
  });

  it('shows the last answer of each design link and checks one on request (US-903)', async () => {
    const asked: string[] = [];
    const field: FieldDefinition = {
      key: 'design_links',
      type: 'repeatable',
      columns: [
        { key: 'url', type: 'short_text' },
        { key: 'kind', type: 'short_text' },
      ],
    };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [FormField, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    });
    fixture = TestBed.createComponent(FormField);
    ref = fixture.componentRef;
    ref.setInput('field', field);
    ref.setInput('value', [{ url: 'https://www.figma.com/file/abc' }, { url: 'https://old.example/x' }]);
    ref.setInput('labelKey', 'forms.ux_ui_design.fields.design_links.label');
    ref.setInput('context', {
      ...context,
      linkChecks: { 'https://old.example/x': { url: 'https://old.example/x', ok: false, reason: 'HTTP_404', status: 404, checkedAt: '2027-01-10T10:00:00Z' } },
      checkLink: async (url: string) => {
        asked.push(url);
        return { url, ok: true, reason: null, status: 200, checkedAt: '2027-01-10T10:01:00Z' };
      },
    });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Link check');
    expect(el.textContent).toContain('Answered with error 404');
    const buttons = [...el.querySelectorAll('button')].filter((b) => b.textContent?.includes('Check link'));
    expect(buttons).toHaveLength(2);
    buttons[0].click();
    await fixture.whenStable();
    expect(asked).toEqual(['https://www.figma.com/file/abc']);
  });

  it('offers a component the requirements of the approved specification, keeping one no longer offered (US-1002)', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [FormField, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    });
    fixture = TestBed.createComponent(FormField);
    ref = fixture.componentRef;
    ref.setInput('field', { key: 'requirements', type: 'multi_choice', choices: { derived: 'feature_spec_requirements' } });
    ref.setInput('value', ['FS-0001/FR-09']);
    ref.setInput('labelKey', 'forms.technical_spec.fields.components.columns.requirements');
    ref.setInput('context', { ...context, options: { '@feature_spec_requirements': [{ value: 'FS-0001/FR-01', label: 'FS-0001 FR-01: Scan the ID card' }] } });
    ref.setInput('compact', true);
    fixture.detectChanges();
    const offered = (fixture.componentInstance as unknown as { choices(s: unknown): { key: string; label: string }[] }).choices({ derived: 'feature_spec_requirements' });
    expect(offered).toEqual([
      { key: 'FS-0001/FR-01', label: 'FS-0001 FR-01: Scan the ID card' },
      { key: 'FS-0001/FR-09', label: 'FS-0001/FR-09' },
    ]);
  });

  it('adds up the task hours under the table (US-1102)', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [FormField, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    });
    fixture = TestBed.createComponent(FormField);
    ref = fixture.componentRef;
    ref.setInput('field', {
      key: 'tasks',
      type: 'repeatable',
      total: 'estimate',
      columns: [
        { key: 'task', type: 'short_text' },
        { key: 'estimate', type: 'number', min: 0 },
      ],
    });
    ref.setInput('value', [{ task: 'Screen', estimate: 12 }, { task: 'API', estimate: 6.5 }, { task: 'Docs' }]);
    ref.setInput('labelKey', 'forms.development_preparation.fields.tasks.label');
    ref.setInput('context', context);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.total')?.textContent?.trim()).toBe('Total: 18.5 hours');
  });
});
