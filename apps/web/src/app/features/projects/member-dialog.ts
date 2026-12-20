import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslocoDirective } from '@jsverse/transloco';
import { PROJECT_ROLES, type CompanyPerson, type ProjectMember, type ProjectRole } from '../../core/api.models';
import { errorKey, ProjectsApi } from '../../core/projects.api';

export interface MemberDialogData {
  projectId: string;
  /** Editing an existing member; absent when adding someone. */
  member?: ProjectMember;
  /** People who can be added (company members not yet on the project). */
  candidates?: CompanyPerson[];
}

/** Project admin: add a member or change their roles (US-109). */
@Component({
  selector: 'app-member-dialog',
  imports: [MatDialogModule, MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatSelectModule, MatSlideToggleModule, TranslocoDirective],
  templateUrl: './member-dialog.html',
  styleUrl: './member-dialog.scss',
})
export class MemberDialog {
  protected readonly data = inject<MemberDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(ProjectsApi);
  private readonly ref = inject(MatDialogRef<MemberDialog, boolean>);

  protected readonly allRoles = PROJECT_ROLES;
  protected readonly userId = signal(this.data.member?.id ?? '');
  protected readonly roles = signal(new Set<ProjectRole>(this.data.member?.roles ?? []));
  protected readonly projectAdmin = signal(this.data.member?.projectAdmin ?? false);
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);

  protected toggle(role: ProjectRole, checked: boolean) {
    const next = new Set(this.roles());
    if (checked) next.add(role);
    else next.delete(role);
    this.roles.set(next);
  }

  protected async save() {
    if (!this.userId()) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.api.setMember(this.data.projectId, this.userId(), {
        roles: [...this.roles()],
        projectAdmin: this.projectAdmin(),
      });
      this.ref.close(true);
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.saving.set(false);
    }
  }
}
