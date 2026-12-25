import { DatePipe } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { toSignal } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../../app-settings';
import type { CompanyPerson } from '../../core/api.models';
import { CompanyStore } from '../../core/company.store';
import { PROJECT_TOOLS, type ProjectTool } from '../../core/project-tools.api';
import { errorKey, ProjectsApi } from '../../core/projects.api';

export interface AuditEventRow {
  id: string;
  createdAt: string;
  action: string;
  recordType: string;
  recordId: string | null;
  outcome: 'success' | 'denied' | 'failure';
  details: { tool?: string; kind?: string } | null;
  actor: { id: string; displayName: string; email: string } | null;
}

interface AuditPageResult {
  events: AuditEventRow[];
  nextCursor: string | null;
}

export const RECORD_TYPES = ['Tenant', 'TenantSettings', 'TenantMembership', 'Project', 'ProjectMembership', 'SupportAccessGrant', 'SsoConnection', 'Item', 'ItemFile', 'TenantList', 'Comment', 'ApprovalRuleSet', 'ProjectRecord', 'Export', 'Route', 'AiSuggestion', 'AiFinding', 'AgentHandoff', 'IntegrationConnection', 'SyncJob'];

/** Tenant admin: who did what and when, with filters (US-112). */
@Component({
  selector: 'app-audit-page',
  imports: [DatePipe, FormsModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatTableModule, TranslocoDirective],
  templateUrl: './audit-page.html',
  styleUrl: './admin.scss',
})
export class AuditPage {
  private readonly http = inject(HttpClient);
  private readonly projectsApi = inject(ProjectsApi);
  protected readonly store = inject(CompanyStore);
  protected readonly lang = toSignal(inject(TranslocoService).langChanges$, { initialValue: 'en' });

  protected readonly recordTypes = RECORD_TYPES;
  protected readonly columns = ['when', 'who', 'what', 'record'];
  protected readonly people = signal<CompanyPerson[]>([]);
  protected readonly events = signal<AuditEventRow[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly loading = signal(false);

  protected filters = { actorUserId: '', recordType: '', from: '', to: '' };

  constructor() {
    this.projectsApi.companyPeople().then((p) => this.people.set(p), () => undefined);
    void this.search();
  }

  protected async search() {
    this.events.set([]);
    this.nextCursor.set(null);
    await this.load();
  }

  protected async load() {
    let params = new HttpParams().set('limit', 50);
    for (const [key, value] of Object.entries(this.filters)) if (value) params = params.set(key, value);
    const cursor = this.nextCursor();
    if (cursor) params = params.set('cursor', cursor);
    this.loading.set(true);
    this.error.set(null);
    try {
      const page = await firstValueFrom(
        this.http.get<AuditPageResult>(`${APP_SETTINGS.apiUrl}/audit-events`, { params }),
      );
      this.events.update((rows) => [...rows, ...page.events]);
      this.nextCursor.set(page.nextCursor);
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.loading.set(false);
    }
  }

  /** US-1807: the project tool an event is about, for "Sent to Jira Cloud". */
  protected toolKey(event: AuditEventRow) {
    // A connection's events name it as its kind.
    const tool = event.details?.tool ?? event.details?.kind;
    return `tools.names.${PROJECT_TOOLS.includes(tool as ProjectTool) || tool === 'github' ? tool : 'none'}`;
  }

  /** Translation key for an action code, for example project.member.added. */
  protected actionKey(action: string) {
    return `audit.actions.${action.replaceAll('.', '_')}`;
  }
}
