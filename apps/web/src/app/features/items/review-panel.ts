import { Component, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';
import { errorKey } from '../../core/projects.api';
import { ReviewsApi, type Decision, type ReviewPanelData } from '../../core/reviews.api';
import { MoveDialog, type MoveDialogData } from './move-dialog';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * The review panel of an item (Epic 3, F3.3): who is asked, step by step,
 * where each person stands, the approver's decision buttons (US-311), and
 * invited reviewers (US-313).
 */
@Component({
  selector: 'app-review-panel',
  imports: [LocalDatePipe, FormsModule, MatButtonModule, MatFormFieldModule, MatSelectModule, TranslocoDirective],
  templateUrl: './review-panel.html',
  styleUrl: './review-panel.scss',
})
export class ReviewPanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  /** Changes whenever the item moves, so the panel reloads. */
  readonly versionStatus = input.required<string>();
  readonly members = input.required<{ id: string; displayName: string }[]>();
  /** A decision changed the item's status. */
  readonly decided = output<void>();

  private readonly api = inject(ReviewsApi);
  private readonly dialog = inject(MatDialog);
  protected readonly data = signal<ReviewPanelData | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected inviteId = '';

  constructor() {
    effect(() => {
      this.versionStatus();
      void this.load(this.projectId(), this.itemId());
    });
  }

  private async load(projectId: string, itemId: string) {
    try {
      this.data.set(await this.api.panel(projectId, itemId));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected invitable() {
    const d = this.data();
    const taken = new Set(d?.reviewers.map((r) => r.userId) ?? []);
    return this.members().filter((m) => !taken.has(m.id));
  }

  protected async decide(decision: Decision) {
    const d = this.data();
    if (!d) return;
    const reason = await firstValueFrom(
      this.dialog
        .open<MoveDialog, MoveDialogData, string>(MoveDialog, { data: { move: decision, required: d.reasons[decision], maxLength: 2000 } })
        .afterClosed(),
    );
    if (reason === undefined) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const result = await this.api.decide(this.projectId(), this.itemId(), decision, reason || undefined);
      if (result.status !== 'in_review') this.decided.emit();
      await this.load(this.projectId(), this.itemId());
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async invite() {
    if (!this.inviteId) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.invite(this.projectId(), this.itemId(), this.inviteId);
      this.inviteId = '';
      await this.load(this.projectId(), this.itemId());
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
