import { Component, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslocoDirective } from '@jsverse/transloco';
import { GitHubApi, type CodeLink, type ItemCode } from '../../core/github.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * The item's code (US-707, US-708): branches and pull requests that name
 * the item's code, or that someone linked by hand, with the pull request's
 * state. Developers, the item's writers and project admins may link and
 * remove; anyone on the project may look again now.
 */
@Component({
  selector: 'app-code-panel',
  imports: [LocalDatePipe, MatButtonModule, MatFormFieldModule, MatInputModule, TranslocoDirective],
  templateUrl: './code-panel.html',
  styleUrls: ['./ticket-panel.scss', './code-panel.scss'],
})
export class CodePanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();

  private readonly api = inject(GitHubApi);
  protected readonly state = signal<ItemCode | null>(null);
  protected readonly url = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly note = signal<string | null>(null);

  constructor() {
    effect(() => void this.load(this.projectId(), this.itemId()));
  }

  protected pulls(s: ItemCode) {
    return s.links.filter((l) => l.kind === 'pull');
  }

  protected branches(s: ItemCode) {
    return s.links.filter((l) => l.kind === 'branch');
  }

  private async load(projectId: string, itemId: string) {
    try {
      this.state.set(await this.api.codeLinks(projectId, itemId));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  private async run(fn: () => Promise<unknown>) {
    this.busy.set(true);
    this.error.set(null);
    this.note.set(null);
    try {
      await fn();
      await this.load(this.projectId(), this.itemId());
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected scan() {
    return this.run(async () => {
      const r = await this.api.scan(this.projectId());
      this.note.set(r.linked ? 'code.found' : 'code.nothingNew');
    });
  }

  protected add() {
    const url = this.url().trim();
    if (!url) return;
    return this.run(async () => {
      await this.api.addCodeLink(this.projectId(), this.itemId(), url);
      this.url.set('');
    });
  }

  protected remove(link: CodeLink) {
    return this.run(() => this.api.removeCodeLink(this.projectId(), this.itemId(), link.id));
  }
}
