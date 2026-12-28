import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { errorKey } from '../../core/projects.api';
import { TicketNumberPipe } from '../../core/ticket-number.pipe';
import { WorkApi, type Dashboard } from '../../core/work.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * Where the project stands (US-408): the 12-stage navigator (US-409),
 * blocked items with their reasons, overdue reviews and recent changes.
 * Every number is counted from the items.
 */
@Component({
  selector: 'app-project-dashboard',
  imports: [LocalDatePipe, RouterLink, TicketNumberPipe, TranslocoDirective],
  templateUrl: './project-dashboard.html',
  styleUrl: './project-dashboard.scss',
})
export class ProjectDashboard {
  /** Board states, most items first. */
  protected boardEntries(states: Record<string, number>) {
    return Object.entries(states).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  readonly projectId = input.required<string>();
  /** Changes when the item list changes, so the dashboard reloads. */
  readonly refresh = input<unknown>(null);

  private readonly api = inject(WorkApi);
  protected readonly data = signal<Dashboard | null>(null);
  protected readonly error = signal<string | null>(null);
  /** US-1807: the project's tool, as people know it. */
  protected readonly toolName = computed(() => `tools.names.${this.data()?.connections?.projectTool?.tool ?? 'none'}`);

  constructor() {
    effect(() => {
      this.refresh();
      void this.load(this.projectId());
    });
  }

  private async load(projectId: string) {
    try {
      this.data.set(await this.api.dashboard(projectId));
      this.error.set(null);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  /** In progress: written or reviewed, not yet decided. */
  protected open(s: { byStatus: Record<string, number> }) {
    return (s.byStatus['draft'] ?? 0) + (s.byStatus['in_review'] ?? 0) + (s.byStatus['changes_requested'] ?? 0);
  }
}
