/** F4.3: an item shows where it came from, what came of it, and its other links. */
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { ItemsApi } from '../../core/items.api';
import { TraceApi, type Trace } from '../../core/trace.api';
import { TracePanel } from './trace-panel';

const n = (code: string, stage: string, children: Trace['up'] = []) => ({ id: code, projectId: 'p1', code, title: code + ' title', stage, status: 'approved' as const, children });

const data: Trace = {
  item: n('FE-0001', 'feature'),
  up: [n('EP-0001', 'epic', [n('BR-0001', 'business_request')])],
  down: [n('FS-0001', 'functional_spec'), n('US-0001', 'user_story')],
  links: [{ id: 'l1', type: 'depends_on', direction: 'in', item: n('FE-0002', 'feature') }],
  uncovered: [{ specId: 'FS-0001', specCode: 'FS-0001', id: 'FR-02', text: 'Take a selfie' }],
  canEdit: false,
};

describe('TracePanel', () => {
  it('shows both directions, the uncovered requirements and links read from the other end', async () => {
    TestBed.configureTestingModule({
      imports: [TracePanel, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [provideRouter([]), { provide: TraceApi, useValue: { get: async () => data } }, { provide: ItemsApi, useValue: {} }],
    });
    const fixture = TestBed.createComponent(TracePanel);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('itemId', 'FE-0001');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Where it came from');
    expect(text).toContain('BR-0001');
    expect(text).toContain('US-0001');
    expect(text).toContain('Requirements with no user story yet: 1');
    expect(text).toContain('FR-02: Take a selfie');
    expect(text).toContain('Is needed by');
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('button').length).toBe(0);
  });

  async function show(trace: Trace) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [TracePanel, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [provideRouter([]), { provide: TraceApi, useValue: { get: async () => trace } }, { provide: ItemsApi, useValue: {} }],
    });
    const fixture = TestBed.createComponent(TracePanel);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('itemId', trace.item.id);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('flags a Feature’s stories not built, cases without result and that no release covers it (US-1704)', async () => {
    const el = await show({
      ...data,
      uncovered: [],
      storiesWithoutImplementation: [{ id: 'US-0002', code: 'US-0002', title: 'Take a selfie' }],
      casesWithoutResult: [{ strategyId: 't1', strategyCode: 'TP-0001', runId: 'q1', runCode: 'QA-0001', caseId: 'TC-02', title: 'Expired card' }],
      inNoRelease: true,
    });
    expect(el.textContent).toContain('Approved stories with no approved implementation record: 1');
    expect(el.textContent).toContain('US-0002 Take a selfie');
    expect(el.textContent).toContain('Test cases with no result in the latest test run: 1');
    expect(el.textContent).toContain('QA-0001 TC-02: Expired card');
    expect(el.textContent).toContain('No approved release covers this Feature yet.');
  });

  it('shows the releases an item went out in (US-1607)', async () => {
    const el = await show({ ...data, uncovered: [], releasedIn: [{ id: 'r1', code: 'RL-0001', name: 'Mobile onboarding 1.0', version: 1, releasedAt: '2027-01-12T10:00:00Z' }] });
    expect(el.textContent).toContain('Released in');
    expect(el.textContent).toContain('Mobile onboarding 1.0 (RL-0001)');
  });

  it('lists the use cases no story covers yet (US-2103)', async () => {
    const el = await show({ ...data, uncovered: [], uncoveredUseCases: [{ specId: 'FS-0001', specCode: 'FS-0001', id: 'UC-02', text: 'Prove my identity' }] });
    expect(el.textContent).toContain('Use cases with no user story yet: 1');
    expect(el.textContent).toContain('UC-02: Prove my identity');
    expect(el.textContent).not.toContain('Requirements with no user story yet');
  });

  it('shows a story its screens and design files (US-905)', async () => {
    const el = await show({
      ...data,
      item: n('US-0004', 'user_story'),
      uncovered: null,
      designs: [
        {
          id: 'UX-0001',
          code: 'UX-0001',
          title: 'ID check screens',
          status: 'approved',
          screens: [{ id: 'SCR-01', screen: 'ID scan', purpose: 'Scan the card' }],
          links: [{ url: 'https://www.figma.com/file/scan', kind: 'prototype', screen: 'SCR-01' }],
        },
      ],
    });
    const text = el.textContent ?? '';
    expect(text).toContain('Screens and design files');
    expect(text).toContain('UX-0001 ID check screens');
    expect(text).toContain('SCR-01 ID scan');
    const link = el.querySelector('a[href="https://www.figma.com/file/scan"]') as HTMLAnchorElement;
    expect(link.textContent).toContain('Prototype (SCR-01)');
    expect(link.rel).toContain('noopener');
  });

  it('shows a story whether its implementation is approved, and its pull requests with CI (US-1407)', async () => {
    const el = await show({
      ...data,
      item: n('US-0004', 'user_story'),
      uncovered: null,
      implementations: [
        {
          id: 'im1',
          code: 'IM-0001',
          title: 'ID upload built',
          status: 'approved',
          plan: { id: 'dp1', code: 'DP-0001' },
          pullRequests: [{ url: 'https://github.com/acme/app/pull/41', repository: 'acme/app', number: 41, title: 'Upload screen', state: 'merged', ci: 'passed' }],
        },
      ],
    });
    const text = el.textContent ?? '';
    expect(text).toContain('IM-0001 ID upload built');
    expect(text).toContain('Approved');
    expect(text).toContain('from DP-0001');
    expect(text).toContain('Merged');
    expect(text).toContain('CI passed');
    expect(el.querySelector('a[href="https://github.com/acme/app/pull/41"]')?.textContent).toContain('acme/app #41');
  });

  it('flags the approved stories of a Feature that no approved design covers (US-906)', async () => {
    const el = await show({ ...data, storiesWithoutDesign: [{ id: 's6', code: 'US-0006', title: 'Check my address' }] });
    expect(el.textContent).toContain('Approved stories with no approved design yet: 1');
    expect(el.textContent).toContain('US-0006 Check my address');
  });

  it('shows which components cover each requirement of a specification (US-1005)', async () => {
    const el = await show({
      ...data,
      item: n('FS-0001', 'functional_spec'),
      uncovered: null,
      coverage: [
        { id: 'FR-01', text: 'Scan the ID card', components: [{ itemId: 'TS-0001', itemCode: 'TS-0001', status: 'draft', id: 'CMP-01', component: 'ID-check service' }] },
        { id: 'FR-02', text: 'Keep the result', components: [] },
      ],
    });
    const rows = [...el.querySelectorAll('table.coverage tbody tr')].map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent?.replace(/\s+/g, ' ').trim()));
    expect(rows).toEqual([
      ['FR-01: Scan the ID card', 'TS-0001 CMP-01 ID-check service'],
      ['FR-02: Keep the result', 'No component yet'],
    ]);
  });

  it('flags approved requirements a technical specification leaves out (US-1006)', async () => {
    const el = await show({
      ...data,
      item: n('TS-0001', 'technical_spec'),
      uncovered: null,
      uncoveredRequirements: [{ ref: 'FS-0001/FR-03', specCode: 'FS-0001', id: 'FR-03', text: 'Check the address' }],
    });
    expect(el.textContent).toContain('Approved requirements no component covers: 1');
    expect(el.textContent).toContain('FS-0001 FR-03: Check the address');
  });

  it('shows which test cases check each acceptance criterion of a story, with gaps and cases to review (US-1205)', async () => {
    const el = await show({
      ...data,
      item: n('US-0001', 'user_story'),
      uncovered: null,
      testCoverage: [
        { id: 'AC-1', text: 'A valid card is read', cases: [{ itemId: 'TP-0001', itemCode: 'TP-0001', status: 'approved', id: 'TC-01', title: 'Valid card', kind: 'functional', toReview: false }] },
        { id: 'AC-2', text: 'An expired card is refused', cases: [{ itemId: 'TP-0001', itemCode: 'TP-0001', status: 'approved', id: 'TC-02', title: 'Expired card', kind: 'negative', toReview: true }] },
        { id: 'AC-3', text: 'Works offline', cases: [] },
        { id: 'AC-4', text: null, cases: [{ itemId: 'TP-0001', itemCode: 'TP-0001', status: 'approved', id: 'TC-03', title: 'Old', kind: null, toReview: false }] },
      ],
    });
    const rows = [...el.querySelectorAll('table.coverage tbody tr')].map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent?.replace(/\s+/g, ' ').trim()));
    expect(rows).toEqual([
      ['AC-1: A valid card is read', 'TP-0001 TC-01 Valid card'],
      ['AC-2: An expired card is refused', 'TP-0001 TC-02 Expired card (to review)'],
      ['AC-3: Works offline', 'No test case yet'],
      ['AC-4: no longer in the approved story', 'TP-0001 TC-03 Old'],
    ]);
  });

  it('lists a test strategy’s cases to review (US-1206)', async () => {
    const el = await show({ ...data, item: n('TP-0001', 'test_strategy'), uncovered: null, casesToReview: [{ id: 'TC-02', title: 'Expired card', criterion: 'US-0001/AC-2' }] });
    expect(el.textContent).toContain('Test cases to review: 1');
    expect(el.textContent).toContain('TC-02 Expired card (US-0001/AC-2)');
  });

  it('shows the parts of new-stage items and the criteria and requirements a Feature leaves open (US-1304)', async () => {
    const el = await show({
      ...data,
      item: n('FE-0001', 'feature'),
      uncovered: null,
      down: [{ ...n('TP-0001', 'test_strategy'), parts: { kind: 'test_cases', count: 3 }, children: [] }],
      criteriaWithoutCase: [{ storyId: 'US-0001', storyCode: 'US-0001', featureId: 'FE-0001', ref: 'US-0001/AC-2', text: 'An expired card is refused' }],
      requirementsWithoutComponent: [{ specId: 'FS-0001', specCode: 'FS-0001', ref: 'FS-0001/FR-02', text: 'Keep the result' }],
    });
    expect(el.textContent).toContain('Test strategy and cases · Approved · test cases: 3');
    expect(el.textContent).toContain('Acceptance criteria no test case checks: 1');
    expect(el.textContent).toContain('US-0001 AC-2: An expired card is refused');
    expect(el.textContent).toContain('Approved requirements no component covers: 1');
    expect(el.textContent).toContain('FS-0001 FR-02: Keep the result');
  });
});
