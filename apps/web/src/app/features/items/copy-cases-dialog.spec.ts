/** US-1204: copy test cases from another Feature's test strategy. */
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { ItemsApi, type CopyableTestCases } from '../../core/items.api';
import { CopyCasesDialog } from './copy-cases-dialog';

describe('CopyCasesDialog', () => {
  async function show(sources: CopyableTestCases[], closed: unknown[]) {
    TestBed.configureTestingModule({
      imports: [CopyCasesDialog, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [
        { provide: ItemsApi, useValue: { copyableTestCases: async () => sources } },
        { provide: MAT_DIALOG_DATA, useValue: { projectId: 'p', itemId: 'i' } },
        { provide: MatDialogRef, useValue: { close: (v: unknown) => closed.push(v) } },
      ],
    });
    const fixture = TestBed.createComponent(CopyCasesDialog);
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
    return fixture;
  }

  it('lists the other strategies with their number of cases and returns the picked cases', async () => {
    const closed: unknown[] = [];
    const cases = [{ title: 'Expired card', kind: 'negative' }];
    const fixture = await show([{ id: 's', code: 'TP-0002', title: 'Address check tests', cases }], closed);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('TP-0002 Address check tests (Test cases: 1)');
    const copy = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Copy')!;
    expect(copy.disabled).toBe(true);
    el.querySelector<HTMLInputElement>('input[type="radio"]')!.click();
    fixture.detectChanges();
    copy.click();
    expect(closed).toEqual([cases]);
  });

  it('says so when no other strategy has cases', async () => {
    const fixture = await show([], []);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('No other test strategy of this project has test cases yet.');
  });
});
