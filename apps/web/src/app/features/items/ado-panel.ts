import { Component, computed, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';
import { AzureDevOpsApi, type ItemAdo } from '../../core/azure-devops.api';
import { ItemsApi } from '../../core/items.api';
import { errorKey } from '../../core/projects.api';

/**
 * The item in Azure DevOps (F6.3): what the board says (US-608), an edit
 * made there to approved content waiting for the owner (US-609), and
 * linking an existing work item for project admins (US-610).
 */
@Component({
  selector: 'app-ado-panel',
  imports: [DatePipe, MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  templateUrl: './ado-panel.html',
  styleUrl: './ado-panel.scss',
})
export class AdoPanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  readonly ado = input.required<ItemAdo>();
  readonly isOwner = input(false);
  readonly canAdminister = input(false);
  /** The latest version is approved: applying an edit reopens it first. */
  readonly approved = input(false);
  /** Something changed: the item page loads again. */
  readonly changed = output<void>();

  private readonly api = inject(AzureDevOpsApi);
  private readonly items = inject(ItemsApi);

  protected readonly workItemId = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly fieldKeys = computed(() => Object.keys(this.ado().proposal?.fields ?? {}) as (keyof NonNullable<ItemAdo['proposal']>['fields'])[]);

  /** When the board was last read for these tasks. */
  protected lastRead(tasks: { readAt: string | null }[]) {
    return tasks.map((t) => t.readAt).filter((r): r is string => !!r).sort().at(-1) ?? null;
  }

  protected value(v: unknown) {
    return v === null || v === undefined || v === '' ? '—' : String(v);
  }

  protected async link() {
    const id = Number(this.workItemId());
    if (!Number.isInteger(id) || id < 1) return;
    await this.run(() => this.api.linkWorkItem(this.projectId(), this.itemId(), id));
  }

  protected async apply() {
    const proposal = this.ado().proposal;
    if (!proposal) return;
    await this.run(async () => {
      if (this.approved()) await this.items.reopen(this.projectId(), this.itemId());
      await this.api.decideProposal(this.projectId(), this.itemId(), proposal.id, 'apply');
    });
  }

  protected async keep() {
    const proposal = this.ado().proposal;
    if (proposal) await this.run(() => this.api.decideProposal(this.projectId(), this.itemId(), proposal.id, 'keep_approved'));
  }

  private async run(fn: () => Promise<unknown>) {
    this.busy.set(true);
    this.error.set(null);
    try {
      await fn();
      this.workItemId.set('');
      this.changed.emit();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
