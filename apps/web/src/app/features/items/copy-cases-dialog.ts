import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoDirective } from '@jsverse/transloco';
import { ItemsApi, type CopyableTestCases } from '../../core/items.api';

export interface CopyCasesData {
  projectId: string;
  itemId: string;
}

/**
 * Picks another test strategy of the project and returns its test cases to
 * add to this one (US-1204). The cases come without number, story or
 * criterion: they are numbered on save and linked again by the person.
 */
@Component({
  selector: 'app-copy-cases-dialog',
  imports: [MatDialogModule, MatButtonModule, MatRadioModule, TranslocoDirective],
  template: `
    <ng-container *transloco="let t; prefix: 'forms.test_strategy.copy'">
      <h2 mat-dialog-title>{{ t('title') }}</h2>
      <mat-dialog-content>
        @if (sources(); as list) {
          @if (list.length) {
            <p class="text">{{ t('intro') }}</p>
            <mat-radio-group class="list" [attr.aria-label]="t('title')" (change)="picked.set($event.value)">
              @for (s of list; track s.id) {
                <mat-radio-button [value]="s">{{ s.code }} {{ s.title }} ({{ t('cases', { count: s.cases.length }) }})</mat-radio-button>
              }
            </mat-radio-group>
          } @else {
            <p class="text">{{ t('none') }}</p>
          }
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>{{ t('cancel') }}</button>
        <button mat-flat-button type="button" [disabled]="!picked()" (click)="copy()">{{ t('copy') }}</button>
      </mat-dialog-actions>
    </ng-container>
  `,
  styles: `
    .text { margin-top: 0; max-width: 520px; }
    .list { display: flex; flex-direction: column; gap: 4px; }
  `,
})
export class CopyCasesDialog {
  private readonly data = inject<CopyCasesData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<CopyCasesDialog, Record<string, unknown>[]>);
  protected readonly sources = signal<CopyableTestCases[] | null>(null);
  protected readonly picked = signal<CopyableTestCases | null>(null);

  constructor() {
    inject(ItemsApi)
      .copyableTestCases(this.data.projectId, this.data.itemId)
      .then((list) => this.sources.set(list))
      .catch(() => this.sources.set([]));
  }

  protected copy() {
    const source = this.picked();
    if (source) this.ref.close(source.cases);
  }
}
