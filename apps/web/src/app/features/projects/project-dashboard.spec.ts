/** US-408 / US-409: the dashboard and the 12-stage navigator. */
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { WorkApi, type Dashboard } from '../../core/work.api';
import { ProjectDashboard } from './project-dashboard';

const LATER = ['ux_ui_design', 'technical_spec', 'development_preparation', 'test_strategy', 'implementation', 'qa_validation', 'acceptance_release'];
const ref = { id: 'i1', projectId: 'p1', code: 'BR-0001', title: 'Mobile account opening', stage: 'business_request', status: 'draft' as const };

const data: Dashboard = {
  totals: { items: 2, approved: 1, inReview: 0, blocked: 1, overdueReviews: 0, inAzureDevOps: 0, syncFailures: 0 },
  navigator: [
    {
      stage: 'business_request',
      number: 1,
      later: false,
      total: 2,
      byStatus: { not_started: 0, draft: 1, in_review: 0, changes_requested: 0, approved: 1, rejected: 0, superseded: 0 },
      filledIn: 2,
      approved: 1,
      blocked: 1,
      done: false,
    },
    ...['epic', 'feature', 'functional_spec', 'user_story'].map((stage, i) => ({
      stage,
      number: i + 2,
      later: false as const,
      total: 0,
      byStatus: { not_started: 0, draft: 0, in_review: 0, changes_requested: 0, approved: 0, rejected: 0, superseded: 0 },
      filledIn: 0,
      approved: 0,
      blocked: 0,
      done: false,
    })),
    ...LATER.map((stage, i) => ({ stage, number: i + 6, later: true as const })),
  ],
  blocked: [{ ...ref, reason: 'Waiting on legal', since: null }],
  overdueReviews: [],
  recent: [{ item: ref, action: 'blocked', versionNumber: 1, toStatus: null, actorName: 'Paula Owner', at: '2026-12-21T10:00:00Z' }],
};

describe('ProjectDashboard', () => {
  it('shows the 12 stages, filled in apart from approved, later stages marked, and blockers with reasons', async () => {
    TestBed.configureTestingModule({
      imports: [ProjectDashboard, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [provideRouter([]), { provide: WorkApi, useValue: { dashboard: async () => data } }],
    });
    const fixture = TestBed.createComponent(ProjectDashboard);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('.navigator li')).toHaveLength(12);
    expect(el.querySelectorAll('.navigator li.later')).toHaveLength(7);
    const first = el.querySelector('.navigator li')!.textContent!;
    expect(first).toContain('1 of 2 approved');
    expect(first).toContain('2 of 2 filled in');
    expect(el.textContent).toContain('Acceptance and release');
    expect(el.textContent).toContain('Why: Waiting on legal');
    expect(el.textContent).toContain('Paula Owner marked the item as blocked');
  });

  it('lists the approved releases with how many items each covers (US-1607)', async () => {
    TestBed.resetTestingModule();
    const release = { ...ref, id: 'r1', code: 'RL-0001', title: 'Release 1', stage: 'acceptance_release', status: 'approved' as const };
    TestBed.configureTestingModule({
      imports: [ProjectDashboard, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [provideRouter([]), { provide: WorkApi, useValue: { dashboard: async () => ({ ...data, releases: [{ release, name: 'Mobile onboarding 1.0', releasedAt: '2027-01-12T10:00:00Z', items: 6 }] }) } }],
    });
    const fixture = TestBed.createComponent(ProjectDashboard);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const section = (fixture.nativeElement as HTMLElement).querySelector('[aria-labelledby="releases-heading"]')!;
    expect(section.textContent).toContain('RL-0001');
    expect(section.textContent).toContain('Mobile onboarding 1.0');
    expect(section.textContent).toContain('6 items, approved Jan 12, 2027');
  });

  it('counts released Features and lists stories not built, cases without result and Features in no release (US-1703)', async () => {
    TestBed.resetTestingModule();
    const story = { ...ref, id: 's1', code: 'US-0002', title: 'Take a selfie', stage: 'user_story', status: 'approved' as const };
    const run = { ...ref, id: 'q1', code: 'QA-0001', title: 'Run 1', stage: 'qa_validation', status: 'approved' as const };
    const feature = { ...ref, id: 'f2', code: 'FE-0002', title: 'Address check', stage: 'feature', status: 'approved' as const };
    const more = {
      ...data,
      totals: { ...data.totals, featuresReleased: 1, featuresInNoRelease: 1, storiesWithoutImplementation: 1, casesWithoutResult: 1 },
      storiesWithoutImplementation: [{ ...story, feature: { id: 'f1', code: 'FE-0001' } }],
      casesWithoutResult: [{ run, caseId: 'TC-02', title: 'Expired card' }],
      featuresInNoRelease: [feature],
    };
    TestBed.configureTestingModule({
      imports: [ProjectDashboard, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [provideRouter([]), { provide: WorkApi, useValue: { dashboard: async () => more } }],
    });
    const fixture = TestBed.createComponent(ProjectDashboard);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.totals')!.textContent).toContain('Features released');
    expect(el.querySelector('[aria-labelledby="build-gap-heading"]')!.textContent).toContain('US-0002 Take a selfie');
    expect(el.querySelector('[aria-labelledby="result-gap-heading"]')!.textContent).toContain('QA-0001 TC-02');
    expect(el.querySelector('[aria-labelledby="release-gap-heading"]')!.textContent).toContain('FE-0002 Address check');
  });
});
