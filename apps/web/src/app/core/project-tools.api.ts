import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export const PROJECT_TOOLS = ['azure_devops', 'jira', 'github_issues'] as const;
export type ProjectTool = (typeof PROJECT_TOOLS)[number];

/** US-1801: one project tool and how its connection is doing. */
export interface ToolStatus {
  tool: ProjectTool;
  /** False: the platform cannot connect it yet. */
  available: boolean;
  /** False: projects can be mapped, but nothing is sent there yet. */
  sends: boolean;
  state: 'connected' | 'needs_attention' | 'not_connected';
}

/** US-1802: the tool a project sends to, and what it has in each one. */
export interface ProjectToolState {
  tool: ProjectTool | null;
  tools: (ToolStatus & { mapped: boolean; tickets: number })[];
}

@Injectable({ providedIn: 'root' })
export class ProjectToolsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  forCompany() {
    return firstValueFrom(this.http.get<{ tools: ToolStatus[] }>(`${this.api}/tenant/project-tools`));
  }

  forProject(projectId: string) {
    return firstValueFrom(this.http.get<ProjectToolState>(`${this.api}/projects/${projectId}/project-tool`));
  }

  choose(projectId: string, tool: ProjectTool | null, confirmed = false) {
    return firstValueFrom(this.http.put<ProjectToolState>(`${this.api}/projects/${projectId}/project-tool`, { tool, confirmed }));
  }
}
