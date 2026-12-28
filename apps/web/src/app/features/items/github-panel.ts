import { Component, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoDirective } from '@jsverse/transloco';
import { GitHubApi, type ItemGitHub } from '../../core/github.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * The item's file on GitHub (US-706): where the approved version is, its
 * pull request, and the last publish, with a retry for project admins when
 * it failed (as on the sync status page, US-612).
 */
@Component({
  selector: 'app-github-panel',
  imports: [LocalDatePipe, MatButtonModule, TranslocoDirective],
  templateUrl: './github-panel.html',
  styleUrl: './ticket-panel.scss',
})
export class GitHubPanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  /** Changes when the item does (an approval queues a publish). */
  readonly refresh = input<unknown>(null);

  private readonly api = inject(GitHubApi);
  protected readonly state = signal<ItemGitHub | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      this.refresh();
      void this.load(this.projectId(), this.itemId());
    });
  }

  private async load(projectId: string, itemId: string) {
    try {
      this.state.set(await this.api.forItem(projectId, itemId));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async retry() {
    const job = this.state()?.job;
    if (!job) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.retry(this.projectId(), job.id);
      await this.load(this.projectId(), this.itemId());
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
