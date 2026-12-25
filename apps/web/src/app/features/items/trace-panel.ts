import { NgTemplateOutlet } from '@angular/common';
import { Component, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { ItemsApi } from '../../core/items.api';
import type { ItemSummary } from '../../core/items.models';
import { errorKey } from '../../core/projects.api';
import { TicketNumberPipe } from '../../core/ticket-number.pipe';
import { TraceApi, type LinkType, type Trace } from '../../core/trace.api';

/**
 * Traceability of an item (F4.3): where it came from and what came of it
 * (US-412), requirements no story covers yet (US-413), and other links
 * between items (US-414).
 */
@Component({
  selector: 'app-trace-panel',
  imports: [FormsModule, MatButtonModule, MatFormFieldModule, MatSelectModule, NgTemplateOutlet, RouterLink, TicketNumberPipe, TranslocoDirective],
  templateUrl: './trace-panel.html',
  styleUrl: './trace-panel.scss',
})
export class TracePanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  /** Changes when the item's links are saved, so the panel reloads. */
  readonly refresh = input<string>('');

  private readonly api = inject(TraceApi);
  private readonly itemsApi = inject(ItemsApi);
  protected readonly types: LinkType[] = ['relates_to', 'depends_on', 'duplicates', 'replaces'];
  protected readonly data = signal<Trace | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  /** Items of the project to link to, while adding a link. */
  protected readonly candidates = signal<ItemSummary[] | null>(null);
  protected linkTo = '';
  protected linkType: LinkType = 'relates_to';

  constructor() {
    effect(() => {
      this.refresh();
      void this.load(this.projectId(), this.itemId());
    });
  }

  private async load(projectId = this.projectId(), itemId = this.itemId()) {
    try {
      this.data.set(await this.api.get(projectId, itemId));
      this.error.set(null);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async startLink() {
    this.linkTo = '';
    this.linkType = 'relates_to';
    try {
      const all = await this.itemsApi.list(this.projectId());
      this.candidates.set(all.filter((i) => i.id !== this.itemId()).sort((a, b) => a.code.localeCompare(b.code)));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async addLink() {
    if (!this.linkTo) return;
    await this.run(async () => {
      await this.api.link(this.projectId(), this.itemId(), this.linkTo, this.linkType);
      this.candidates.set(null);
    });
  }

  protected async removeLink(linkId: string) {
    await this.run(() => this.api.unlink(this.projectId(), this.itemId(), linkId));
  }

  private async run(call: () => Promise<unknown>) {
    this.busy.set(true);
    this.error.set(null);
    try {
      await call();
      await this.load();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
