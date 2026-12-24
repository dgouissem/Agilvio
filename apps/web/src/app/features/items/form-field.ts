import { Component, computed, input, output, signal } from '@angular/core';
import { COMMA, ENTER } from '@angular/cdk/keycodes';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatChipInputEvent, MatChipsModule } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import { errorKey } from '../../core/projects.api';
import type { ChoiceSource, ColumnField, DerivedOption, FieldContext, FieldDefinition } from '../../core/items.models';
import { numberRows } from './row-numbers';

type Row = Record<string, unknown>;

/**
 * Draws one form field from its definition (US-201, US-202). The same
 * component draws the cells of a repeatable table, so every column type
 * behaves like the matching field.
 */
@Component({
  selector: 'app-form-field',
  imports: [
    MatButtonModule,
    MatCheckboxModule,
    MatChipsModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    TranslocoDirective,
  ],
  templateUrl: './form-field.html',
  styleUrl: './form-field.scss',
})
export class FormField {
  readonly field = input.required<FieldDefinition>();
  readonly value = input<unknown>();
  /** Translation key of the label, such as forms.business_request.fields.problem.label. */
  readonly labelKey = input.required<string>();
  readonly helpKey = input<string | null>(null);
  readonly context = input.required<FieldContext>();
  readonly readonly = input(false);
  /** Error codes for this field, and for its rows and cells by path. */
  readonly errors = input<{ path: string; code: string }[]>([]);
  /** In a table cell the label is the column header, so it is not repeated. */
  readonly compact = input(false);
  readonly valueChange = output<unknown>();

  protected readonly separators = [ENTER, COMMA];
  protected readonly uploading = signal<string | null>(null);
  protected readonly fileProblem = signal<string | null>(null);
  protected readonly ownErrors = computed(() => this.errors().filter((e) => e.path === ''));
  protected readonly needed = computed(() => {
    const f = this.field();
    return Boolean(f.required || f.minItems || f.requiredWhen);
  });

  protected text = () => (typeof this.value() === 'string' ? (this.value() as string) : '');
  protected strings = () => (Array.isArray(this.value()) ? (this.value() as string[]) : []);
  protected rows = () => (Array.isArray(this.value()) ? (this.value() as Row[]) : []);
  protected number = () => (typeof this.value() === 'number' ? (this.value() as number) : null);

  protected choices(source: ChoiceSource): { key: string; label?: string; labelKey?: string }[] {
    if ('derived' in source) {
      // Choices from other items (a component's requirements), kept visible when no longer offered.
      const offered = this.context().options?.[`@${source.derived}`] ?? [];
      const known = new Set(offered.map((o) => o.value));
      const gone = this.strings().filter((v) => !known.has(v)).map((v) => ({ key: v, label: v }));
      return [...offered.map((o) => ({ key: o.value, label: o.label })), ...gone];
    }
    if ('options' in source) {
      // The choices made in another field of the form (the stories a design covers).
      const chosen = this.context().data?.[source.options];
      const picked = new Set(Array.isArray(chosen) ? (chosen as string[]) : []);
      return (this.context().options?.[source.options] ?? []).filter((o) => picked.has(o.value)).map((o) => ({ key: o.value, label: o.label }));
    }
    if ('list' in source) {
      return (this.context().choiceLists[source.list] ?? []).map((key) => ({ key, labelKey: `choices.${source.list}.${key}` }));
    }
    return (this.context().lists[source.tenantList] ?? []).map((e) =>
      e.label ? { key: e.key, label: e.label } : { key: e.key, labelKey: `lists.${source.tenantList}.${e.key}` },
    );
  }

  protected checklist() {
    const f = this.field();
    return f.type === 'checklist' ? this.choices({ tenantList: f.items.tenantList }) : [];
  }

  /**
   * Choices from linked items. A value chosen earlier that is no longer
   * offered stays visible, marked, so the person sees what to change.
   */
  protected derived(): (DerivedOption & { gone?: boolean })[] {
    const f = this.field();
    if (f.type !== 'derived_choice') return [];
    const offered = this.context().options?.[f.key] ?? [];
    const known = new Set(offered.map((o) => o.value));
    const chosen = f.many ? this.strings() : this.text() ? [this.text()] : [];
    const gone = f.allowOther ? [] : chosen.filter((v) => !known.has(v)).map((v) => ({ value: v, label: v, gone: true }));
    return [...offered, ...gone];
  }

  /** Free-text entries of a derived choice: what is not among the choices. */
  protected others(): string[] {
    const known = new Set(this.derived().map((o) => o.value));
    const f = this.field();
    if (f.type !== 'derived_choice') return [];
    return (f.many ? this.strings() : this.text() ? [this.text()] : []).filter((v) => !known.has(v));
  }

  protected chosenOffered(): string[] {
    const known = new Set(this.derived().map((o) => o.value));
    return this.strings().filter((v) => known.has(v));
  }

  protected setChosen(values: string[]) {
    this.set([...values, ...this.others()]);
  }

  protected addOther(event: MatChipInputEvent) {
    const entry = event.value.trim();
    if (entry && !this.strings().includes(entry)) this.set([...this.strings(), entry]);
    event.chipInput.clear();
  }

  protected removeOther(entry: string) {
    this.set(this.strings().filter((v) => v !== entry));
  }

  /** The three parts of the story statement, from the draft. */
  protected statement(): { persona: string; need: string; benefit: string } | null {
    const f = this.field();
    if (f.type !== 'statement') return null;
    const data = this.context().data ?? {};
    const part = (key: string) => (typeof data[key] === 'string' ? (data[key] as string).trim() : '');
    const [persona, need, benefit] = f.parts.map(part);
    return persona || need || benefit ? { persona: persona || '…', need: need || '…', benefit: benefit || '…' } : null;
  }

  protected linkable() {
    const f = this.field();
    return f.type === 'link' ? (this.context().linkable[f.target] ?? []) : [];
  }

  protected columns(): ColumnField[] {
    const f = this.field();
    return f.type === 'repeatable' ? f.columns : [];
  }

  protected cellErrors(row: number, column: string) {
    const prefix = `${row}.${column}`;
    return this.errors()
      .filter((e) => e.path === prefix || e.path.startsWith(`${prefix}.`))
      .map((e) => ({ path: e.path.slice(prefix.length).replace(/^\./, ''), code: e.code }));
  }

  protected entryErrors(index: number) {
    return this.errors().filter((e) => e.path === String(index) || e.path.startsWith(`${index}.`));
  }

  protected set(value: unknown) {
    this.valueChange.emit(value);
  }

  protected setNumber(raw: string) {
    this.set(raw === '' ? null : Number(raw));
  }

  protected toggle(key: string, on: boolean) {
    const current = this.strings();
    this.set(on ? [...current, key] : current.filter((k) => k !== key));
  }

  protected addTag(event: MatChipInputEvent) {
    const tag = event.value.trim();
    if (tag && !this.strings().includes(tag)) this.set([...this.strings(), tag]);
    event.chipInput.clear();
  }

  protected setEntry(index: number, value: string) {
    this.set(this.strings().map((v, i) => (i === index ? value : v)));
  }

  protected addEntry() {
    this.set([...this.strings(), '']);
  }

  protected removeEntry(index: number) {
    this.set(this.strings().filter((_, i) => i !== index));
  }

  protected setCell(index: number, column: string, value: unknown) {
    this.set(numberRows(this.rows().map((r, i) => (i === index ? { ...r, [column]: value } : r)), this.columns()));
  }

  protected addRow() {
    this.set([...this.rows(), {}]);
  }

  protected removeRow(index: number) {
    this.set(this.rows().filter((_, i) => i !== index));
  }

  protected fileInfo(id: string) {
    return this.context().files?.find((f) => f.id === id);
  }

  protected sizeLabel(bytes: number) {
    return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  /** 25 MB, checked here for a quick answer; the server checks again. */
  private static readonly MAX_BYTES = 25 * 1024 * 1024;

  protected async pick(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    const upload = this.context().upload;
    if (!file || !upload) return;
    this.fileProblem.set(null);
    if (file.size > FormField.MAX_BYTES) {
      this.fileProblem.set('errors.FILE_TOO_LARGE');
      return;
    }
    this.uploading.set(file.name);
    try {
      const info = await upload(file);
      this.set([...this.rows(), { fileId: info.id }]);
    } catch (e) {
      this.fileProblem.set(errorKey(e));
    } finally {
      this.uploading.set(null);
    }
  }

  protected async open(fileId: string) {
    this.fileProblem.set(null);
    try {
      await this.context().openFile?.(fileId);
    } catch (e) {
      this.fileProblem.set(errorKey(e));
    }
  }

  /** A table with an outside-link column (design links) gets a link check per row (US-903). */
  protected hasLinkColumn() {
    return this.columns().some((c) => c.key === 'url');
  }

  protected readonly checking = signal<string | null>(null);
  protected readonly checkProblem = signal<string | null>(null);

  protected linkUrl(row: Row) {
    return typeof row['url'] === 'string' ? (row['url'] as string).trim() : '';
  }

  protected linkCheck(row: Row) {
    const url = this.linkUrl(row);
    return url ? this.context().linkChecks?.[url] : undefined;
  }

  /** HTTP_404 and the like share one sentence that names the status. */
  protected reasonKey(reason: string | null) {
    const code = !reason ? 'NO_ANSWER' : reason.startsWith('HTTP_') ? 'HTTP' : reason;
    return `items.linkCheck.reasons.${code}`;
  }

  protected async checkLink(row: Row) {
    const url = this.linkUrl(row);
    const check = this.context().checkLink;
    if (!url || !check) return;
    this.checking.set(url);
    this.checkProblem.set(null);
    try {
      await check(url);
    } catch (e) {
      this.checkProblem.set(errorKey(e));
    } finally {
      this.checking.set(null);
    }
  }

  /** The sum of a number column shown under the table, such as task hours (US-1102). */
  protected total(): number | null {
    const f = this.field();
    if (f.type !== 'repeatable' || !f.total) return null;
    const key = f.total;
    return this.rows().reduce((sum, row) => sum + (typeof row[key] === 'number' ? (row[key] as number) : 0), 0);
  }

  protected totalKey() {
    return this.labelKey().replace(/\.label$/, '.total');
  }

  protected columnLabelKey(column: string) {
    return this.labelKey().replace(/\.label$/, `.columns.${column}`);
  }
}
