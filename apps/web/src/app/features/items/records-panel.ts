import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { errorKey } from '../../core/projects.api';
import { RecordsApi, type ItemRecords, type ProjectRecord, type RecordInput, type RecordKind } from '../../core/records.api';

/** What the form holds while adding or editing a record. */
interface Draft extends RecordInput {
  kind: RecordKind;
  title: string;
  /** Set when editing an existing record. */
  id?: string;
}

/**
 * Risks, dependencies and decisions of an item (US-407): its own, and those
 * of its parent items, which show here too. Records are shared by the
 * project, so one can be linked to several items.
 */
@Component({
  selector: 'app-records-panel',
  imports: [FormsModule, MatButtonModule, NgTemplateOutlet, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './records-panel.html',
  styleUrl: './records-panel.scss',
})
export class RecordsPanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  readonly members = input.required<{ id: string; displayName: string }[]>();
  /** Changes when the item's parent links are saved, so inherited records reload. */
  readonly parents = input<string>('');

  private readonly api = inject(RecordsApi);
  protected readonly kinds: RecordKind[] = ['risk', 'dependency', 'decision'];
  protected readonly levels = ['low', 'medium', 'high'] as const;
  protected readonly data = signal<ItemRecords | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly draft = signal<Draft | null>(null);
  /** Records of the project not linked here yet, while choosing one. */
  protected readonly linkable = signal<ProjectRecord[] | null>(null);
  protected linkId = '';
  protected readonly empty = computed(() => {
    const d = this.data();
    return !!d && !d.direct.length && !d.inherited.length;
  });

  constructor() {
    effect(() => {
      this.parents();
      void this.load(this.projectId(), this.itemId());
    });
  }

  private async load(projectId = this.projectId(), itemId = this.itemId()) {
    try {
      this.data.set(await this.api.forItem(projectId, itemId));
      this.error.set(null);
    } catch {
      this.error.set('records.loadFailed');
    }
  }

  protected start(kind: RecordKind) {
    this.linkable.set(null);
    this.draft.set({ kind, title: '' });
  }

  protected edit(record: ProjectRecord) {
    this.linkable.set(null);
    const { id, kind, title, description, ownerId, likelihood, impact, mitigation, dueDate } = record;
    this.draft.set({ id, kind, title, description, ownerId, likelihood, impact, mitigation, dueDate });
  }

  protected patch(change: Partial<Draft>) {
    this.draft.update((d) => (d ? { ...d, ...change } : d));
  }

  protected async save() {
    const d = this.draft();
    if (!d?.title.trim()) return;
    const body: RecordInput = {
      title: d.title.trim(),
      description: d.description || null,
      ownerId: d.ownerId || null,
      dueDate: d.dueDate || null,
      ...(d.kind === 'risk' ? { likelihood: d.likelihood || null, impact: d.impact || null, mitigation: d.mitigation || null } : {}),
    };
    await this.run(async () => {
      if (d.id) await this.api.update(this.projectId(), d.id, body);
      else await this.api.create(this.projectId(), this.itemId(), { ...body, kind: d.kind, title: body.title! });
      this.draft.set(null);
    });
  }

  protected async setStatus(record: ProjectRecord, status: 'open' | 'closed') {
    await this.run(() => this.api.update(this.projectId(), record.id, { status }));
  }

  protected async chooseExisting() {
    this.draft.set(null);
    this.linkId = '';
    try {
      const all = await this.api.list(this.projectId());
      const here = new Set(this.data()?.direct.map((r) => r.id));
      this.linkable.set(all.filter((r) => !here.has(r.id)));
    } catch (e) {
      this.error.set(errorKey(e));
    }
  }

  protected async link() {
    if (!this.linkId) return;
    await this.run(async () => {
      await this.api.link(this.projectId(), this.itemId(), this.linkId);
      this.linkable.set(null);
    });
  }

  protected async unlink(record: ProjectRecord) {
    await this.run(() => this.api.unlink(this.projectId(), this.itemId(), record.id));
  }

  protected viaCodes(via: { code: string }[]) {
    return via.map((v) => v.code).join(', ');
  }

  private async run(call: () => Promise<unknown>) {
    this.busy.set(true);
    this.error.set(null);
    try {
      await call();
      await this.load();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(false);
    }
  }
}
