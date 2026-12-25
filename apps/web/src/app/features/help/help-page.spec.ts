/** US-418 / US-1710: the help page guides every stage of the lifecycle, in English and French. */
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import fr from '../../../../public/i18n/fr.json';
import { HelpPage } from './help-page';

async function show(lang: 'en' | 'fr') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [HelpPage, TranslocoTestingModule.forRoot({ langs: { en, fr }, translocoConfig: { defaultLang: lang, availableLangs: ['en', 'fr'] } })],
    providers: [provideRouter([])],
  });
  const fixture = TestBed.createComponent(HelpPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('HelpPage', () => {
  it('has a guide for each of the 12 stages, the last three included', async () => {
    const el = await show('en');
    expect(el.querySelectorAll('#stages article')).toHaveLength(12);
    for (const stage of ['implementation', 'qa_validation', 'acceptance_release'] as const) {
      const guide = el.querySelector(`#guide-${stage}`)!.closest('article')!;
      expect(guide.textContent).toContain(en.forms[stage].guide.purpose);
    }
    expect(el.textContent).toContain('Release Owner');
  });

  it('says the same in French', async () => {
    const el = await show('fr');
    expect(el.querySelector('#guide-acceptance_release')!.closest('article')!.textContent).toContain(fr.forms.acceptance_release.guide.purpose);
  });

  it('US-2201 has a guide for each project tool, in both languages', async () => {
    for (const [lang, texts] of [['en', en], ['fr', fr]] as const) {
      const el = await show(lang);
      for (const tool of ['projectTool', 'ado', 'jira', 'githubIssues'] as const) {
        const guide = el.querySelector(`#${tool}`)!;
        const points = Object.entries(texts.help.tools[tool]).filter(([k]) => k !== 'title').map(([, v]) => v);
        expect([...guide.querySelectorAll('li')].map((li) => li.textContent)).toEqual(points);
      }
    }
  });
});
