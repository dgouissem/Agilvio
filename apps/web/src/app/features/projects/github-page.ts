import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { GITHUB_STAGES, GitHubApi, type GitHubMappingState } from '../../core/github.api';
import { errorKey } from '../../core/projects.api';
import { LocalDatePipe } from '../../core/local-format.pipes';

/**
 * Project admin: the repository and folder this project's documents are
 * published to (US-702), with a subfolder per stage.
 */
@Component({
  selector: 'app-github-page',
  imports: [LocalDatePipe, RouterLink, MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './github-page.html',
  styleUrl: './github-page.scss',
})
export class GitHubPage {
  /** Route parameter. */
  readonly id = input.required<string>();
  private readonly api = inject(GitHubApi);

  protected readonly stages = GITHUB_STAGES;
  protected readonly state = signal<GitHubMappingState | null>(null);
  protected readonly repositoryId = signal<number | null>(null);
  protected readonly branch = signal('');
  protected readonly folder = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly saved = signal(false);
  protected readonly publishPrompts = signal(false);
  /** US-707: the chosen repositories that hold the project's code. */
  protected readonly codeRepositories = signal<number[]>([]);
  protected readonly notice = signal<{ key: string; params?: Record<string, unknown> } | null>(null);

  protected readonly defaultBranch = computed(() => this.state()?.repositories.find((r) => r.id === this.repositoryId())?.defaultBranch ?? '');
  /** Where each stage's documents will go, as typed. */
  protected readonly preview = computed(() => {
    const s = this.state();
    if (!s) return [];
    const base = this.folder().trim().replace(/^\/+|\/+$/g, '') || s.suggestedFolder;
    return GITHUB_STAGES.map((stage) => ({ stage, path: `${base}/${s.stageFolders[stage]}/` }));
  });

  constructor() {
    effect(() => void this.load(this.id()));
  }

  private async load(projectId: string) {
    this.error.set(null);
    try {
      this.show(await this.api.mapping(projectId));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  private show(s: GitHubMappingState) {
    this.state.set(s);
    this.repositoryId.set(s.mapping?.repositoryId ?? s.repositories[0]?.id ?? null);
    this.branch.set(s.mapping?.branch ?? '');
    this.folder.set(s.mapping?.folder ?? '');
    this.publishPrompts.set(s.mapping?.publishPrompts ?? false);
    this.codeRepositories.set((s.mapping?.codeRepositories ?? []).map((r) => r.id));
  }

  protected toggleCode(id: number, on: boolean) {
    this.codeRepositories.update((ids) => (on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id)));
  }

  /** US-707: saves the code repositories; a search for item codes follows. */
  protected async saveCode() {
    await this.run(async () => {
      await this.api.saveCodeRepositories(this.id(), this.codeRepositories());
      this.show(await this.api.mapping(this.id()));
      this.notice.set({ key: 'github.code.saved' });
    });
  }

  protected async scan() {
    await this.run(async () => {
      const r = await this.api.scan(this.id());
      this.show(await this.api.mapping(this.id()));
      this.notice.set({ key: 'github.code.scanned', params: { linked: r.linked, updated: r.updated } });
    });
  }

  /** Publishes the approved items not on GitHub yet. */
  protected async publishAll() {
    await this.run(async () => {
      const r = await this.api.publishAll(this.id());
      this.notice.set({ key: 'github.mapping.publishAllDone', params: r });
    });
  }

  /** US-705: the AI files again now. */
  protected async publishPromptsNow() {
    await this.run(async () => {
      await this.api.publishPrompts(this.id());
      this.notice.set({ key: 'github.mapping.promptsQueued' });
    });
  }

  protected async save() {
    const repositoryId = this.repositoryId();
    if (repositoryId === null) return;
    await this.run(async () => {
      this.show(
        await this.api.saveMapping(this.id(), {
          repositoryId,
          ...(this.branch().trim() ? { branch: this.branch().trim() } : {}),
          ...(this.folder().trim() ? { folder: this.folder().trim() } : {}),
          publishPrompts: this.publishPrompts(),
        }),
      );
      this.saved.set(true);
    });
  }

  protected async remove() {
    await this.run(async () => {
      await this.api.removeMapping(this.id());
      this.show(await this.api.mapping(this.id()));
    });
  }

  protected edited() {
    this.saved.set(false);
  }

  private async run(fn: () => Promise<void>) {
    this.busy.set(true);
    this.error.set(null);
    this.saved.set(false);
    this.notice.set(null);
    try {
      await fn();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
