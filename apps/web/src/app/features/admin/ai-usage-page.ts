import { Component, effect, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { AiApi, type AiReport } from '../../core/ai.api';
import { CompanyStore } from '../../core/company.store';
import { EurPipe } from '../../core/eur.pipe';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe, LocalNumberPipe } from '../../core/local-format.pipes';

/** Tenant admin: who used AI on what, month by month (US-517). */
@Component({
  selector: 'app-ai-usage-page',
  imports: [EurPipe, LocalDatePipe, LocalNumberPipe, MatButtonModule, MatFormFieldModule, MatInputModule, RouterLink, TranslocoDirective],
  templateUrl: './ai-usage-page.html',
  styleUrl: './admin.scss',
})
export class AiUsagePage {
  private readonly api = inject(AiApi);
  protected readonly store = inject(CompanyStore);
  protected readonly month = signal(new Date().toISOString().slice(0, 7));
  protected readonly report = signal<AiReport | null>(null);
  protected readonly error = signal<string | null>(null);
  private readonly transloco = inject(TranslocoService);

  constructor() {
    effect(() => {
      const month = this.month();
      this.store.activeTenantId();
      if (this.store.activeCompany()?.tenantAdmin) void this.load(month);
    });
  }

  /** Known purposes and outcomes have a label; a new one shows its code until it gets one. */
  protected label(group: 'purposes' | 'outcomes', key: string) {
    const k = `ai.${group}.${key}`;
    const text = this.transloco.translate(k);
    return text === k ? key : text;
  }

  protected setMonth(value: string) {
    if (/^\d{4}-\d{2}$/.test(value)) this.month.set(value);
  }

  private async load(month: string) {
    this.error.set(null);
    try {
      this.report.set(await this.api.report(month));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }
}
