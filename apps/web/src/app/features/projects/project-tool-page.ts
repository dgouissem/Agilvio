import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatRadioModule } from '@angular/material/radio';
import { TranslocoDirective } from '@jsverse/transloco';
import { ProjectToolsApi, type ProjectTool, type ProjectToolState } from '../../core/project-tools.api';
import { errorKey } from '../../core/projects.api';

/** Project admin: the one tool this project's approved items go to (US-1802). */
@Component({
  selector: 'app-project-tool-page',
  imports: [RouterLink, MatButtonModule, MatRadioModule, TranslocoDirective],
  templateUrl: './project-tool-page.html',
  styleUrl: './project-tool-page.scss',
})
export class ProjectToolPage {
  /** Route parameter. */
  readonly id = input.required<string>();
  private readonly api = inject(ProjectToolsApi);

  protected readonly state = signal<ProjectToolState | null>(null);
  protected readonly choice = signal<ProjectTool | null>(null);
  /** The tool being left and its tickets, while the person is asked to confirm. */
  protected readonly confirming = signal<{ tool: ProjectTool; tickets: number } | null>(null);
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Tools that can be connected today, and the current one whatever its state. */
  protected readonly choices = computed(() => (this.state()?.tools ?? []).filter((x) => x.available || x.tool === this.state()?.tool));
  protected readonly current = computed(() => this.state()?.tools.find((x) => x.tool === this.state()?.tool) ?? null);
  protected readonly anyConnected = computed(() => this.choices().some((x) => x.state !== 'not_connected'));

  constructor() {
    effect(() => void this.load(this.id()));
  }

  private async load(projectId: string) {
    this.error.set(null);
    try {
      this.show(await this.api.forProject(projectId));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected pick(tool: ProjectTool | null) {
    this.choice.set(tool);
    this.saved.set(false);
    this.confirming.set(null);
  }

  protected async save(confirmed = false) {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.show(await this.api.choose(this.id(), this.choice(), confirmed));
      this.saved.set(true);
    } catch (e) {
      const body = e instanceof HttpErrorResponse ? (e.error as { code?: string; tool?: ProjectTool; tickets?: number } | null) : null;
      if (body?.code === 'CONFIRM_TOOL_CHANGE') this.confirming.set({ tool: body.tool!, tickets: body.tickets! });
      else this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected keep() {
    this.pick(this.state()?.tool ?? null);
  }

  private show(state: ProjectToolState) {
    this.state.set(state);
    this.choice.set(state.tool);
    this.confirming.set(null);
  }
}
