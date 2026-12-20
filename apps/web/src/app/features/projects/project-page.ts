import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ProjectDetail, ProjectMember } from '../../core/api.models';
import { CompanyStore } from '../../core/company.store';
import { errorKey, ProjectsApi } from '../../core/projects.api';
import { MemberDialog, type MemberDialogData } from './member-dialog';

/** A project's members and their roles (US-108, US-109). */
@Component({
  selector: 'app-project-page',
  imports: [MatButtonModule, MatChipsModule, MatProgressBarModule, MatTableModule, RouterLink, TranslocoDirective],
  templateUrl: './project-page.html',
  styleUrl: './project-page.scss',
})
export class ProjectPage {
  /** Route parameter. */
  readonly id = input.required<string>();

  private readonly api = inject(ProjectsApi);
  private readonly dialog = inject(MatDialog);
  private readonly store = inject(CompanyStore);

  protected readonly project = signal<ProjectDetail | null>(null);
  protected readonly members = signal<ProjectMember[] | null>(null);
  protected readonly error = signal<string | null>(null);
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

  private async load(id: string) {
    this.error.set(null);
    this.project.set(null);
    this.members.set(null);
    try {
      const [project, members] = await Promise.all([this.api.get(id), this.api.members(id)]);
      if (id !== this.id()) return;
      this.project.set(project);
      this.members.set(members);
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
}
