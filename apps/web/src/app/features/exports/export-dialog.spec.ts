/** F4.4: the export dialog sends the person's choices and lists earlier exports. */
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../../public/i18n/en.json';
import { ExportsApi, type ExportRequest, type ExportSummary } from '../../core/exports.api';
import { ExportDialog, type ExportDialogData } from './export-dialog';

const earlier: ExportSummary = {
  id: 'x1',
  scope: 'stage',
  stage: 'feature',
  itemId: null,
  approvedOnly: false,
  language: 'fr',
  templateVersion: 1,
  sources: [],
  fileName: 'MOB-FE-all-fr-2026-12-21.md',
  createdByName: 'Paula Owner',
  createdAt: '2026-12-21T15:30:00Z',
};

describe('ExportDialog', () => {
  it('exports the chosen stage in the inherited language and offers earlier files again', async () => {
    const sent: ExportRequest[] = [];
    const saved: string[] = [];
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      saved.push(this.download);
    };
    const data: ExportDialogData = { projectId: 'p1', stages: ['business_request', 'feature'], projectLanguage: 'fr' };
    TestBed.configureTestingModule({
      imports: [ExportDialog, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] } })],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: data },
        {
          provide: ExportsApi,
          useValue: {
            list: async () => [earlier],
            create: async (_p: string, body: ExportRequest) => {
              sent.push(body);
              return { ...earlier, fileName: 'MOB-BR-all-fr.md', content: '# x' };
            },
            get: async () => ({ ...earlier, content: '# x' }),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(ExportDialog);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Export a whole stage as Markdown');
    expect(el.textContent).toContain('Project language (French)');
    expect(el.textContent).toContain('MOB-FE-all-fr-2026-12-21.md');
    expect(el.textContent).toContain('template 1');

    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(sent).toEqual([{ stage: 'business_request', approvedOnly: false }]);
    expect(saved).toEqual(['MOB-BR-all-fr.md']);

    const again = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Download again'))!;
    again.click();
    await fixture.whenStable();
    expect(saved).toEqual(['MOB-BR-all-fr.md', 'MOB-FE-all-fr-2026-12-21.md']);
    HTMLAnchorElement.prototype.click = click;
  });
});
