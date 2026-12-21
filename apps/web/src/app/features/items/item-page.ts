import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, DestroyRef, effect, HostListener, inject, input, signal } from '@angular/core';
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
import type { FieldContext, FieldDefinition, ItemDetail, ItemFileInfo } from '../../core/items.models';
import { errorKey, ProjectsApi } from '../../core/projects.api';
import { Autosaver, type SaveOutcome } from './autosave';
import { FormField } from './form-field';

type FieldErrors = Record<string, { path: string; code: string }[]>;

const TAGS: FieldDefinition = { key: 'tags', type: 'tags' };
const CONTRIBUTORS: FieldDefinition = { key: 'contributors', type: 'people' };

/**
 * One item: header strip (title, owner, contributors, language, tags) and the
 * stage's form, drawn from its definition (US-201). Changes save themselves
 * about a second after typing stops (US-205).
 */
@Component({
  selector: 'app-item-page',
  imports: [DatePipe, FormField, MatButtonModule, MatFormFieldModule, MatInputModule, MatProgressBarModule, MatSelectModule, RouterLink, TranslocoDirective],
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

  protected readonly files = signal<ItemFileInfo[]>([]);
  protected readonly autosave = new Autosaver(() => this.saveNow());
  /** Why the last save failed, when the server said (shown with the indicator). */
  protected readonly problem = signal<{ key: string; params?: Record<string, string> } | null>(null);
  protected readonly fieldErrors = signal<FieldErrors>({});

  protected readonly context = computed<FieldContext>(() => ({
    members: this.members().map((m) => ({ id: m.id, displayName: m.displayName })),
    lists: this.detail()?.lists ?? {},
    linkable: this.detail()?.linkable ?? {},
    choiceLists: this.choiceLists(),
    files: this.files(),
    upload: (file) => this.upload(file),
    openFile: (fileId) => this.openFile(fileId),
  }));
  protected readonly readonly = computed(() => !this.detail()?.canEdit);

  constructor() {
    inject(DestroyRef).onDestroy(() => void this.autosave.flush().then(() => this.autosave.stop()));
    effect(() => {
      const [projectId, itemId] = [this.id(), this.itemId()];
      this.store.activeTenantId();
      void this.load(projectId, itemId);
    });
  }

  protected async load(projectId = this.id(), itemId = this.itemId()) {
    this.loadError.set(null);
    this.problem.set(null);
    this.fieldErrors.set({});
    this.autosave.reset();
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
    this.files.set(detail.files ?? []);
    this.autosave.savedAt.set(detail.version.updatedAt);
  }

  /** Warns before closing the tab while something is not saved yet. */
  @HostListener('window:beforeunload', ['$event'])
  protected beforeUnload(event: BeforeUnloadEvent) {
    if (this.autosave.hasUnsaved) event.preventDefault();
  }

  protected labelKey(field: FieldDefinition) {
    return `forms.${this.detail()!.form.key}.fields.${field.key}.label`;
  }

  protected helpKey(field: FieldDefinition) {
    return `forms.${this.detail()!.form.key}.fields.${field.key}.help`;
  }

  protected change<T>(target: { set(v: T): void }, value: T) {
    target.set(value);
    this.autosave.changed();
  }

  protected setField(key: string, value: unknown) {
    this.data.update((d) => ({ ...d, [key]: value }));
    this.autosave.changed();
  }

  protected errorsFor(key: string) {
    return this.fieldErrors()[key] ?? [];
  }

  /** One save of the whole draft; the autosaver decides when. */
  private async saveNow(): Promise<SaveOutcome> {
    if (!this.detail() || !this.title().trim()) return { ok: false, reason: 'invalid' };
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
      this.problem.set(null);
      this.fieldErrors.set({});
      return { ok: true, savedAt: result.savedAt };
    } catch (e) {
      const body =
        e instanceof HttpErrorResponse
          ? (e.error as { code?: string; fields?: { field: string; code?: string }[]; savedBy?: string | null; savedAt?: string })
          : null;
      if (body?.code === 'DRAFT_CHANGED') {
        const time = body.savedAt ? new Date(body.savedAt).toLocaleTimeString() : '';
        this.problem.set(
          body.savedBy ? { key: 'items.conflict', params: { name: body.savedBy, time } } : { key: 'items.conflictSomeone', params: { time } },
        );
        return { ok: false, reason: 'conflict' };
      }
      if (e instanceof HttpErrorResponse && e.status >= 400 && e.status < 500) {
        if (body?.code === 'VALIDATION_FAILED' && body.fields) this.fieldErrors.set(groupErrors(body.fields));
        this.problem.set({ key: errorKey(e) });
        return { ok: false, reason: 'invalid' };
      }
      return { ok: false, reason: 'failed' };
    }
  }

  protected async reload() {
    await this.load();
  }

  private async upload(file: File): Promise<ItemFileInfo> {
    await this.autosave.flush();
    const info = await this.items.upload(this.id(), this.itemId(), file);
    this.files.update((list) => [...list, info]);
    return info;
  }

  private async openFile(fileId: string) {
    const { url } = await this.items.fileLink(this.id(), this.itemId(), fileId);
    // A short-lived download link from the company's storage.
    // The link answers as a download, so the page stays where it is.
    location.assign(url);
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
