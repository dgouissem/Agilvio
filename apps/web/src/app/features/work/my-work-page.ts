import { Component, computed, effect, inject, signal } from '@angular/core';
import { MatListModule } from '@angular/material/list';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { CompanyStore } from '../../core/company.store';
import { errorKey } from '../../core/projects.api';
import { WorkApi, type WorkEntry } from '../../core/work.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * My work (US-410): my drafts and items sent back to me, reviews waiting
 * for me and unread mentions, in one list sorted by due date.
 */
@Component({
  selector: 'app-my-work-page',
  imports: [LocalDatePipe, MatListModule, RouterLink, TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      <h1>{{ t('work.title') }}</h1>
      <p class="intro">{{ t('work.intro') }}</p>
      @if (error(); as key) {
        <p role="alert" class="error">{{ t(key) }}</p>
      } @else if (entries(); as list) {
        @if (list.length === 0) {
          <p>{{ t('work.none') }}</p>
        } @else {
          <p class="counts">{{ t('work.counts', counts()) }}</p>
          <mat-nav-list>
            @for (w of list; track w.type + w.item.id + $index) {
              <a mat-list-item [routerLink]="['/projects', w.item.projectId, 'items', w.item.id]" [queryParams]="w.commentId ? { comment: w.commentId } : {}">
                <span matListItemTitle><span class="type type-{{ w.type }}">{{ t('work.types.' + w.type) }}</span> {{ w.item.code }} · {{ w.item.title }}</span>
                <span matListItemLine>
                  {{ w.item.projectName }} · {{ t('items.stages.' + w.item.stage) }} · {{ t('items.statuses.' + w.item.status) }}
                  @if (w.type === 'mention' && w.actorName) { · {{ t('work.mentionedBy', { name: w.actorName }) }} }
                  @if (w.dueAt) {
                    · <span [class.overdue]="w.overdue">{{ t(w.overdue ? 'work.overdue' : 'work.dueBy', { date: (w.dueAt | date: 'mediumDate') }) }}</span>
                  }
                </span>
              </a>
            }
          </mat-nav-list>
        }
      }
    </ng-container>
  `,
  styles: `
    .intro, .counts { color: var(--mat-sys-on-surface-variant); }
    .type { font-size: 12px; padding: 0 8px; margin-inline-end: 4px; border-radius: 12px; background: var(--mat-sys-secondary-container); }
    .type-approve, .type-rework { background: var(--mat-sys-primary-container); }
    .overdue { color: var(--mat-sys-error); font-weight: 500; }
    .error { color: var(--mat-sys-error); }
  `,
})
export class MyWorkPage {
  private readonly api = inject(WorkApi);
  private readonly store = inject(CompanyStore);
  protected readonly entries = signal<WorkEntry[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly counts = computed(() => {
    const list = this.entries() ?? [];
    return {
      reviews: list.filter((w) => w.type === 'approve' || w.type === 'review').length,
      drafts: list.filter((w) => w.type === 'draft' || w.type === 'rework').length,
      mentions: list.filter((w) => w.type === 'mention').length,
    };
  });

  constructor() {
    effect(() => {
      if (!this.store.activeTenantId()) return;
      this.api.myWork().then(
        (list) => {
          this.entries.set(list);
          this.error.set(null);
        },
        (e) => this.error.set(errorKey(e)),
      );
    });
  }
}
