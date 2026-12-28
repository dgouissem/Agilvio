import { AiApi } from '../../core/ai.api';
import { ApprovalsApi, STAGES, type ApprovalProblem } from '../../core/approvals.api';
import { ApprovalProblems } from '../items/approval-problems';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatMenuModule } from '@angular/material/menu';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { Router, RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ProjectDetail, ProjectMember } from '../../core/api.models';
import { CompanyStore } from '../../core/company.store';
import { errorKey, ProjectsApi } from '../../core/projects.api';
import { ItemsApi } from '../../core/items.api';
import type { ItemSummary } from '../../core/items.models';
import { ProjectDashboard } from './project-dashboard';
import { NewItemDialog, type NewItemData } from '../items/new-item-dialog';
import { MemberDialog, type MemberDialogData } from './member-dialog';
import { ExportDialog, type ExportDialogData } from '../exports/export-dialog';
import { LocalDatePipe } from '../../core/local-format.pipes';
import type { AppLanguage } from '../../core/languages';
import { injectLanguageOptions } from '../../core/language-options';

/** A project's items (Epic 2) and its members and their roles (US-108, US-109). */
const STAGE_ORDER: readonly string[] = STAGES;

@Component({
  selector: 'app-project-page',
  imports: [ApprovalProblems, ProjectDashboard, LocalDatePipe, MatButtonModule, MatCheckboxModule, MatChipsModule, MatFormFieldModule, MatMenuModule, MatSelectModule, MatProgressBarModule, MatTableModule, RouterLink, TranslocoDirective],
  templateUrl: './project-page.html',
  styleUrl: './project-page.scss',
})
export class ProjectPage {
  protected readonly languages = injectLanguageOptions();
  /** Route parameter. */
  readonly id = input.required<string>();

  private readonly api = inject(ProjectsApi);
  private readonly dialog = inject(MatDialog);
  private readonly store = inject(CompanyStore);
  private readonly itemsApi = inject(ItemsApi);
  private readonly router = inject(Router);
  private readonly approvalsApi = inject(ApprovalsApi);
  private readonly aiApi = inject(AiApi);

  protected readonly project = signal<ProjectDetail | null>(null);
  protected readonly members = signal<ProjectMember[] | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly items = signal<ItemSummary[] | null>(null);
  protected readonly languageSaved = signal(false);
  protected readonly aiSaved = signal(false);
  /** US-503: tenant admins switch AI per project. */
  protected readonly isTenantAdmin = computed(() => this.store.activeCompany()?.tenantAdmin ?? false);
  protected readonly companyAiOn = computed(() => this.store.activeCompany()?.settings?.aiEnabled ?? false);
  /** Stages this project can't get approved (decision 3). */
  protected readonly approvalGaps = signal<{ stage: string; problems: ApprovalProblem[] }[]>([]);
  /** Project members read items; a tenant admin who is not on the project does not. */
  protected readonly canReadItems = computed(() => this.project()?.permissions.stages['business_request']?.includes('view') ?? false);
  /** Stages this person may create items of, in lifecycle order. */
  protected readonly creatable = computed(() =>
    STAGE_ORDER.filter((stage) => this.project()?.permissions.stages[stage]?.includes('create')),
  );
  protected readonly itemColumns = ['code', 'title', 'status', 'owner', 'updated'];
  protected readonly memberName = computed(() => new Map((this.members() ?? []).map((m) => [m.id, m.displayName])));
  protected readonly canAdminister = computed(() => this.project()?.permissions.project.includes('administer') ?? false);
  protected readonly columns = computed(() =>
    this.canAdminister() ? ['person', 'roles', 'actions'] : ['person', 'roles'],
  );

  constructor() {
    // Reload when the route or the active company changes.
    effect(() => {
      const id = this.id();
      this.store.activeTenantId();
      void this.load(id);
    });
  }

  /** Markdown export of a whole stage (US-415). */
  protected exportStage() {
    const p = this.project();
    if (!p) return;
    const data: ExportDialogData = { projectId: p.id, stages: [...STAGE_ORDER], projectLanguage: p.language ?? null };
    this.dialog.open(ExportDialog, { data });
  }

  /** US-416: the language this project's documents are exported in. */
  protected async setLanguage(language: AppLanguage | null) {
    const p = this.project();
    if (!p) return;
    this.languageSaved.set(false);
    try {
      const saved = await this.api.setLanguage(p.id, language);
      this.project.set({ ...p, language: saved.language ?? null });
      this.languageSaved.set(true);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  /** US-503: keep AI out of this project, or let it back in. */
  protected async setAi(enabled: boolean) {
    const p = this.project();
    if (!p) return;
    this.aiSaved.set(false);
    try {
      const saved = await this.aiApi.setProject(p.id, enabled);
      this.project.set({ ...p, aiEnabled: saved.aiEnabled });
      this.aiSaved.set(true);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  private async load(id: string) {
    this.error.set(null);
    this.project.set(null);
    this.members.set(null);
    this.items.set(null);
    this.approvalGaps.set([]);
    try {
      const [project, members] = await Promise.all([this.api.get(id), this.api.members(id)]);
      if (id !== this.id()) return;
      this.project.set(project);
      this.members.set(members);
      if (this.canReadItems()) {
        const [items, check] = await Promise.all([this.itemsApi.list(id), this.approvalsApi.projectCheck(id).catch(() => null)]);
        if (id === this.id()) {
          this.items.set(items);
          this.approvalGaps.set(check?.stages ?? []);
        }
      }
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async add() {
    const people = await this.api.companyPeople();
    const onProject = new Set((this.members() ?? []).map((m) => m.id));
    this.open({ projectId: this.id(), candidates: people.filter((p) => !onProject.has(p.id)) });
  }

  protected edit(member: ProjectMember) {
    this.open({ projectId: this.id(), member });
  }

  protected async remove(member: ProjectMember) {
    try {
      await this.api.removeMember(this.id(), member.id);
      await this.load(this.id());
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  private open(data: MemberDialogData) {
    this.dialog
      .open(MemberDialog, { data, width: '720px', maxWidth: '95vw' })
      .afterClosed()
      .subscribe((saved) => {
        if (saved) void this.load(this.id());
      });
  }

  protected newItem(stage: string) {
    const data: NewItemData = { projectId: this.id(), stage };
    this.dialog
      .open(NewItemDialog, { data })
      .afterClosed()
      .subscribe((item?: ItemSummary) => {
        if (item) void this.router.navigate(['/projects', this.id(), 'items', item.id]);
      });
  }
}
