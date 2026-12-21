import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { APP_SETTINGS } from '../../app-settings';
import type { ProjectMember } from '../../core/api.models';
import { CompanyStore } from '../../core/company.store';
import { ItemsApi } from '../../core/items.api';
import type { FieldContext, FieldDefinition, ItemDetail } from '../../core/items.models';
import { errorKey, ProjectsApi } from '../../core/projects.api';
import { FormField } from './form-field';

type FieldErrors = Record<string, { path: string; code: string }[]>;

const TAGS: FieldDefinition = { key: 'tags', type: 'tags' };
const CONTRIBUTORS: FieldDefinition = { key: 'contributors', type: 'people' };

/**
 * One item: header strip (title, owner, contributors, language, tags) and the
 * stage's form, drawn from its definition (US-201). Saving is explicit here;
 * autosave comes with US-205.
 */
@Component({
  selector: 'app-item-page',
  imports: [FormField, MatButtonModule, MatFormFieldModule, MatInputModule, MatProgressBarModule, MatSelectModule, RouterLink, TranslocoDirective],
  templateUrl: './item-page.html',
  styleUrl: './item-page.scss',
})
export class ItemPage {
  /** Route parameters. */
  readonly id = input.required<string>();
  readonly itemId = input.required<string>();

  private readonly items = inject(ItemsApi);
  private readonly projects = inject(ProjectsApi);
  private readonly store = inject(CompanyStore);

  protected readonly tagsField = TAGS;
  protected readonly contributorsField = CONTRIBUTORS;
  protected readonly languages = APP_SETTINGS.languages;

  protected readonly detail = signal<ItemDetail | null>(null);
  protected readonly members = signal<ProjectMember[]>([]);
  protected readonly choiceLists = signal<Record<string, readonly string[]>>({});
  protected readonly loadError = signal<string | null>(null);

  protected readonly title = signal('');
  protected readonly ownerId = signal('');
  protected readonly contributorIds = signal<string[]>([]);
  protected readonly contentLanguage = signal<'en' | 'fr'>('en');
  protected readonly tags = signal<string[]>([]);
  protected readonly data = signal<Record<string, unknown>>({});
  protected readonly revision = signal(0);

  protected readonly dirty = signal(false);
  protected readonly saving = signal(false);
  protected readonly message = signal<{ kind: 'saved' | 'error'; key: string; reload?: boolean } | null>(null);
  protected readonly fieldErrors = signal<FieldErrors>({});

  protected readonly context = computed<FieldContext>(() => ({
    members: this.members().map((m) => ({ id: m.id, displayName: m.displayName })),
    lists: this.detail()?.lists ?? {},
    linkable: this.detail()?.linkable ?? {},
    choiceLists: this.choiceLists(),
  }));
  protected readonly readonly = computed(() => !this.detail()?.canEdit);

  constructor() {
    effect(() => {
      const [projectId, itemId] = [this.id(), this.itemId()];
      this.store.activeTenantId();
      void this.load(projectId, itemId);
    });
  }

  protected async load(projectId = this.id(), itemId = this.itemId()) {
    this.loadError.set(null);
    this.message.set(null);
    this.fieldErrors.set({});
    try {
      const [detail, members, choices] = await Promise.all([
        this.items.get(projectId, itemId),
        this.projects.members(projectId),
        this.items.choices(),
      ]);
      if (projectId !== this.id() || itemId !== this.itemId()) return;
      this.members.set(members);
      this.choiceLists.set(choices);
      this.show(detail);
    } catch (e) {
      this.loadError.set(errorKey(e));
    }
  }

  private show(detail: ItemDetail) {
    this.detail.set(detail);
    this.title.set(detail.item.title);
    this.ownerId.set(detail.item.ownerId);
    this.contributorIds.set(detail.version.contributorIds);
    this.contentLanguage.set(detail.version.contentLanguage);
    this.tags.set(detail.version.tags);
    this.data.set(detail.version.data ?? {});
    this.revision.set(detail.version.revision);
    this.dirty.set(false);
  }

  protected labelKey(field: FieldDefinition) {
    return `forms.${this.detail()!.form.key}.fields.${field.key}.label`;
  }

  protected helpKey(field: FieldDefinition) {
    return `forms.${this.detail()!.form.key}.fields.${field.key}.help`;
  }

  protected change<T>(target: { set(v: T): void }, value: T) {
    target.set(value);
    this.dirty.set(true);
    this.message.set(null);
  }

  protected setField(key: string, value: unknown) {
    this.data.update((d) => ({ ...d, [key]: value }));
    this.dirty.set(true);
    this.message.set(null);
  }

  protected errorsFor(key: string) {
    return this.fieldErrors()[key] ?? [];
  }

  protected async save() {
    const detail = this.detail();
    if (!detail || !this.title().trim()) return;
    this.saving.set(true);
    this.message.set(null);
    this.fieldErrors.set({});
    try {
      const result = await this.items.saveDraft(this.id(), this.itemId(), {
        revision: this.revision(),
        title: this.title().trim(),
        ownerId: this.ownerId(),
        contributorIds: this.contributorIds(),
        contentLanguage: this.contentLanguage(),
        tags: this.tags(),
        data: this.data(),
      });
      this.revision.set(result.revision);
      this.data.set(result.data);
      this.dirty.set(false);
      this.message.set({ kind: 'saved', key: 'items.saved' });
    } catch (e) {
      const body = e instanceof HttpErrorResponse ? (e.error as { code?: string; fields?: { field: string; code?: string }[] }) : null;
      if (body?.code === 'VALIDATION_FAILED' && body.fields) this.fieldErrors.set(groupErrors(body.fields));
      this.message.set({ kind: 'error', key: errorKey(e), reload: body?.code === 'DRAFT_CHANGED' });
    } finally {
      this.saving.set(false);
    }
  }
}

/** data.success_measures.0.target -> { success_measures: [{ path: '0.target' }] }; ownerId -> { ownerId: [...] }. */
function groupErrors(fields: { field: string; code?: string }[]): FieldErrors {
  const out: FieldErrors = {};
  for (const f of fields) {
    const parts = f.field.split('.');
    const [key, rest] = parts[0] === 'data' ? [parts[1], parts.slice(2)] : [parts[0], parts.slice(1)];
    (out[key] ??= []).push({ path: rest.join('.'), code: f.code ?? 'WRONG_TYPE' });
  }
  return out;
}
