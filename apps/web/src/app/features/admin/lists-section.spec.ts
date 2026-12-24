/** US-1103 and US-1603: tenant admins keep the Definition of Done, environments, the go-live checklist and the branch name pattern. */
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { ItemsApi } from '../../core/items.api';
import { ListsSection } from './lists-section';

describe('ListsSection', () => {
  async function show(saved: string[]) {
    TestBed.configureTestingModule({
      imports: [ListsSection, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [
        {
          provide: ItemsApi,
          useValue: {
            lists: async () => ({
              strategic_goals: [],
              definition_of_ready: [],
              definition_of_done: [{ key: 'code_reviewed' }],
              environments: [{ key: 'dev' }, { key: 'test' }],
              go_live_checklist: [{ key: 'rollback_tested' }],
            }),
            branchPattern: async () => ({ pattern: 'feature/{code}-*' }),
            saveBranchPattern: async (pattern: string) => {
              saved.push(pattern);
              return { pattern };
            },
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ListsSection);
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
    return fixture;
  }

  it('shows the Done list, the environments and the branch pattern with an example', async () => {
    const fixture = await show([]);
    const el = fixture.nativeElement as HTMLElement;
    const legends = [...el.querySelectorAll('legend')].map((l) => l.textContent?.trim());
    expect(legends).toEqual(['Strategic goals', 'Definition of Ready', 'Definition of Done', 'Environments', 'Go-live checklist', 'Branch name pattern']);
    const inputs = [...el.querySelectorAll('input')].map((i) => i.value);
    expect(inputs).toContain('Code reviewed by another developer');
    // US-1603: the go-live checklist, kept like the Definition of Done.
    expect(inputs).toContain('Rollback plan tested');
    expect(inputs).toContain('feature/{code}-*');
    expect(el.textContent).toContain('Example: feature/US-0042-upload-id');
  });

  it('refuses a pattern with other signs before saving, then saves a good one', async () => {
    const saved: string[] = [];
    const fixture = await show(saved);
    const el = fixture.nativeElement as HTMLElement;
    const input = [...el.querySelectorAll('input')].find((i) => i.value === 'feature/{code}-*')!;
    const save = [...el.querySelectorAll('fieldset')].at(-1)!.querySelector('button')!;
    input.value = 'feature/(a+)+';
    input.dispatchEvent(new Event('input'));
    save.click();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Use letters, digits');
    expect(saved).toEqual([]);

    input.value = 'story/{code}';
    input.dispatchEvent(new Event('input'));
    save.click();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
    expect(saved).toEqual(['story/{code}']);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('List saved.');
  });
});
