import { DatePipe } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { AiApi, type AiStatus } from '../../core/ai.api';
import { CompanyStore } from '../../core/company.store';
import { errorKey } from '../../core/projects.api';

/** Tenant admin: switch AI help on or off after reading the provider's data terms (US-503). */
@Component({
  selector: 'app-ai-section',
  imports: [DatePipe, MatButtonModule, MatCheckboxModule, TranslocoDirective],
  templateUrl: './ai-section.html',
  styleUrl: './admin.scss',
})
export class AiSection implements OnInit {
  private readonly api = inject(AiApi);
  private readonly store = inject(CompanyStore);
  protected readonly lang = toSignal(inject(TranslocoService).langChanges$, { initialValue: 'en' });
  protected readonly status = signal<AiStatus | null>(null);
  protected readonly termsRead = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'ok' | 'error'; key: string } | null>(null);

  async ngOnInit() {
    try {
      this.status.set(await this.api.status());
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    }
  }

  protected switchOn() {
    const s = this.status();
    if (!s?.provider || !this.termsRead()) return;
    return this.save(true, s.provider.dataTermsVersion);
  }

  protected switchOff() {
    return this.save(false);
  }

  protected async test() {
    this.busy.set(true);
    this.message.set(null);
    try {
      const r = await this.api.test();
      this.message.set({ kind: r.ok ? 'ok' : 'error', key: r.ok ? 'ai.testOk' : 'ai.testEmpty' });
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }

  private async save(enabled: boolean, termsVersion?: string) {
    this.busy.set(true);
    this.message.set(null);
    try {
      const s = await this.api.setCompany(enabled, termsVersion);
      this.status.set(s);
      this.termsRead.set(false);
      this.store.patchSettings({ aiEnabled: s.enabled });
      this.message.set({ kind: 'ok', key: enabled ? 'ai.switchedOn' : 'ai.switchedOff' });
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }
}
