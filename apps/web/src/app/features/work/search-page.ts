import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ProjectMember } from '../../core/api.models';
import { CompanyStore } from '../../core/company.store';
import { errorKey, ProjectsApi } from '../../core/projects.api';
import { WorkApi, type SearchQuery, type SearchResult } from '../../core/work.api';

const STAGES = ['business_request', 'epic', 'feature', 'functional_spec', 'user_story'];
const STATUSES = ['draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'superseded'];

/**
 * Search (US-411): items of my projects in this company, by words in the
 * title or code, type, status, owner, tag and Blocked. The server filters
 * and pages; nothing outside my projects is ever sent.
 */
@Component({
  selector: 'app-search-page',
  imports: [DatePipe, FormsModule, MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatInputModule, MatSelectModule, MatTableModule, RouterLink, TranslocoDirective],
  templateUrl: './search-page.html',
  styleUrl: './search-page.scss',
})
export class SearchPage {
  private readonly api = inject(WorkApi);
  private readonly projectsApi = inject(ProjectsApi);
  protected readonly store = inject(CompanyStore);
  protected readonly stages = STAGES;
  protected readonly statuses = STATUSES;
  protected readonly columns = ['code', 'title', 'status', 'owner', 'project', 'updated'];

  protected readonly query = signal<SearchQuery>({ page: 1, pageSize: 25 });
  protected readonly result = signal<SearchResult | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly loading = signal(false);
  /** People of the chosen project, to filter by owner. */
  protected readonly members = signal<ProjectMember[]>([]);
  protected readonly myId = computed(() => this.store.me()?.user.id ?? null);
  protected words = '';
  protected tag = '';
  private sequence = 0;

  constructor() {
    effect(() => {
      if (!this.store.activeTenantId()) return;
      void this.run(this.query());
    });
  }

  protected set(change: Partial<SearchQuery>) {
    this.query.update((q) => ({ ...q, ...change, page: 'page' in change ? change.page! : 1 }));
  }

  protected setProject(projectId: string) {
    this.members.set([]);
    // An owner from another project would match nothing.
    this.set({ projectId: projectId || undefined, ownerId: this.query().ownerId === this.myId() ? this.query().ownerId : undefined });
    if (projectId) {
      this.projectsApi.members(projectId).then(
        (list) => this.members.set(list),
        () => this.members.set([]),
      );
    }
  }

  protected applyText() {
    this.set({ q: this.words.trim() || undefined, tag: this.tag.trim() || undefined });
  }

  protected readonly pageSizes = [10, 25, 50, 100];
  protected readonly pages = computed(() => {
    const r = this.result();
    return r ? Math.max(1, Math.ceil(r.total / r.pageSize)) : 1;
  });

  protected goTo(page: number) {
    this.set({ page: Math.min(Math.max(1, page), this.pages()) });
  }

  protected clear() {
    this.words = '';
    this.tag = '';
    this.members.set([]);
    this.query.set({ page: 1, pageSize: this.query().pageSize });
  }

  private async run(query: SearchQuery) {
    const mine = ++this.sequence;
    this.loading.set(true);
    try {
      const result = await this.api.search(query);
      if (mine === this.sequence) {
        this.result.set(result);
        this.error.set(null);
      }
    } catch (e) {
      if (mine === this.sequence) this.error.set(errorKey(e));
    } finally {
      if (mine === this.sequence) this.loading.set(false);
    }
  }
}
