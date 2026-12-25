/** US-2001: turning GitHub Issues on needs an owner's approval on GitHub. */
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { GitHubApi, type GitHubIssuesState } from '../../core/github.api';
import { GitHubIssuesSection } from './github-issues-section';

const OFF: GitHubIssuesState = { on: false, approved: null, boards: null, approveUrl: 'https://github.com/organizations/acme/settings/installations/1' };

async function open(state: GitHubIssuesState, answers: GitHubIssuesState[] = []) {
  const api = { issuesState: async () => state, issuesOn: async () => answers.shift()!, issuesOff: async () => OFF };
  TestBed.configureTestingModule({
    imports: [GitHubIssuesSection, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
    providers: [{ provide: GitHubApi, useValue: api }],
  });
  const fixture = TestBed.createComponent(GitHubIssuesSection);
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      fixture.detectChanges();
      await new Promise((r) => setTimeout(r));
    }
  };
  await settle();
  const el = fixture.nativeElement as HTMLElement;
  const click = async (text: string) => {
    [...el.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
    await settle();
  };
  return { el, click };
}

describe('GitHubIssuesSection', () => {
  it('asks to connect GitHub first', async () => {
    const { el } = await open({ ...OFF, approveUrl: null });
    expect(el.textContent).toContain('Connect GitHub first');
    expect(el.querySelector('button')).toBeNull();
  });

  it('stays off until the permission is approved, then turns on', async () => {
    const { el, click } = await open(OFF, [{ ...OFF, approved: false }, { ...OFF, on: true, approved: true, boards: true }]);
    expect(el.querySelector('a')!.getAttribute('href')).toBe(OFF.approveUrl);
    await click('Check and turn on');
    expect(el.querySelector('[role=alert]')!.textContent).toContain('not approved on GitHub yet');
    expect(el.textContent).toContain('go on as today');
    await click('Check and turn on');
    expect(el.textContent).toContain('GitHub Issues is on.');
    expect(el.textContent).toContain('issues and project boards approved');
    await click('Turn off');
    expect(el.textContent).toContain('GitHub Issues is off.');
  });

  it('says when the permission was taken back', async () => {
    const { el } = await open({ ...OFF, on: true, approved: false, boards: false });
    expect(el.textContent).toContain('no longer approved');
  });
});
