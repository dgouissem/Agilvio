/** US-707: an item without code tells how to name a branch, with the item's own code. */
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { GitHubApi } from '../../core/github.api';
import { CodePanel } from './code-panel';

describe('CodePanel', () => {
  it('shows an example branch name with the code of the item', async () => {
    const links = { mapped: true, code: 'US-0012', repositories: ['acme/app'], scannedAt: null, links: [], canLink: false };
    TestBed.configureTestingModule({
      imports: [CodePanel, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [{ provide: GitHubApi, useValue: { codeLinks: async () => links } }],
    });
    const fixture = TestBed.createComponent(CodePanel);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('itemId', 'i1');
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('feature/us-0012-sign-up');
  });
});
