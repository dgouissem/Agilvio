import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { ExportsApi, saveFile, type ExportSummary } from '../../core/exports.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';
import type { AppLanguage } from '../../core/languages';
import { injectLanguageOptions } from '../../core/language-options';

export interface ExportDialogData {
  projectId: string;
  /** Export this item; otherwise the person picks a stage. */
  itemId?: string;
  itemCode?: string;
  stages?: string[];
  /** The project's export language, if it has one (US-416). */
  projectLanguage?: AppLanguage | null;
}

/** Exports an item or a whole stage as Markdown, and lists earlier exports (US-415 to US-417). */
@Component({
  selector: 'app-export-dialog',
  imports: [LocalDatePipe, ReactiveFormsModule, MatButtonModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatSelectModule, TranslocoDirective],
  templateUrl: './export-dialog.html',
  styleUrl: './export-dialog.scss',
})
export class ExportDialog {
  protected readonly languages = injectLanguageOptions();
  protected readonly data = inject<ExportDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(ExportsApi);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    stage: this.data.stages?.[0] ?? '',
    language: '' as '' | AppLanguage,
    approvedOnly: false,
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly earlier = signal<ExportSummary[] | null>(null);

  constructor() {
    void this.loadEarlier();
  }

  protected async export() {
    const { stage, language, approvedOnly } = this.form.getRawValue();
    this.busy.set(true);
    this.error.set(null);
    try {
      const file = await this.api.create(this.data.projectId, {
        ...(this.data.itemId ? { itemId: this.data.itemId } : { stage }),
        ...(language ? { language } : {}),
        approvedOnly,
      });
      saveFile(file);
      await this.loadEarlier();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** The kept file, byte for byte as it was first made (US-417). */
  protected async again(id: string) {
    this.error.set(null);
    try {
      saveFile(await this.api.get(this.data.projectId, id));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  private async loadEarlier() {
    try {
      this.earlier.set((await this.api.list(this.data.projectId, this.data.itemId)).slice(0, 10));
    } catch {
      this.earlier.set([]);
    }
  }
}
