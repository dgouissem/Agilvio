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
});
