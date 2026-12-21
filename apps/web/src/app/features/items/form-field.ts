import { Component, computed, input, output } from '@angular/core';
import { COMMA, ENTER } from '@angular/cdk/keycodes';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatChipInputEvent, MatChipsModule } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ChoiceSource, ColumnField, FieldContext, FieldDefinition } from '../../core/items.models';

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
    this.set(this.rows().map((r, i) => (i === index ? { ...r, [column]: value } : r)));
  }

  protected addRow() {
    this.set([...this.rows(), {}]);
  }

  protected removeRow(index: number) {
    this.set(this.rows().filter((_, i) => i !== index));
  }

  protected columnLabelKey(column: string) {
    return this.labelKey().replace(/\.label$/, `.columns.${column}`);
  }
}
