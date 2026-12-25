import { Component, inject, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoDirective } from '@jsverse/transloco';
import { GitHubApi, type GitHubIssuesState } from '../../core/github.api';
import { errorKey } from '../../core/projects.api';

/**
 * Tenant admin: GitHub Issues as the company's project tool (US-2001). It
 * needs more permissions than publishing documents, accepted on GitHub by an
 * owner of the organisation; without them only this section stays off.
 */
@Component({
  selector: 'app-github-issues-section',
  imports: [MatButtonModule, TranslocoDirective],
  templateUrl: './github-issues-section.html',
  styleUrl: './admin.scss',
})
export class GitHubIssuesSection {
  private readonly api = inject(GitHubApi);
  readonly changed = output<void>();
  protected readonly state = signal<GitHubIssuesState | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'ok' | 'error'; key: string } | null>(null);

  constructor() {
    void this.load();
  }

  /** Also called when the GitHub connection above changes. */
  async load() {
    await this.run(async () => this.state.set(await this.api.issuesState()));
  }

  protected async turnOn() {
    await this.run(async () => {
      const wasOn = this.state()?.on;
      const s = await this.api.issuesOn();
      this.state.set(s);
      this.message.set(s.approved ? { kind: 'ok', key: wasOn ? 'github.issues.checked' : 'github.issues.turnedOn' } : { kind: 'error', key: 'github.issues.notApproved' });
      this.changed.emit();
    });
  }

  protected async turnOff() {
    await this.run(async () => {
      this.state.set(await this.api.issuesOff());
      this.message.set({ kind: 'ok', key: 'github.issues.turnedOff' });
      this.changed.emit();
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
