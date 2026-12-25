import { Component, inject, signal } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { ProjectToolsApi, type ProjectTool, type ToolStatus } from '../../core/project-tools.api';
import { errorKey } from '../../core/projects.api';

/** Tenant admin: the project tools and the state of each connection (US-1801). */
@Component({
  selector: 'app-project-tools-section',
  imports: [TranslocoDirective],
  templateUrl: './project-tools-section.html',
  styleUrl: './admin.scss',
})
export class ProjectToolsSection {
  private readonly api = inject(ProjectToolsApi);
  /** The heading of each tool's own section on this page. */
  protected readonly sections: Partial<Record<ProjectTool, string>> = { azure_devops: 'ado-heading', jira: 'jira-heading', github_issues: 'github-issues-heading' };
  protected readonly tools = signal<ToolStatus[] | null>(null);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  /** Moves to a connection's own section on this page. */
  protected show(headingId: string) {
    const heading = document.getElementById(headingId);
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
    heading?.scrollIntoView();
  }

  /** Also called when a connection changes further down the page. */
  async load() {
    try {
      this.tools.set((await this.api.forCompany()).tools);
      this.error.set(null);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }
}
