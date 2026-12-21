import { Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatListModule } from '@angular/material/list';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { Router, RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ProjectSummary } from '../../core/api.models';
import { CompanyStore } from '../../core/company.store';
import { NewProjectDialog } from '../projects/new-project-dialog';
import { MyReviews } from './my-reviews';

/**
 * Start page: the active company's projects. The project dashboard of the
 * sketches replaces it in Feature F4.2.
 */
@Component({
  selector: 'app-home',
  imports: [MatButtonModule, MatCardModule, MatListModule, MatProgressBarModule, MyReviews, RouterLink, TranslocoDirective],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home {
  protected readonly store = inject(CompanyStore);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);

  constructor() {
    // Roles may have changed on a project page; show the current ones.
    if (this.store.projects()) void this.store.refreshProjects();
  }

  protected newProject() {
    this.dialog
      .open(NewProjectDialog, { width: '520px', maxWidth: '95vw' })
      .afterClosed()
      .subscribe(async (created: ProjectSummary | undefined) => {
        if (!created) return;
        await this.store.refreshProjects();
        await this.router.navigate(['/projects', created.id]);
      });
  }
}
