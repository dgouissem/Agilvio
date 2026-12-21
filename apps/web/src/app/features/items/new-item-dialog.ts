import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';
import { ItemsApi } from '../../core/items.api';
import type { ItemSummary } from '../../core/items.models';
import { errorKey } from '../../core/projects.api';

export interface NewItemData {
  projectId: string;
  stage: string;
  /** Start from this item (US-406): its link is filled in. */
  parentId?: string;
}

/** A new item needs only a title; the form is filled afterwards (US-207). */
@Component({
  selector: 'app-new-item-dialog',
  imports: [ReactiveFormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      <h2 mat-dialog-title>{{ t('items.newStage.' + data.stage) }}</h2>
      <form [formGroup]="form" (ngSubmit)="create()">
        <mat-dialog-content>
          <mat-form-field class="full">
            <mat-label>{{ t('items.titleField') }}</mat-label>
            <input matInput formControlName="title" required maxlength="120" cdkFocusInitial />
            <mat-hint>{{ t('items.titleHint') }}</mat-hint>
          </mat-form-field>
          @if (error(); as key) {
            <p role="alert" class="error">{{ t(key) }}</p>
          }
        </mat-dialog-content>
        <mat-dialog-actions align="end">
          <button mat-button type="button" mat-dialog-close>{{ t('common.cancel') }}</button>
          <button mat-flat-button type="submit" [disabled]="saving()">{{ t('items.create') }}</button>
        </mat-dialog-actions>
      </form>
    </ng-container>
  `,
  styles: `
    .full { width: 100%; min-width: 360px; }
    .error { color: var(--mat-sys-error); }
  `,
})
export class NewItemDialog {
  private readonly api = inject(ItemsApi);
  protected readonly data = inject<NewItemData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<NewItemDialog, ItemSummary>);
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    title: ['', [Validators.required, Validators.maxLength(120)]],
  });

  protected async create() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      this.ref.close(await this.api.create(this.data.projectId, {
          stage: this.data.stage,
          title: this.form.getRawValue().title,
          ...(this.data.parentId ? { parentId: this.data.parentId } : {}),
        }));
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.saving.set(false);
    }
  }
}
