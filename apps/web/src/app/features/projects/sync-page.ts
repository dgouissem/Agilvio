import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { AzureDevOpsApi, type BackfillPlan, type SyncJob, type SyncStatus } from '../../core/azure-devops.api';
import { errorKey } from '../../core/projects.api';

/** Codes with their own plain explanation and fix steps; others use "other". */
const KNOWN_CODES = new Set([
  'ADO_SIGN_IN_FAILED',
  'ADO_NO_ACCESS',
  'ADO_NOT_FOUND',
  'ADO_UNREACHABLE',
  'ADO_ERROR',
  'ADO_REJECTED',
  'NOT_CONNECTED',
  'SECRET_MISSING',
  'SECRET_STORE_NOT_CONFIGURED',
  'NOT_MAPPED',
  'MAPPING_INVALID',
  'NO_HANDLER',
  'INTERNAL',
  'PARENT_NOT_SENT',
  'NO_ITEM',
]);

/**
 * US-612: the project's Azure DevOps sync status. Failures come first, each
 * with what went wrong in plain words, how to fix it, Retry, and "Mark as
 * fixed" with a note of what was done by hand. Both are audited.
 */
@Component({
  selector: 'app-sync-page',
  imports: [DatePipe, RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './sync-page.html',
  styleUrl: './sync-page.scss',
})
export class SyncPage {
  /** Route parameter. */
  readonly id = input.required<string>();
  private readonly api = inject(AzureDevOpsApi);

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

  protected codeKey(code: string | null) {
    return code && KNOWN_CODES.has(code) ? code : 'other';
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
