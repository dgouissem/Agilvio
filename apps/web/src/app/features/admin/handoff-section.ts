import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { HandoffApi, type HandoffMode, type HandoffRoles } from '../../core/handoff.api';
import { errorKey } from '../../core/projects.api';
import { PROJECT_ROLES } from '../../core/api.models';

/**
 * Tenant admin: which project roles may use each agent hand-off mode
 * (US-521). Modes are separate rights: preparing work never means
 * publishing, merging or deploying it.
 */
@Component({
  selector: 'app-handoff-section',
  imports: [MatButtonModule, MatFormFieldModule, MatSelectModule, TranslocoDirective],
  templateUrl: './handoff-section.html',
  styleUrl: './admin.scss',
})
export class HandoffSection {
  private readonly api = inject(HandoffApi);
  protected readonly modes: HandoffMode[] = ['export', 'prepare'];
  protected readonly allRoles = PROJECT_ROLES;
  protected readonly roles = signal<HandoffRoles | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'ok' | 'error'; key: string } | null>(null);

  constructor() {
    void this.api.roles().then(
      (r) => this.roles.set(r),
      (e) => this.message.set({ kind: 'error', key: errorKey(e) }),
    );
  }

  protected set(mode: HandoffMode, value: string[]) {
    this.roles.update((r) => (r ? { ...r, [mode]: value } : r));
    this.message.set(null);
  }

  protected async save() {
    const roles = this.roles();
    if (!roles) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.roles.set(await this.api.setRoles(roles));
      this.message.set({ kind: 'ok', key: 'handoff.settings.saved' });
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }
}
