import { Component, inject, output, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoDirective } from '@jsverse/transloco';
import { GitHubApi, type GitHubConnection, type GitHubRepository, type PublishMethod } from '../../core/github.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * Tenant admin: the company's installation of the platform's GitHub App
 * and the repositories the platform may use (US-701).
 */
@Component({
  selector: 'app-github-section',
  imports: [LocalDatePipe, MatButtonModule, MatCheckboxModule, MatRadioModule, TranslocoDirective],
  templateUrl: './github-section.html',
  styleUrl: './admin.scss',
})
export class GitHubSection {
  private readonly api = inject(GitHubApi);
  /** The connection was made or removed: GitHub Issues depends on it. */
  readonly changed = output<void>();
  protected readonly configured = signal(true);
  protected readonly connection = signal<GitHubConnection | null>(null);
  protected readonly repositories = signal<GitHubRepository[] | null>(null);
  protected readonly missing = signal<string[]>([]);
  protected readonly chosen = signal<ReadonlySet<number>>(new Set());
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'ok' | 'error'; key: string; params?: Record<string, unknown> } | null>(null);

  constructor() {
    // Back from GitHub after a finished installation.
    const query = inject(ActivatedRoute).snapshot.queryParamMap;
    if (query.get('github') === 'installed') this.message.set({ kind: 'ok', key: 'github.connection.installed' });
    const failed = query.get('github_error');
    if (failed && /^[A-Z_]{3,60}$/.test(failed)) this.message.set({ kind: 'error', key: `errors.${failed}` });
    void this.load();
  }

  private async load() {
    try {
      const r = await this.api.connection();
      this.configured.set(r.configured);
      this.connection.set(r.connection);
      if (r.connection?.status === 'active') await this.loadRepositories();
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    }
  }

  private async loadRepositories() {
    const r = await this.api.repositories();
    this.repositories.set(r.repositories);
    this.chosen.set(new Set(r.repositories.filter((x) => x.chosen).map((x) => x.id)));
    this.missing.set(r.missing.map((m) => m.fullName));
  }

  protected toggle(id: number, on: boolean) {
    const next = new Set(this.chosen());
    if (on) next.add(id);
    else next.delete(id);
    this.chosen.set(next);
  }

  protected async install() {
    await this.run(async () => {
      const { url } = await this.api.install();
      window.location.assign(url);
    });
  }

  protected async saveRepositories() {
    await this.run(async () => {
      this.connection.set(await this.api.chooseRepositories([...this.chosen()]));
      await this.loadRepositories();
      this.message.set({ kind: 'ok', key: 'github.connection.repositoriesSaved' });
    });
  }

  /** Decision Q4: pull request (default) or direct commit. */
  protected async setMethod(method: PublishMethod) {
    await this.run(async () => {
      this.connection.set((await this.api.setPublishMethod(method)).connection);
      this.message.set({ kind: 'ok', key: 'github.connection.methodSaved' });
    });
  }

  protected async test() {
    await this.run(async () => {
      const r = await this.api.test();
      this.connection.set((await this.api.connection()).connection);
      this.message.set(
        r.ok
          ? { kind: 'ok', key: 'github.connection.testOk', params: { visible: r.visible, chosen: r.chosen } }
          : r.code === 'GITHUB_REPOSITORY_MISSING'
            ? { kind: 'error', key: 'github.connection.missing', params: { names: r.missing.join(', ') } }
            : { kind: 'error', key: `errors.${r.code}` },
      );
    });
  }

  protected async disconnect() {
    await this.run(async () => {
      this.connection.set(await this.api.disconnect());
      this.repositories.set(null);
      this.changed.emit();
      this.message.set({ kind: 'ok', key: 'github.connection.disconnected' });
    });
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
