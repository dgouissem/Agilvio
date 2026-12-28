import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { errorKey } from '../../core/projects.api';
import { syncCodeKey, syncStepsKey } from '../../core/sync-codes';
import { TicketNumberPipe } from '../../core/ticket-number.pipe';
import { TicketsApi, type BackfillPlan, type SyncJob, type SyncStatus } from '../../core/tickets.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * US-612: the project's sync status, whatever its tool (US-1805). Failures come first, each
 * with what went wrong in plain words, how to fix it, Retry, and "Mark as
 * fixed" with a note of what was done by hand. Both are audited.
 */
@Component({
  selector: 'app-sync-page',
  imports: [LocalDatePipe, RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, TicketNumberPipe, TranslocoDirective],
  templateUrl: './sync-page.html',
  styleUrl: './sync-page.scss',
})
export class SyncPage {
  /** Route parameter. */
  readonly id = input.required<string>();
  private readonly api = inject(TicketsApi);

  protected readonly statuses: SyncStatus[] = ['failed', 'queued', 'running', 'succeeded', 'resolved'];
  protected readonly filter = signal<SyncStatus | ''>('failed');
  protected readonly jobs = signal<SyncJob[] | null>(null);
  protected readonly counts = signal<Partial<Record<SyncStatus, number>>>({});
  protected readonly fixing = signal<string | null>(null);
  protected readonly note = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly done = signal<string | null>(null);
  /** US-607: what sending the already-approved items would do. */
  protected readonly plan = signal<BackfillPlan | null>(null);
  protected readonly toSend = computed(() => {
    const c = this.plan()?.counts;
    return c ? c.create + c.update : 0;
  });

  protected readonly summary = computed(() => {
    const c = this.counts();
    return { failed: c.failed ?? 0, waiting: (c.queued ?? 0) + (c.running ?? 0), done: (c.succeeded ?? 0) + (c.resolved ?? 0) };
  });

  constructor() {
    effect(() => void this.load(this.id(), this.filter()));
  }

  protected readonly codeKey = syncCodeKey;
  protected readonly stepsKey = syncStepsKey;

  /** The service a sync talks to: the project tool, or GitHub for publishing and code search. */
  protected toolName(job: SyncJob) {
    return job.tool ? `tools.names.${job.tool}` : ['publish_github', 'publish_prompts', 'scan_code'].includes(job.kind) ? 'dashboard.connections.github' : 'tools.names.none';
  }

  protected async load(projectId = this.id(), status = this.filter()) {
    this.error.set(null);
    try {
      const res = await this.api.syncJobs(projectId, status || undefined);
      this.jobs.set(res.jobs);
      this.counts.set(res.counts);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async preview() {
    this.error.set(null);
    this.done.set(null);
    try {
      this.plan.set(await this.api.backfillPreview(this.id()));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async sendAll() {
    await this.act(() => this.api.backfill(this.id()), 'sync.backfill.queued');
    this.plan.set(null);
    this.filter.set('');
  }

  protected async retry(job: SyncJob) {
    await this.act(() => this.api.retrySync(this.id(), job.id), 'sync.retried');
  }

  protected startFix(job: SyncJob) {
    this.fixing.set(job.id);
    this.note.set('');
  }

  protected async saveFix(job: SyncJob) {
    const note = this.note().trim();
    if (note.length < 3) return;
    await this.act(() => this.api.resolveSync(this.id(), job.id, note), 'sync.resolved');
    this.fixing.set(null);
  }

  private async act(fn: () => Promise<unknown>, doneKey: string) {
    this.busy.set(true);
    this.error.set(null);
    this.done.set(null);
    try {
      await fn();
      this.done.set(doneKey);
      await this.load();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
