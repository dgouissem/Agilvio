import { Component, inject } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';

export interface MoveDialogData {
  /** submit, withdraw, reopen, block or a review decision: translation keys items.moves.<move>.* */
  move: 'submit' | 'withdraw' | 'reopen' | 'block' | 'approve' | 'request_changes' | 'reject';
  /** Block needs a reason, and decisions where the company requires one; the others take an optional comment. */
  required: boolean;
  maxLength: number;
}

/** Asks for the comment kept with a status move, or the reason for Blocked. */
@Component({
  selector: 'app-move-dialog',
  imports: [ReactiveFormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      <h2 mat-dialog-title>{{ t('items.moves.' + data.move + '.title') }}</h2>
      <form [formGroup]="form" (ngSubmit)="confirm()">
        <mat-dialog-content>
          <p class="text">{{ t('items.moves.' + data.move + '.text') }}</p>
          <mat-form-field class="full">
            <mat-label>{{ t(data.required ? 'items.moves.reason' : 'items.moves.comment') }}</mat-label>
            <textarea matInput formControlName="text" rows="3" [maxlength]="data.maxLength" [required]="data.required" cdkFocusInitial></textarea>
          </mat-form-field>
        </mat-dialog-content>
        <mat-dialog-actions align="end">
          <button mat-button type="button" mat-dialog-close>{{ t('common.cancel') }}</button>
          <button mat-flat-button type="submit">{{ t('items.moves.' + data.move + '.confirm') }}</button>
        </mat-dialog-actions>
      </form>
    </ng-container>
  `,
  styles: `
    .full { width: 100%; min-width: 380px; }
    .text { margin-top: 0; }
  `,
})
export class MoveDialog {
  protected readonly data = inject<MoveDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<MoveDialog, string>);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    text: ['', this.data.required ? [Validators.required, Validators.pattern(/\S/)] : []],
  });

  protected confirm() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.ref.close(this.form.getRawValue().text.trim());
  }
}
