import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { errorKey } from '../../core/projects.api';
import {
  MAPPED_FIELDS,
  PRIORITIES,
  SYNCED_STAGES,
  TicketsApi,
  type MappedField,
  type MappingCheck,
  type MappingDraft,
  type MappingProblem,
  type Priority,
  type SyncedStage,
  type TicketType,
  type ToolMappingState,
  type ToolProjectDetails,
} from '../../core/tickets.api';

/** How long after the last change the mapping is checked. */
const CHECK_DELAY_MS = 300;

const named = (list: TicketType[], name: string | null) => (name ? list.find((x) => x.name.toLowerCase() === name.toLowerCase()) : undefined);

/**
 * US-1804: where this project's items land in its tool, on one page whatever
 * the tool: the project (and area, where the tool has them), the ticket type
 * and fields of each stage, and the priorities. Every change is checked
 * against what the tool's project really has, so the problems show before
 * anything is saved.
 */
@Component({
  selector: 'app-tool-mapping-page',
  imports: [RouterLink, MatButtonModule, MatFormFieldModule, MatSelectModule, TranslocoDirective],
  templateUrl: './tool-mapping-page.html',
  styleUrl: './tool-mapping-page.scss',
})
export class ToolMappingPage {
  /** Route parameter. */
  readonly id = input.required<string>();
  private readonly api = inject(TicketsApi);

  protected readonly stages = SYNCED_STAGES;
  protected readonly priorities = PRIORITIES;
  /** US-2201: the tool's part of the help page. */
  protected readonly helpFor = { azure_devops: 'ado', jira: 'jira', github_issues: 'githubIssues' } as const;
  protected readonly state = signal<ToolMappingState | null>(null);
  protected readonly toolProjects = signal<{ id: string; name: string }[] | null>(null);
  protected readonly details = signal<ToolProjectDetails | null>(null);
  protected readonly externalProjectId = signal('');
  /** What the person has picked so far; null until the tool's project is read. */
  protected readonly draft = signal<MappingDraft | null>(null);
  protected readonly check = signal<MappingCheck | null>(null);
  protected readonly checking = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly saved = signal(false);

  protected readonly toolName = computed(() => `tools.names.${this.state()?.tool ?? 'none'}`);
  protected readonly canSave = computed(() => !this.busy() && !this.checking() && this.check()?.errors.length === 0);

  /** The fields of the ticket type picked for each stage. */
  protected readonly fieldsOf = computed(() => {
    const types = this.details()?.ticketTypes ?? [];
    const draft = this.draft();
    const of = (s: SyncedStage) => (draft && named(types, draft.types[s].type)?.fields) ?? [];
    return { epic: of('epic'), feature: of('feature'), user_story: of('user_story') };
  });

  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts the picks and changes, so a late answer about an earlier one is dropped. */
  private latest = 0;

  constructor() {
    effect(() => void this.load(this.id()));
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  private async load(projectId: string) {
    this.error.set(null);
    try {
      const state = await this.api.mapping(projectId);
      this.state.set(state);
      if (!state.connected) return;
      this.toolProjects.set(await this.api.toolProjects(projectId));
      if (state.mapping) await this.pick(state.mapping.externalProjectId, state.mapping);
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  /** Another of the tool's projects: start from the suggestion, or from the mapping saved before. */
  protected async pick(externalProjectId: string, stored?: NonNullable<ToolMappingState['mapping']>) {
    clearTimeout(this.timer);
    const turn = ++this.latest;
    this.externalProjectId.set(externalProjectId);
    this.details.set(null);
    this.draft.set(null);
    this.check.set(null);
    this.checking.set(false);
    this.saved.set(false);
    this.error.set(null);
    this.busy.set(true);
    try {
      const d = await this.api.toolProject(this.id(), externalProjectId);
      if (turn !== this.latest) return;
      this.details.set(d);
      this.draft.set(
        withToolSpelling(
          {
            externalProjectId,
            area: (stored ? stored.area : null) ?? d.areas[0] ?? null,
            board: stored?.board ?? null,
            types: structuredClone(stored?.types ?? d.suggested),
            priorities: { ...d.suggestedPriorities, ...stored?.priorities },
            taskType: stored ? stored.taskType : d.suggestedTaskType,
            bugType: stored ? stored.bugType : d.suggestedBugType,
          },
          d,
        ),
      );
      if (stored) await this.checkNow(turn);
      else this.check.set(d.check);
    } catch (e) {
      if (turn === this.latest) this.error.set(errorKey(e));
    } finally {
      if (turn === this.latest) this.busy.set(false);
    }
  }

  protected set(change: Partial<MappingDraft>) {
    this.draft.update((d) => d && { ...d, ...change });
    this.saved.set(false);
    this.error.set(null);
    this.checking.set(true);
    clearTimeout(this.timer);
    const turn = ++this.latest;
    this.timer = setTimeout(() => void this.checkNow(turn), CHECK_DELAY_MS);
  }

  protected setType(stage: SyncedStage, type: string | null) {
    const { types } = this.draft()!;
    this.set({ types: { ...types, [stage]: { ...types[stage], type } } });
  }

  protected setField(stage: SyncedStage, field: MappedField, ref: string) {
    const { types } = this.draft()!;
    this.set({ types: { ...types, [stage]: { ...types[stage], fields: { ...types[stage].fields, [field]: ref || null } } } });
  }

  protected setPriority(priority: Priority, id: string) {
    this.set({ priorities: { ...this.draft()!.priorities, [priority]: id } });
  }

  private async checkNow(turn: number) {
    this.checking.set(true);
    try {
      const check = await this.api.checkMapping(this.id(), this.draft()!);
      if (turn === this.latest) this.check.set(check);
    } catch (e) {
      if (turn !== this.latest) return;
      this.check.set(null);
      this.error.set(errorKey(e));
    } finally {
      if (turn === this.latest) this.checking.set(false);
    }
  }

  protected problems(stage: MappingProblem['stage'], field: MappingProblem['field'] = null) {
    const c = this.check();
    const here = (list: MappingProblem[], error: boolean) => list.filter((p) => p.stage === stage && p.field === field).map((p) => ({ code: p.code, names: p.names, error }));
    return c ? [...here(c.errors, true), ...here(c.warnings, false)] : [];
  }

  /** A value saved before that the tool's project no longer has: shown, but it cannot be picked again. */
  protected typeGone(type: string | null) {
    return !!type && !named(this.details()?.ticketTypes ?? [], type);
  }

  protected fieldGone(stage: SyncedStage, ref: string | null) {
    return !!ref && !this.fieldsOf()[stage].some((f) => f.referenceName === ref);
  }

  /** A field that is no choice, by its name in the tool. */
  protected fieldName(stage: SyncedStage, ref: string | null) {
    return this.fieldsOf()[stage].find((f) => f.referenceName === ref)?.name ?? null;
  }

  protected areaGone(area: string | null) {
    return !!area && !this.details()?.areas.includes(area);
  }

  protected boardGone(board: string | null) {
    return !!board && !this.details()?.boards?.some((b) => b.id === board);
  }

  protected priorityGone(id: string) {
    return !!id && !this.details()?.priorities.some((p) => p.id === id);
  }

  protected async save() {
    const draft = this.draft();
    if (!draft) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const res = await this.api.saveMapping(this.id(), draft);
      this.state.set(res);
      this.check.set({ errors: [], warnings: res.warnings });
      this.saved.set(true);
    } catch (e) {
      const body = e instanceof HttpErrorResponse ? (e.error as (Partial<MappingCheck> & { code?: string }) | null) : null;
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
      this.details.set(null);
      this.draft.set(null);
      this.check.set(null);
      this.saved.set(false);
      this.externalProjectId.set('');
      await this.load(this.id());
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}

/** Names compare without case in the tools; the pickers need the tool's own spelling. */
function withToolSpelling(draft: MappingDraft, d: ToolProjectDetails): MappingDraft {
  const type = (name: string | null) => (name ? (named(d.ticketTypes, name)?.name ?? name) : name);
  const types = structuredClone(draft.types);
  for (const stage of SYNCED_STAGES) {
    const t = types[stage];
    t.type = type(t.type);
    const fields = named(d.ticketTypes, t.type)?.fields ?? [];
    for (const key of MAPPED_FIELDS) {
      const ref = t.fields[key];
      if (ref) t.fields[key] = fields.find((f) => f.referenceName.toLowerCase() === ref.toLowerCase())?.referenceName ?? ref;
    }
  }
  const area = draft.area && (d.areas.find((a) => a.toLowerCase() === draft.area!.toLowerCase()) ?? draft.area);
  return { ...draft, types, area, taskType: type(draft.taskType), bugType: type(draft.bugType) };
}
