import { Location } from '@angular/common';
import { Component, inject, output, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { JiraApi, type JiraConnection, type JiraState } from '../../core/jira.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * Tenant admin: the company's Jira Cloud site (US-1901, US-1902). The
 * approval happens on Atlassian's page, which comes back here with a code
 * that only the admin who started it can use.
 */
@Component({
  selector: 'app-jira-section',
  imports: [LocalDatePipe, MatButtonModule, MatFormFieldModule, MatSelectModule, TranslocoDirective],
  templateUrl: './jira-section.html',
  styleUrl: './admin.scss',
})
export class JiraSection {
  private readonly api = inject(JiraApi);
  /** The connection changed: the list of tools above shows its state. */
  readonly changed = output<void>();
  protected readonly configured = signal(true);
  protected readonly connection = signal<JiraConnection | null>(null);
  /** US-1911: what the company's calls to Jira add up to. */
  protected readonly usage = signal<JiraState['usage'] | null>(null);
  protected readonly siteId = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly finishing = signal(false);
  protected readonly message = signal<{ kind: 'ok' | 'error'; key: string; params?: Record<string, unknown> } | null>(null);

  constructor() {
    const query = inject(ActivatedRoute).snapshot.queryParamMap;
    const [code, state, failed] = ['jira_grant', 'jira_proof', 'jira_error'].map((k) => query.get(k));
    // The code works once: a reload must not send it again.
    if (code || failed) inject(Location).replaceState('/settings');
    if (failed && /^JIRA_[A-Z_]{3,60}$/.test(failed)) this.message.set({ kind: 'error', key: `errors.${failed}` });
    void this.start(code, state);
  }

  private async start(code?: string | null, state?: string | null) {
    if (code && state) {
      this.finishing.set(true);
      await this.run(async () => {
        this.show(await this.api.finish(code, state));
        if (this.connection()?.site) this.message.set({ kind: 'ok', key: 'jira.connection.connected' });
      });
      this.finishing.set(false);
      if (this.connection()) return;
    }
    try {
      this.show(await this.api.connection(), false);
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    }
  }

  protected async connect() {
    await this.run(async () => window.location.assign((await this.api.authorize()).url));
  }

  protected async chooseSite() {
    const id = this.siteId();
    if (!id) return;
    await this.run(async () => {
      this.show(await this.api.chooseSite(id));
      this.message.set({ kind: 'ok', key: 'jira.connection.siteSaved' });
    });
  }

  protected async test() {
    await this.run(async () => {
      const r = await this.api.test();
      this.show(await this.api.connection());
      this.message.set(r.ok ? { kind: 'ok', key: 'jira.connection.testOk', params: { count: r.projects } } : { kind: 'error', key: `errors.${r.code}` });
    });
  }

  protected async disconnect() {
    await this.run(async () => {
      this.show(await this.api.disconnect());
      this.message.set({ kind: 'ok', key: 'jira.connection.disconnected' });
    });
  }

  private show(state: JiraState, changed = true) {
    this.configured.set(state.configured);
    this.connection.set(state.connection);
    if (state.usage) this.usage.set(state.usage);
    this.siteId.set(state.connection?.site?.id ?? null);
    if (changed) this.changed.emit();
  }

  private async run(fn: () => Promise<void>) {
    this.busy.set(true);
    this.message.set(null);
    try {
      await fn();
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }
}
