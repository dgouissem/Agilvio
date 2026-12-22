import { Component, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoDirective } from '@jsverse/transloco';
import { GitHubApi } from '../../core/github.api';
import { errorKey } from '../../core/projects.api';

/**
 * Where GitHub sends the tenant admin after installing the App (US-701).
 * GitHub's installation number alone is not trusted: the admin then
 * confirms on GitHub who they are. GitHub sends that answer to the API,
 * which checks it and comes back to Settings.
 */
@Component({
  selector: 'app-github-installed-page',
  imports: [RouterLink, MatButtonModule, TranslocoDirective],
  template: `
    <ng-container *transloco="let t">
      <h1>{{ t('github.connection.title') }}</h1>
      @if (error(); as key) {
        <p role="alert" class="error">{{ t(key) }}</p>
      } @else if (requested()) {
        <p role="status">{{ t('github.connection.requested') }}</p>
      } @else {
        <p role="status">{{ t('github.connection.installing') }}</p>
      }
      <a mat-stroked-button routerLink="/settings">{{ t('github.connection.back') }}</a>
    </ng-container>
  `,
  styles: '.error { color: var(--mat-sys-error); }',
})
export class GitHubInstalledPage {
  /** Query parameters GitHub adds to the setup address. */
  readonly installation_id = input<string>();
  readonly setup_action = input<string>();

  private readonly api = inject(GitHubApi);
  protected readonly error = signal<string | null>(null);
  protected readonly requested = signal(false);

  constructor() {
    effect(() => void this.finish(this.installation_id(), this.setup_action()));
  }

  private async finish(installationId?: string, action?: string) {
    // An organisation member asked an owner to approve: nothing is installed yet.
    if (action === 'request') {
      this.requested.set(true);
      return;
    }
    if (!installationId || !/^\d{1,15}$/.test(installationId)) {
      this.error.set('errors.GITHUB_STATE_INVALID');
      return;
    }
    try {
      window.location.assign((await this.api.authorize(Number(installationId))).url);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }
}
