import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { MatTableModule } from '@angular/material/table';
import { TranslocoDirective } from '@jsverse/transloco';
import { CompanyStore } from '../../core/company.store';
import { errorKey } from '../../core/projects.api';
import { InviteDialog } from './invite-dialog';
import { PeopleApi, type CompanyMember } from './people.api';

/** Tenant admin: the company's people, invitations and deactivation (US-106). */
@Component({
  selector: 'app-people-page',
  imports: [MatButtonModule, MatChipsModule, MatTableModule, TranslocoDirective],
  templateUrl: './people-page.html',
  styleUrl: './admin.scss',
})
export class PeoplePage {
  private readonly api = inject(PeopleApi);
  private readonly dialog = inject(MatDialog);
  protected readonly store = inject(CompanyStore);

  protected readonly columns = ['person', 'status', 'actions'];
  protected readonly people = signal<CompanyMember[]>([]);
  protected readonly message = signal<{ kind: 'done' | 'error'; key: string } | null>(null);

  constructor() {
    void this.load();
  }

  protected async load() {
    try {
      this.people.set(await this.api.list());
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    }
  }

  protected invite() {
    this.dialog
      .open(InviteDialog, { width: '520px', maxWidth: '95vw' })
      .afterClosed()
      .subscribe(async (sent) => {
        if (!sent) return;
        this.message.set({ kind: 'done', key: 'people.invite.sent' });
        await this.load();
      });
  }

  protected async run(action: () => Promise<unknown>, doneKey: string) {
    this.message.set(null);
    try {
      await action();
      this.message.set({ kind: 'done', key: doneKey });
      await this.load();
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    }
  }

  protected resend(p: CompanyMember) {
    return this.run(() => this.api.resend(p.id), 'people.resent');
  }

  protected deactivate(p: CompanyMember) {
    return this.run(() => this.api.setStatus(p.id, 'deactivated'), 'people.deactivated');
  }

  protected reactivate(p: CompanyMember) {
    return this.run(() => this.api.setStatus(p.id, 'active'), 'people.reactivated');
  }
}
