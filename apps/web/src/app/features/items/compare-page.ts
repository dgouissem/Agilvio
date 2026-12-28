import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { Router, RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ProjectMember } from '../../core/api.models';
import { ItemsApi } from '../../core/items.api';
import type { FieldContext, FieldDefinition, ItemDetail, VersionDetail } from '../../core/items.models';
import { errorKey, ProjectsApi } from '../../core/projects.api';
import { FormField } from './form-field';
import { LocalDatePipe } from '../../core/local-format.pipes';

const CONTRIBUTORS: FieldDefinition = { key: 'contributors', type: 'people' };
const TAGS: FieldDefinition = { key: 'tags', type: 'tags' };

interface Row {
  key: string;
  field: FieldDefinition;
  labelKey: string;
  left: unknown;
  right: unknown;
  changed: boolean;
}

/** Two versions of an item side by side; changed fields highlighted (US-214). */
@Component({
  selector: 'app-compare-page',
  imports: [LocalDatePipe, FormField, MatButtonModule, MatFormFieldModule, MatProgressBarModule, MatSelectModule, MatSlideToggleModule, RouterLink, TranslocoDirective],
  templateUrl: './compare-page.html',
  styleUrl: './compare-page.scss',
})
export class ComparePage {
  /** Route and query parameters. */
  readonly id = input.required<string>();
  readonly itemId = input.required<string>();
  readonly from = input<string>();
  readonly to = input<string>();

  private readonly items = inject(ItemsApi);
  private readonly projects = inject(ProjectsApi);
  private readonly router = inject(Router);

  protected readonly detail = signal<ItemDetail | null>(null);
  protected readonly members = signal<ProjectMember[]>([]);
  protected readonly choiceLists = signal<Record<string, readonly string[]>>({});
  protected readonly left = signal<VersionDetail | null>(null);
  protected readonly right = signal<VersionDetail | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly onlyChanged = signal(false);

  protected readonly fromNumber = computed(() => Number(this.from()) || Math.max(1, (this.detail()?.versions.length ?? 2) - 1));
  protected readonly toNumber = computed(() => Number(this.to()) || (this.detail()?.versions.length ?? 1));

  protected readonly leftContext = computed(() => this.contextFor(this.left()));
  protected readonly rightContext = computed(() => this.contextFor(this.right()));

  protected readonly rows = computed<Row[]>(() => {
    const [a, b] = [this.left(), this.right()];
    if (!a || !b) return [];
    const form = b.form;
    const head: Row[] = [
      this.row('contributors', CONTRIBUTORS, 'items.header.contributors', a.contributorIds, b.contributorIds),
      this.row('tags', TAGS, 'items.header.tags', a.tags, b.tags),
    ];
    // Fields of both form versions, in the newer form's order.
    const fields = [...form.fields, ...a.form.fields.filter((f) => !form.fields.some((g) => g.key === f.key))];
    return [
      ...head,
      ...fields.map((f) => this.row(f.key, f, `forms.${form.key}.fields.${f.key}.label`, a.data[f.key], b.data[f.key])),
    ];
  });
  protected readonly shown = computed(() => (this.onlyChanged() ? this.rows().filter((r) => r.changed) : this.rows()));
  protected readonly changedCount = computed(() => this.rows().filter((r) => r.changed).length);

  constructor() {
    effect(() => {
      const [projectId, itemId] = [this.id(), this.itemId()];
      void this.loadItem(projectId, itemId);
    });
    effect(() => {
      if (!this.detail()) return;
      const [from, to] = [this.fromNumber(), this.toNumber()];
      void this.loadVersions(from, to);
    });
  }

  protected pick(side: 'from' | 'to', number: number) {
    void this.router.navigate([], { queryParams: { from: this.fromNumber(), to: this.toNumber(), [side]: number }, replaceUrl: true });
  }

  private async loadItem(projectId: string, itemId: string) {
    this.loadError.set(null);
    try {
      const [detail, members, choices] = await Promise.all([
        this.items.get(projectId, itemId),
        this.projects.members(projectId),
        this.items.choices(),
      ]);
      this.members.set(members);
      this.choiceLists.set(choices);
      this.detail.set(detail);
    } catch (e) {
      this.loadError.set(errorKey(e));
    }
  }

  private async loadVersions(from: number, to: number) {
    try {
      const [a, b] = await Promise.all([this.items.version(this.id(), this.itemId(), from), this.items.version(this.id(), this.itemId(), to)]);
      this.left.set(a);
      this.right.set(b);
    } catch (e) {
      this.loadError.set(errorKey(e));
    }
  }

  private row(key: string, field: FieldDefinition, labelKey: string, left: unknown, right: unknown): Row {
    return { key, field, labelKey, left, right, changed: !same(left, right) };
  }

  private contextFor(version: VersionDetail | null): FieldContext {
    const detail = this.detail();
    return {
      members: this.members().map((m) => ({ id: m.id, displayName: m.displayName })),
      lists: version?.lists ?? detail?.lists ?? {},
      linkable: detail?.linkable ?? {},
      choiceLists: this.choiceLists(),
      files: detail?.files ?? [],
    };
  }
}

/** Equal values, treating "nothing" (missing, empty text, empty list) as one. */
export function same(a: unknown, b: unknown): boolean {
  const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  if (empty(a) && empty(b)) return true;
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined && x !== null && x !== '')
        .sort(([x], [y]) => x.localeCompare(y))
        .map(([k, x]) => [k, sorted(x)]),
    );
  }
  return v;
}
