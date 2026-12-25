import { Component, effect, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslocoDirective } from '@jsverse/transloco';
import { CommentsApi } from '../../core/comments.api';
import { CompanyStore } from '../../core/company.store';
import { errorKey } from '../../core/projects.api';

export const NOTIFICATION_KINDS = [
  'review_requested',
  'review_reminder',
  'review_invited',
  'item_approved',
  'item_changes_requested',
  'item_rejected',
  'mention',
  'ado_edit',
  'requirement_uncovered',
  'criterion_changed',
  'tool_approval_needed',
];

/** US-316: which notifications also come by email, for the active company. In-app ones are always on. */
@Component({
  selector: 'app-notification-settings-page',
  imports: [MatButtonModule, MatSlideToggleModule, TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      <h1>{{ t('emailSettings.title') }}</h1>
      <p class="muted">{{ t('emailSettings.intro', { company: store.activeCompany()?.name ?? '' }) }}</p>
      @if (message(); as m) {
        <p [attr.role]="m.kind === 'error' ? 'alert' : 'status'" [class.error]="m.kind === 'error'">{{ t(m.key) }}</p>
      }
      @if (email(); as e) {
        <ul class="kinds">
          @for (kind of kinds; track kind) {
            <li>
              <mat-slide-toggle [checked]="e[kind]" [disabled]="saving()" (change)="toggle(kind, $event.checked)">
                {{ t('emailSettings.kinds.' + kind) }}
              </mat-slide-toggle>
            </li>
          }
        </ul>
      }
    </ng-container>
  `,
  styles: `
    .muted { color: var(--mat-sys-on-surface-variant); max-width: 640px; }
    .kinds { list-style: none; padding: 0; }
    .kinds li { margin: 12px 0; }
    .error { color: var(--mat-sys-error); }
  `,
})
export class NotificationSettingsPage {
  protected readonly store = inject(CompanyStore);
  private readonly api = inject(CommentsApi);
  protected readonly kinds = NOTIFICATION_KINDS;
  protected readonly email = signal<Record<string, boolean> | null>(null);
  protected readonly saving = signal(false);
  protected readonly message = signal<{ kind: 'saved' | 'error'; key: string } | null>(null);

  constructor() {
    effect(() => {
      if (this.store.activeTenantId()) {
        this.api.emailSettings().then(
          (r) => this.email.set(r.email),
          (e) => this.message.set({ kind: 'error', key: errorKey(e) }),
        );
      }
    });
  }

  protected async toggle(kind: string, on: boolean) {
    this.saving.set(true);
    this.message.set(null);
    try {
      this.email.set((await this.api.saveEmailSettings({ [kind]: on })).email);
      this.message.set({ kind: 'saved', key: 'emailSettings.saved' });
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.saving.set(false);
    }
  }
}
