/** US-1502 and US-1503: JUnit import and raising a defect from a failed case. */
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { ItemsApi, type JUnitMatch } from '../../core/items.api';
import { QaTools } from './qa-tools';

describe('QaTools', () => {
  function show(results: unknown[], defects: unknown[], junit: () => Promise<JUnitMatch> = async () => ({ tests: 0, matched: [], unmatched: [] })) {
    TestBed.configureTestingModule({
      imports: [QaTools, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [{ provide: ItemsApi, useValue: { junit } }],
    });
    const fixture = TestBed.createComponent(QaTools);
    fixture.componentRef.setInput('projectId', 'p');
    fixture.componentRef.setInput('itemId', 'i');
    fixture.componentRef.setInput('results', results);
    fixture.componentRef.setInput('defects', defects);
    fixture.componentRef.setInput('cases', [{ value: 'TC-02', label: 'TC-02 Expired card' }]);
    fixture.detectChanges();
    return fixture;
  }

  it('fills in the result of each matched case, adding a row for a case not listed yet', () => {
    const fixture = show([{ case: 'TC-01' }, { case: 'TC-02', result: 'passed', notes: 'kept' }], []);
    const emitted: unknown[] = [];
    fixture.componentInstance.resultsChange.subscribe((r) => emitted.push(r));
    fixture.componentInstance.apply({
      tests: 3,
      matched: [
        { case: 'TC-02', result: 'failed', tests: ['a'] },
        { case: 'TC-03', result: 'passed', tests: ['b'] },
      ],
      unmatched: ['c'],
    });
    expect(emitted).toEqual([[{ case: 'TC-01' }, { case: 'TC-02', result: 'failed', notes: 'kept' }, { case: 'TC-03', result: 'passed' }]]);
  });

  it('offers a defect for each failed case without one, titled after the case', () => {
    const fixture = show([{ case: 'TC-01', result: 'failed' }, { case: 'TC-02', result: 'failed' }], [{ id: 'DEF-01', case: 'TC-01' }]);
    const el = fixture.nativeElement as HTMLElement;
    const buttons = [...el.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(buttons).toEqual(['Import JUnit XML', 'Raise a defect for TC-02']);
    const emitted: unknown[] = [];
    fixture.componentInstance.defectsChange.subscribe((d) => emitted.push(d));
    [...el.querySelectorAll('button')][1].click();
    expect(emitted).toEqual([[{ id: 'DEF-01', case: 'TC-01' }, { title: 'TC-02 Expired card', case: 'TC-02', severity: 'major', status: 'open' }]]);
  });
});
