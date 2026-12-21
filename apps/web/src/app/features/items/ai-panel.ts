import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { AiApi, type AiAvailability, type AiSuggestion, type ImproveMode } from '../../core/ai.api';
import type { FieldDefinition } from '../../core/items.models';
import { errorKey } from '../../core/projects.api';
import { draftableKeys, editKind, fromEditText, improvableKeys, isEmptyValue, tableRows, toEditText, type EditKind } from './ai-values';

/** What the person has ticked and changed on one suggestion. */
interface Choice {
  selected: string[];
  edits: Record<string, string>;
}

/**
 * AI help on the item page (F5.2): ask what the stage needs (US-505), draft
 * from the approved parents (US-506), improve a text (US-507), and the
 * suggestion panel (US-508). Suggestions are marked as AI and show their
 * sources; nothing reaches the form until the person accepts, and then it
 * goes through the normal autosave like their own typing.
 */
@Component({
  selector: 'app-ai-panel',
  imports: [MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './ai-panel.html',
  styleUrl: './ai-panel.scss',
})
export class AiPanel {
  readonly projectId = input.required<string>();
  readonly itemId = input.required<string>();
  /** The form key, such as feature. */
  readonly stage = input.required<string>();
  readonly fields = input.required<readonly FieldDefinition[]>();
  /** The values on screen, which may be newer than the last save. */
  readonly data = input.required<Record<string, unknown>>();
  readonly canEdit = input.required<boolean>();
  /** Accepted values, for the item page to put into the form. */
  readonly apply = output<Record<string, unknown>>();

  private readonly api = inject(AiApi);
  private readonly transloco = inject(TranslocoService);

  protected readonly availability = signal<AiAvailability | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly answer = signal<string | null>(null);
  protected readonly question = signal('');
  protected readonly explainField = signal('');
  protected readonly draftField = signal('');
  protected readonly improveField = signal('');
  protected readonly improveMode = signal<ImproveMode>('clearer');
  protected readonly suggestions = signal<AiSuggestion[]>([]);
  protected readonly choices = signal<Record<string, Choice>>({});
  protected readonly modes: ImproveMode[] = ['clearer', 'shorter', 'more_precise'];

  protected readonly draftable = computed(() => draftableKeys(this.fields()));
  protected readonly improvable = computed(() => improvableKeys(this.fields()));
  private readonly byKey = computed(() => new Map(this.fields().map((f) => [f.key, f])));
  /** Fields "Improve" can use now: text fields with text in them. */
  protected readonly improvableNow = computed(() => this.improvable().filter((k) => !isEmptyValue(this.data()[k])));
  protected readonly emptyDraftable = computed(() => this.draftable().filter((k) => isEmptyValue(this.data()[k])));

  constructor() {
    effect(() => {
      const [projectId, itemId, canEdit] = [this.projectId(), this.itemId(), this.canEdit()];
      void this.load(projectId, itemId, canEdit);
    });
  }

  private async load(projectId: string, itemId: string, canEdit: boolean) {
    try {
      const availability = await this.api.availability(projectId);
      this.availability.set(availability);
      if (availability.available && canEdit) this.show(await this.api.suggestions(projectId, itemId));
    } catch {
      this.availability.set(null);
    }
  }

  protected label(key: string) {
    return `forms.${this.stage()}.fields.${key}.label`;
  }

  protected columnLabel(key: string, column: string) {
    return `forms.${this.stage()}.fields.${key}.columns.${column}`;
  }

  protected kind(key: string): EditKind {
    return editKind(this.byKey().get(key));
  }

  protected rows(value: unknown, key: string) {
    return tableRows(value, this.byKey().get(key));
  }

  protected lines(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  }

  protected text(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  protected offered(s: AiSuggestion) {
    return s.fieldKeys.filter((k) => s.proposed[k] !== undefined);
  }

  protected sourceCodes(s: AiSuggestion) {
    return s.sources.flatMap((x) => (x.kind === 'item_version' && x.code ? [`${x.code} v${x.versionNumber}`] : []));
  }

  protected choice(s: AiSuggestion): Choice {
    return this.choices()[s.id] ?? { selected: this.offered(s), edits: {} };
  }

  protected editText(s: AiSuggestion, key: string) {
    return this.choice(s).edits[key] ?? toEditText(s.proposed[key], this.kind(key));
  }

  protected toggle(s: AiSuggestion, key: string, on: boolean) {
    const c = this.choice(s);
    const selected = on ? [...new Set([...c.selected, key])] : c.selected.filter((k) => k !== key);
    this.choices.update((all) => ({ ...all, [s.id]: { ...c, selected } }));
  }

  protected edit(s: AiSuggestion, key: string, text: string) {
    const c = this.choice(s);
    this.choices.update((all) => ({ ...all, [s.id]: { ...c, edits: { ...c.edits, [key]: text } } }));
  }

  /** US-505 */
  protected async explain() {
    await this.run('explain', async () => {
      const res = await this.api.explain(this.projectId(), {
        stage: this.stage(),
        field: this.explainField() || undefined,
        question: this.question().trim() || undefined,
        language: this.transloco.getActiveLang(),
      });
      this.answer.set(res.text);
      this.noteUsage(res.usage);
    });
  }

  /** US-506: one field, or every empty text field. */
  protected async draft() {
    const field = this.draftField();
    await this.run('draft', async () => {
      const s = await this.api.draft(this.projectId(), this.itemId(), field ? { fields: [field] } : {});
      this.add(s);
    });
  }

  /** US-507 */
  protected async improve() {
    const field = this.improveField();
    const text = this.text(this.data()[field]);
    if (!field || !text.trim()) return;
    await this.run('improve', async () => {
      this.add(await this.api.improve(this.projectId(), this.itemId(), { field, text, mode: this.improveMode() }));
    });
  }

  /** US-508: accept the ticked fields (or all), with the person's edits. */
  protected async accept(s: AiSuggestion, all: boolean) {
    const c = this.choice(s);
    const fields = all ? this.offered(s) : c.selected;
    if (!fields.length) return;
    const values: Record<string, unknown> = {};
    for (const key of fields) {
      const edited = c.edits[key];
      if (edited !== undefined && this.kind(key) !== 'none') values[key] = fromEditText(edited, this.kind(key));
    }
    await this.run(`accept-${s.id}`, async () => {
      const res = await this.api.decide(this.projectId(), this.itemId(), s.id, { decision: 'accept', fields, values });
      this.remove(s.id);
      if (res.applied) this.apply.emit(res.applied);
    });
  }

  protected async reject(s: AiSuggestion) {
    await this.run(`reject-${s.id}`, async () => {
      await this.api.decide(this.projectId(), this.itemId(), s.id, { decision: 'reject' });
      this.remove(s.id);
    });
  }

  /** A new suggestion for the same fields; the old one closes as replaced. */
  protected async askAgain(s: AiSuggestion) {
    await this.run(`again-${s.id}`, async () => {
      const next =
        s.kind === 'improve' && s.mode
          ? await this.api.improve(this.projectId(), this.itemId(), {
              field: s.fieldKeys[0],
              text: this.text(s.original[s.fieldKeys[0]]),
              mode: s.mode,
              replaces: s.id,
            })
          : await this.api.draft(this.projectId(), this.itemId(), { fields: s.fieldKeys, replaces: s.id });
      this.remove(s.id);
      this.add(next);
    });
  }

  private add(s: AiSuggestion & { usage?: AiAvailability['usage'] }) {
    this.suggestions.update((list) => [s, ...list]);
    if (s.usage) this.noteUsage(s.usage);
  }

  private show(list: AiSuggestion[]) {
    this.suggestions.set(list);
    this.choices.set({});
  }

  private remove(id: string) {
    this.suggestions.update((list) => list.filter((x) => x.id !== id));
    this.choices.update(({ [id]: _, ...rest }) => rest);
  }

  private noteUsage(usage: AiAvailability['usage']) {
    this.availability.update((a) => (a ? { ...a, usage } : a));
  }

  private async run(what: string, fn: () => Promise<void>) {
    this.busy.set(what);
    this.error.set(null);
    try {
      await fn();
    } catch (e) {
      this.error.set(errorKey(e));
    } finally {
      this.busy.set(null);
    }
  }
}
