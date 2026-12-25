/** US-1901 and US-1902: connecting Jira by approval, and saying when a new one is needed. */
import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { JiraApi, type JiraConnection, type JiraState } from '../../core/jira.api';
import { JiraSection } from './jira-section';

const site = { id: 's1', name: 'acme-bank', url: 'https://acme-bank.atlassian.net' };
const connection = (extra: Partial<JiraConnection> = {}): JiraConnection => ({
  id: 'c1',
  status: 'active',
  site,
  sites: [site],
  approvedAt: '2026-12-25T10:00:00Z',
  approvalNeeded: false,
  lastTestedAt: '2026-12-25T10:00:00Z',
  lastTestOk: true,
  updatedAt: '2026-12-25T10:00:00Z',
  ...extra,
});

async function open(state: JiraState, query: Record<string, string> = {}, finished: JiraState = state) {
  const calls: unknown[][] = [];
  const api = {
    connection: async () => (calls.push(['connection']), state),
    finish: async (...args: string[]) => (calls.push(['finish', ...args]), finished),
    chooseSite: async (id: string) => (calls.push(['chooseSite', id]), { configured: true, connection: connection() }),
  };
  TestBed.configureTestingModule({
    imports: [JiraSection, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [provideRouter([]), { provide: JiraApi, useValue: api }, { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } }],
  });
  const replaced: string[] = [];
  TestBed.inject(Location).replaceState = (path: string) => void replaced.push(path);
  const fixture = TestBed.createComponent(JiraSection);
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((r) => setTimeout(r));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const buttons = () => [...el.querySelectorAll('button')].map((b) => b.textContent!.trim());
  return { el, buttons, calls, replaced, settle, page: fixture.componentInstance as unknown as { siteId: { set(id: string): void }; chooseSite(): Promise<void> } };
}

describe('JiraSection', () => {
  it('asks for an approval, and never for a password or token', async () => {
    const { el, buttons } = await open({ configured: true, connection: null });
    expect(buttons()).toEqual(['Connect Jira']);
    expect(el.querySelectorAll('input').length).toBe(0);
  });

  it('US-1911 shows what the calls to Jira add up to', async () => {
    const usage = { hour: { calls: 3, points: 12, refused: 0 }, day: { calls: 40, points: 90, refused: 0 } };
    const { el } = await open({ configured: true, connection: connection(), usage });
    expect(el.textContent).toContain('3 this hour (12 points');
    expect(el.textContent).not.toContain('asked the platform to wait');
  });

  it('says how often Jira asked to wait', async () => {
    const { el } = await open({ configured: true, connection: connection(), usage: { hour: { calls: 1, points: 1, refused: 1 }, day: { calls: 2, points: 2, refused: 2 } } });
    expect(el.textContent).toContain('asked the platform to wait in the last 24 hours: 2');
  });

  it('says so when the platform has no Jira app', async () => {
    const { el, buttons } = await open({ configured: false, connection: null });
    expect(el.textContent).toContain('not set up on this platform yet');
    expect(buttons()).toEqual([]);
  });

  it('finishes the approval once, and takes the code out of the address', async () => {
    const { el, calls, replaced } = await open({ configured: true, connection: null }, { jira_grant: 'abc', jira_proof: 'xyz' }, { configured: true, connection: connection() });
    expect(calls).toEqual([['finish', 'abc', 'xyz']]);
    expect(replaced).toEqual(['/settings']);
    expect(el.textContent).toContain('Jira connected.');
    expect(el.textContent).toContain('https://acme-bank.atlassian.net');
  });

  it('explains an approval that was not given', async () => {
    const { el } = await open({ configured: true, connection: null }, { jira_error: 'JIRA_APPROVAL_REFUSED' });
    expect(el.querySelector('[role=alert]')!.textContent).toContain('The approval was not given');
  });

  it('lets the admin choose between several sites', async () => {
    const other = { id: 's2', name: 'acme-labs', url: 'https://acme-labs.atlassian.net' };
    const { el, page, settle, calls } = await open({ configured: true, connection: connection({ site: null, sites: [site, other] }) });
    expect(el.textContent).toContain('covers several Jira sites');
    page.siteId.set('s1');
    await page.chooseSite();
    await settle();
    expect(calls).toContainEqual(['chooseSite', 's1']);
    expect(el.textContent).toContain('Jira site saved.');
  });

  it('says when a new approval is needed, and that nothing waiting is lost', async () => {
    const { el, buttons } = await open({ configured: true, connection: connection({ approvalNeeded: true, lastTestOk: false }) });
    expect(el.querySelector('[role=alert]')!.textContent).toContain('what waits to be sent is kept');
    expect(buttons()[0]).toBe('Approve again');
  });
});
