import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import {
  AzureDevOpsApi,
  SYNCED_STAGES,
  type AdoMappingState,
  type AdoProjectDetails,
  type MappedField,
  type MappingCheck,
  type ProjectTypes,
  type SyncedStage,
} from '../../core/azure-devops.api';
import { errorKey } from '../../core/projects.api';

/**
 * Project admin: where this project's items land in Azure DevOps (US-602)
 * and which system is in charge of each field (US-603). Agile and Scrum
 * get a ready-made mapping; a customised process is mapped field by field.
 */
@Component({
  selector: 'app-azure-devops-page',
  imports: [RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './azure-devops-page.html',
  styleUrl: './azure-devops-page.scss',
})
export class AzureDevOpsPage {
  /** Route parameter. */
  readonly id = input.required<string>();
  private readonly api = inject(AzureDevOpsApi);

  protected readonly stages = SYNCED_STAGES;
  protected readonly state = signal<AdoMappingState | null>(null);
  protected readonly adoProjects = signal<{ id: string; name: string }[] | null>(null);
  protected readonly adoProjectId = signal('');
  protected readonly details = signal<AdoProjectDetails | null>(null);
  protected readonly areaPath = signal('');
  protected readonly types = signal<ProjectTypes | null>(null);
  /** US-1105: the work item type development plan tasks become; '' sends none. */
  protected readonly taskType = signal('');
  protected readonly bugType = signal('');
  protected readonly check = signal<MappingCheck | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly saved = signal(false);

  /** The work item type picked for each stage, to offer its fields. */
  protected readonly fieldsOf = computed(() => {
    const d = this.details();
    const t = this.types();
    const result: Partial<Record<SyncedStage, { referenceName: string; name: string }[]>> = {};
    for (const s of SYNCED_STAGES) result[s] = d?.workItemTypes.find((w) => w.name === t?.[s].type)?.fields ?? [];
    return result;
  });

  constructor() {
    effect(() => void this.load(this.id()));
  }

  private async load(projectId: string) {
    this.error.set(null);
    try {
      const state = await this.api.mapping(projectId);
      this.state.set(state);
      if (!state.connected) return;
      this.adoProjects.set(await this.api.adoProjects(projectId));
      if (state.mapping) {
        await this.pick(state.mapping.adoProjectId, state.mapping.types, state.mapping.taskType, state.mapping.bugType);
        this.areaPath.set(state.mapping.areaPath);
      }
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async pick(adoProjectId: string, types?: ProjectTypes, taskType?: string | null, bugType?: string | null) {
    this.adoProjectId.set(adoProjectId);
    this.details.set(null);
    this.check.set(null);
    this.saved.set(false);
    if (!adoProjectId) return;
    this.busy.set(true);
    try {
      const d = await this.api.adoProject(this.id(), adoProjectId);
      this.details.set(d);
      this.types.set(structuredClone(types ?? d.suggested));
      this.taskType.set((types ? taskType : d.suggestedTaskType) ?? '');
      this.bugType.set((types ? bugType : d.suggestedBugType) ?? '');
      this.areaPath.set(d.areaPaths[0] ?? '');
      this.check.set(types ? null : d.check);
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected setType(stage: SyncedStage, type: string) {
    this.types.update((t) => (t ? { ...t, [stage]: { ...t[stage], type } } : t));
    this.saved.set(false);
  }

  protected setField(stage: SyncedStage, field: MappedField, ref: string) {
    this.types.update((t) => (t ? { ...t, [stage]: { ...t[stage], fields: { ...t[stage].fields, [field]: ref || null } } } : t));
    this.saved.set(false);
  }

  protected setTaskType(type: string) {
    this.taskType.set(type);
    this.saved.set(false);
  }

  protected setBugType(type: string) {
    this.bugType.set(type);
    this.saved.set(false);
  }

  protected problems(stage: SyncedStage | 'task' | 'bug', field: MappedField | null) {
    const c = this.check();
    return c ? [...c.errors, ...c.warnings].filter((p) => p.stage === stage && p.field === field) : [];
  }

  protected async save() {
    const types = this.types();
    if (!types) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const res = await this.api.saveMapping(this.id(), { adoProjectId: this.adoProjectId(), areaPath: this.areaPath(), types, taskType: this.taskType() || null, bugType: this.bugType() || null });
      this.state.set(res);
      this.check.set({ errors: [], warnings: res.warnings });
      this.saved.set(true);
    } catch (e) {
      const body = e instanceof HttpErrorResponse ? (e.error as Partial<MappingCheck> & { code?: string }) : null;
      if (body?.code === 'MAPPING_INVALID') this.check.set({ errors: body.errors ?? [], warnings: body.warnings ?? [] });
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove() {
    this.busy.set(true);
    try {
      await this.api.removeMapping(this.id());
      await this.load(this.id());
      this.details.set(null);
      this.adoProjectId.set('');
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
