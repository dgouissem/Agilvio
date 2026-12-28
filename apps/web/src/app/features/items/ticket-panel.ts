import { Component, computed, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';
import { TicketNumberPipe } from '../../core/ticket-number.pipe';
import { TicketsApi, type ItemTicket } from '../../core/tickets.api';
import { ItemsApi } from '../../core/items.api';
import { errorKey } from '../../core/projects.api';
import { syncCodeKey } from '../../core/sync-codes';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * The item in the project's tool (F6.3, US-1807): what the board says (US-608), an edit
 * made there to approved content waiting for the owner (US-609), and
 * linking an existing ticket for project admins (US-610).
 */
@Component({
  selector: 'app-ticket-panel',
  imports: [LocalDatePipe, MatButtonModule, MatFormFieldModule, MatInputModule, TicketNumberPipe, TranslocoDirective],
  templateUrl: './ticket-panel.html',
  styleUrl: './ticket-panel.scss',
})
export class TicketPanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  readonly ticket = input.required<ItemTicket>();
  readonly isOwner = input(false);
  readonly canAdminister = input(false);
  /** The latest version is approved: applying an edit reopens it first. */
  readonly approved = input(false);
  /** Something changed: the item page loads again. */
  readonly changed = output<void>();

  private readonly api = inject(TicketsApi);
  private readonly items = inject(ItemsApi);

  protected readonly ticketId = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly fieldKeys = computed(() => Object.keys(this.ticket().proposal?.fields ?? {}) as (keyof NonNullable<ItemTicket['proposal']>['fields'])[]);

  protected readonly toolName = computed(() => `tools.names.${this.ticket().reference?.system ?? this.ticket().tool ?? 'none'}`);
  protected readonly codeKey = syncCodeKey;

  /** When the board was last read for these tasks. */
  protected lastRead(tasks: { readAt: string | null }[]) {
    return tasks.map((t) => t.readAt).filter((r): r is string => !!r).sort().at(-1) ?? null;
  }

  protected value(v: unknown) {
    return v === null || v === undefined || v === '' ? '—' : String(v);
  }

  protected async link() {
    const id = this.ticketId().trim().replace(/^#/, '');
    if (id) await this.run(() => this.api.link(this.projectId(), this.itemId(), id));
  }

  protected async apply() {
    const proposal = this.ticket().proposal;
    if (!proposal) return;
    await this.run(async () => {
      if (this.approved()) await this.items.reopen(this.projectId(), this.itemId());
      await this.api.decideProposal(this.projectId(), this.itemId(), proposal.id, 'apply');
    });
  }

  protected async keep() {
    const proposal = this.ticket().proposal;
    if (proposal) await this.run(() => this.api.decideProposal(this.projectId(), this.itemId(), proposal.id, 'keep_approved'));
  }

  private async run(fn: () => Promise<unknown>) {
    this.busy.set(true);
    this.error.set(null);
    try {
      await fn();
      this.ticketId.set('');
      this.changed.emit();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
