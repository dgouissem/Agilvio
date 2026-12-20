import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import type { CompanyPerson, ProjectSummary } from '../../core/api.models';
import { errorKey, ProjectsApi } from '../../core/projects.api';

/** Tenant admin: create a project and name its project admin (US-108). */
@Component({
  selector: 'app-new-project-dialog',
  imports: [ReactiveFormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './new-project-dialog.html',
})
export class NewProjectDialog {
  private readonly api = inject(ProjectsApi);
  private readonly ref = inject(MatDialogRef<NewProjectDialog, ProjectSummary>);

  protected readonly people = signal<CompanyPerson[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    name: ['', [Validators.required, Validators.maxLength(200)]],
    key: ['', [Validators.required, Validators.pattern(/^[A-Z][A-Z0-9]{1,9}$/)]],
    projectAdminUserId: ['', Validators.required],
  });

  constructor() {
    this.api.companyPeople().then((p) => this.people.set(p), (e) => this.error.set(errorKey(e)));
  }

  protected upperKey() {
    const control = this.form.controls.key;
    control.setValue(control.value.toUpperCase(), { emitEvent: false });
  }

  protected async save() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      this.ref.close(await this.api.create(this.form.getRawValue()));
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.saving.set(false);
    }
  }
}
