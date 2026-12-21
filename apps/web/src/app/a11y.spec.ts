/**
 * US-420: automated WCAG 2.2 AA checks (axe-core) on the screens people fill
 * in, on every build. Colour contrast needs a real browser: the browser scan
 * (e2e/a11y-perf.mjs) covers it. Keyboard and screen-reader checks stay
 * manual (spec v0.8 section 13).
 */
import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import axe from 'axe-core';
import en from '../../public/i18n/en.json';
import { ExportsApi } from './core/exports.api';
import { ExportDialog } from './features/exports/export-dialog';
import { HelpPage } from './features/help/help-page';
import { FormField } from './features/items/form-field';
import { ALL_TYPES, context } from './testing/field-samples';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function violations(el: HTMLElement) {
  const result = await axe.run(el, {
    runOnly: { type: 'tag', values: WCAG },
    // Needs real layout and colours: checked in the browser scan.
    rules: { 'color-contrast': { enabled: false } },
  });
  return result.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

function setUp(component: Type<unknown>, providers: unknown[] = []) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [component, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [provideRouter([]), ...(providers as never[])],
  });
  const fixture = TestBed.createComponent(component);
  // axe needs the element in the document to judge it.
  document.body.appendChild(fixture.nativeElement);
  return fixture;
}

describe('accessibility (WCAG 2.2 AA, automated)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each(ALL_TYPES.map((f) => [f.type, f] as const))('a %s field, editable and read-only', async (_type, field) => {
    for (const readonly of [false, true]) {
      const fixture = setUp(FormField);
      fixture.componentRef.setInput('field', field);
      fixture.componentRef.setInput('labelKey', `forms.business_request.fields.${field.key}.label`);
      fixture.componentRef.setInput('helpKey', `forms.business_request.fields.description.help`);
      fixture.componentRef.setInput('context', context);
      fixture.componentRef.setInput('readonly', readonly);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(await violations(fixture.nativeElement)).toEqual([]);
    }
  });

  it('the help page', async () => {
    const fixture = setUp(HelpPage);
    fixture.detectChanges();
    expect(await violations(fixture.nativeElement)).toEqual([]);
  });

  it('the export dialog', async () => {
    const fixture = setUp(ExportDialog, [
      { provide: MAT_DIALOG_DATA, useValue: { projectId: 'p1', stages: ['business_request', 'epic'] } },
      { provide: ExportsApi, useValue: { list: async () => [] } },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(await violations(fixture.nativeElement)).toEqual([]);
  });
});
