import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslocoDirective } from '@jsverse/transloco';
import { injectLanguageOptions } from '../../core/language-options';
import { CompanyStore } from '../../core/company.store';
import { errorKey } from '../../core/projects.api';
import { PeopleApi } from './people.api';
import type { AppLanguage } from '../../core/languages';

/** Tenant admin: invite a colleague by email (US-106). */
@Component({
  selector: 'app-invite-dialog',
  imports: [ReactiveFormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatSlideToggleModule, TranslocoDirective],
  templateUrl: './invite-dialog.html',
  styleUrl: './admin.scss',
})
export class InviteDialog {
  private readonly api = inject(PeopleApi);
  private readonly ref = inject(MatDialogRef<InviteDialog, boolean>);
  protected readonly languages = injectLanguageOptions();
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    displayName: ['', [Validators.required, Validators.maxLength(200)]],
    language: [inject(CompanyStore).activeCompany()?.settings?.defaultLanguage ?? ('en' as AppLanguage)],
    tenantAdmin: [false],
  });

  protected async send() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.api.invite(this.form.getRawValue());
      this.ref.close(true);
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.saving.set(false);
    }
  }
}
