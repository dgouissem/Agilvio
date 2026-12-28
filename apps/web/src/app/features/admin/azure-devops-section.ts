import { Component, inject, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoDirective } from '@jsverse/transloco';
import { AzureDevOpsApi, type AdoConnection, type AuthMethod } from '../../core/azure-devops.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * Tenant admin: the company's Azure DevOps organisation (US-601). The
 * secret goes to the company's key vault and is never shown again.
 */
@Component({
  selector: 'app-azure-devops-section',
  imports: [LocalDatePipe, MatButtonModule, MatFormFieldModule, MatInputModule, MatRadioModule, TranslocoDirective],
  templateUrl: './azure-devops-section.html',
  styleUrl: './admin.scss',
})
export class AzureDevOpsSection {
  private readonly api = inject(AzureDevOpsApi);
  /** The connection was saved, tested or switched off. */
  readonly changed = output<void>();
  protected readonly connection = signal<AdoConnection | null>(null);
  protected readonly loaded = signal(false);
  protected readonly organizationUrl = signal('');
  protected readonly authMethod = signal<AuthMethod>('service_principal');
  protected readonly entraTenantId = signal('');
  protected readonly clientId = signal('');
  protected readonly secret = signal('');
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'ok' | 'error'; key: string; params?: Record<string, unknown> } | null>(null);
  protected readonly testResult = signal<{ ok: boolean; code: string | null; projects: number } | null>(null);

  constructor() {
    void this.api.connection().then(
      (r) => {
        this.show(r.connection);
        this.loaded.set(true);
      },
      (e) => this.message.set({ kind: 'error', key: errorKey(e) }),
    );
  }

  protected async save() {
    await this.run(async () => {
      const method = this.authMethod();
      const saved = await this.api.connect({
        organizationUrl: this.organizationUrl().trim(),
        authMethod: method,
        ...(method === 'service_principal' ? { entraTenantId: this.entraTenantId().trim(), clientId: this.clientId().trim() } : {}),
        ...(this.secret().trim() ? { secret: this.secret().trim() } : {}),
      });
      this.show(saved);
      this.message.set({ kind: 'ok', key: 'ado.connection.saved' });
    });
  }

  protected async test() {
    await this.run(async () => {
      const r = await this.api.test();
      this.testResult.set(r);
      this.show((await this.api.connection()).connection);
    });
  }

  protected async disconnect() {
    await this.run(async () => {
      this.show(await this.api.disconnect());
      this.message.set({ kind: 'ok', key: 'ado.connection.disconnected' });
    });
  }

  private async run(fn: () => Promise<void>) {
    this.busy.set(true);
    this.message.set(null);
    this.testResult.set(null);
    try {
      await fn();
      this.changed.emit();
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }

  private show(c: AdoConnection | null) {
    this.connection.set(c);
    this.secret.set('');
    if (!c) return;
    this.organizationUrl.set(c.organizationUrl);
    this.authMethod.set(c.authMethod);
    this.entraTenantId.set(c.entraTenantId ?? '');
    this.clientId.set(c.clientId ?? '');
  }
}
