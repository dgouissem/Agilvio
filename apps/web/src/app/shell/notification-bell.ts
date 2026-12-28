import { Component, DestroyRef, effect, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { Router, RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { CommentsApi, type AppNotification } from '../core/comments.api';
import { CompanyStore } from '../core/company.store';
import { LocalDatePipe } from '../core/local-format.pipes';

/** Checks for new notifications this often while the app is open. */
const REFRESH_MS = 60_000;

/** The header's notification list: mentions (US-216), review requests, reminders and decisions (F3.3). */
@Component({
  selector: 'app-notification-bell',
  imports: [LocalDatePipe, MatButtonModule, MatMenuModule, RouterLink, TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      <button
        mat-button
        type="button"
        class="bell"
        [matMenuTriggerFor]="menu"
        (menuOpened)="refresh()"
      >
        <!-- The name read out is the visible text, plus "unread" (WCAG 2.5.3). -->
        {{ t('notifications.title') }}
        @if (unread()) {
          <span class="badge">{{ unread() }}</span><span class="sr"> {{ t('notifications.unread') }}</span>
        }
      </button>
      <mat-menu #menu="matMenu" class="notifications-menu" xPosition="before">
        <div class="menu-head" (click)="$event.stopPropagation()" (keydown)="$event.stopPropagation()">
          <strong>{{ t('notifications.title') }}</strong>
          @if (unread()) {
            <button mat-button type="button" (click)="readAll()">{{ t('notifications.readAll') }}</button>
          }
        </div>
        @for (n of list(); track n.id) {
          <button mat-menu-item type="button" class="entry" [class.unread]="!n.readAt" (click)="open(n)">
            <span class="line">{{ t('notifications.' + n.kind, { name: n.actorName ?? t('items.history.someone'), code: n.item?.code ?? '', tool: t('tools.names.' + (n.tool ?? 'none')) }) }}</span>
            @if (n.excerpt) {
              <span class="excerpt">{{ n.excerpt }}</span>
            }
            <span class="when">{{ n.createdAt | date: 'short' }}</span>
          </button>
        } @empty {
          <p class="none">{{ t('notifications.none') }}</p>
        }
        <a mat-menu-item routerLink="/notification-settings" class="settings-link">{{ t('notifications.settingsLink') }}</a>
      </mat-menu>
    </ng-container>
  `,
  styles: `
    .badge { display: inline-block; min-width: 18px; margin-inline-start: 6px; padding: 0 5px; border-radius: 9px; background: var(--mat-sys-error); color: var(--mat-sys-on-error); font-size: 12px; line-height: 18px; text-align: center; }
    .menu-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 16px; }
    .entry { height: auto; min-height: 48px; padding-top: 8px; padding-bottom: 8px; white-space: normal; }
    .entry.unread .line { font-weight: 600; }
    .line, .excerpt, .when { display: block; line-height: 1.4; }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .excerpt { font-size: 13px; color: var(--mat-sys-on-surface-variant); }
    .when { font-size: 12px; color: var(--mat-sys-on-surface-variant); }
    .settings-link { border-top: 1px solid var(--mat-sys-outline-variant); font-size: 13px; }
    .none { padding: 8px 16px; margin: 0; color: var(--mat-sys-on-surface-variant); }
  `,
})
export class NotificationBell {
  private readonly api = inject(CommentsApi);
  private readonly store = inject(CompanyStore);
  private readonly router = inject(Router);
  protected readonly list = signal<AppNotification[]>([]);
  protected readonly unread = signal(0);

  constructor() {
    effect(() => {
      // Each company has its own notifications.
      if (this.store.activeTenantId()) void this.refresh();
    });
    const timer = setInterval(() => void this.refresh(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async refresh() {
    if (!this.store.activeTenantId()) return;
    try {
      const result = await this.api.notifications();
      this.list.set(result.notifications);
      this.unread.set(result.unread);
    } catch {
      // Keep the last list; the next refresh tries again.
    }
  }

  protected async open(n: AppNotification) {
    if (!n.readAt) await this.api.markRead(n.id).catch(() => undefined);
    void this.refresh();
    if (n.item) {
      await this.router.navigate(['/projects', n.item.projectId, 'items', n.item.id], { queryParams: { comment: n.commentId } });
    } else if (n.kind === 'tool_approval_needed') {
      await this.router.navigate(['/settings']);
    }
  }

  protected async readAll() {
    await this.api.markAllRead().catch(() => undefined);
    void this.refresh();
  }
}
