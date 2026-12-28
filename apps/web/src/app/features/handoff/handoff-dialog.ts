import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { saveFile } from '../../core/exports.api';
import { HandoffApi, type HandoffState, type HandoffSummary } from '../../core/handoff.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';
import { INTERFACE_LANGUAGES, type AppLanguage } from '../../core/languages';
import { injectLanguageOptions } from '../../core/language-options';

export interface HandoffDialogData {
  projectId: string;
  itemId: string;
  itemCode: string;
  /** The item's own language, the package's default. */
  contentLanguage: AppLanguage;
}

/** The item's own language when the package's fixed words exist in it, else the reader's. */
function documentLanguage(own: AppLanguage): AppLanguage {
  return INTERFACE_LANGUAGES.includes(own) ? own : (inject(TranslocoService).getActiveLang() as AppLanguage);
}

/**
 * Agent hand-off (F5.6): download the Markdown package of the approved
 * version (US-520), or put it on a new branch (prepare, decision Q6). Each mode shows only to the roles the company chose
 * (US-521); a person always starts any agent themselves.
 */
@Component({
  selector: 'app-handoff-dialog',
  imports: [LocalDatePipe, MatButtonModule, MatDialogModule, MatFormFieldModule, MatSelectModule, TranslocoDirective],
  templateUrl: './handoff-dialog.html',
  styleUrl: '../exports/export-dialog.scss',
})
export class HandoffDialog {
  protected readonly languages = injectLanguageOptions();
  protected readonly data = inject<HandoffDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(HandoffApi);

  protected readonly state = signal<HandoffState | null>(null);
  protected readonly language = signal<AppLanguage>(documentLanguage(this.data.contentLanguage));
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly prepared = signal<HandoffSummary['target'] | null>(null);

  constructor() {
    void this.load();
  }

  protected async download() {
    this.busy.set(true);
    this.error.set(null);
    try {
      saveFile(await this.api.create(this.data.projectId, this.data.itemId, { mode: 'export', language: this.language() }));
      await this.load();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** Decision Q6: the package on a new branch of the project's repository. */
  protected async prepare() {
    this.busy.set(true);
    this.error.set(null);
    try {
      const made = await this.api.create(this.data.projectId, this.data.itemId, { mode: 'prepare', language: this.language() });
      this.prepared.set(made.target ?? null);
      await this.load();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async again(id: string) {
    this.error.set(null);
    try {
      saveFile(await this.api.get(this.data.projectId, this.data.itemId, id));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  private async load() {
    try {
      this.state.set(await this.api.state(this.data.projectId, this.data.itemId));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }
}
