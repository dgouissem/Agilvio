import { Component, effect, inject, signal } from '@angular/core';
import { MatListModule } from '@angular/material/list';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { CompanyStore } from '../../core/company.store';
import { ReviewsApi, type MyReview } from '../../core/reviews.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/** What waits for my review in this company, soonest due first (US-314). */
@Component({
  selector: 'app-my-reviews',
  imports: [LocalDatePipe, MatListModule, RouterLink, TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      @if (list().length) {
        <section class="my-reviews" aria-labelledby="my-reviews-heading">
          <h2 id="my-reviews-heading">{{ t('reviews.mineTitle') }}</h2>
          <mat-nav-list>
            @for (r of list(); track r.item.id + r.kind) {
              <a mat-list-item [routerLink]="['/projects', r.item.projectId, 'items', r.item.id]">
                <span matListItemTitle>{{ r.item.code }} · {{ r.item.title }}</span>
                <span matListItemLine>
                  {{ r.item.projectName }} · {{ t('items.stages.' + r.item.stage) }} ·
                  {{ t(r.kind === 'approver' ? 'reviews.asApprover' : 'reviews.asReviewer') }}
                  @if (r.dueAt) {
                    · <span [class.overdue]="r.overdue">{{ t(r.overdue ? 'reviews.overdue' : 'reviews.dueBy', { date: (r.dueAt | date: 'mediumDate') }) }}</span>
                  }
                </span>
              </a>
            }
          </mat-nav-list>
        </section>
      }
    </ng-container>
  `,
  styles: `
    .my-reviews { margin-bottom: 24px; }
    h2 { font-size: 18px; margin: 8px 0; }
    .overdue { color: var(--mat-sys-error); font-weight: 500; }
  `,
})
export class MyReviews {
  private readonly api = inject(ReviewsApi);
  private readonly store = inject(CompanyStore);
  protected readonly list = signal<MyReview[]>([]);

  constructor() {
    effect(() => {
      if (this.store.activeTenantId()) {
        this.api.mine().then(
          (rows) => this.list.set(rows),
          () => this.list.set([]),
        );
      }
    });
  }
}
