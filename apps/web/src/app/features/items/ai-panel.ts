import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { AiApi, type AiAvailability, type AiCommentSummary, type AiComparison, type AiTestRunSummary, type AiFinding, type AiSuggestion, type ImproveMode } from '../../core/ai.api';
import type { DerivedOption, FieldDefinition } from '../../core/items.models';
import { errorKey } from '../../core/projects.api';
import { TITLE_KEY, draftableKeys, editKind, fromEditText, improvableKeys, isEmptyValue, tableRows, toEditText, type EditKind } from './ai-values';
import { LANGUAGE_CODES, type AppLanguage } from '../../core/languages';
import { injectLanguageOptions } from '../../core/language-options';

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
  imports: [RouterLink, MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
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
  /** The language the item is written in (US-515). */
  readonly contentLanguage = input.required<AppLanguage>();
  /** Whether this person may save a translation: an editor, or the owner of an approved item (who reopens it). */
  readonly canSaveTranslation = input.required<boolean>();
  /** A test strategy's approved stories, to propose test cases for one of them (US-1309). */
  readonly stories = input<readonly DerivedOption[]>([]);
  /** Accepted values, for the item page to put into the form. */
  readonly apply = output<Record<string, unknown>>();
  /** An accepted translation: the values with the title, the new language, and whether to reopen first. */
  readonly translated = output<{ values: Record<string, unknown>; contentLanguage: AppLanguage; newVersion: boolean }>();
  /** Whether AI help is offered here, for the item page's own AI buttons. */
  readonly available = output<boolean>();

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
  /** US-1309: the story whose criteria get test cases; '' for every story. */
  protected readonly caseStory = signal('');
  protected readonly suggestions = signal<AiSuggestion[]>([]);
  protected readonly choices = signal<Record<string, Choice>>({});
  protected readonly modes: ImproveMode[] = ['clearer', 'shorter', 'more_precise'];
  /** US-510: open findings; reason typed per finding being dismissed. */
  protected readonly findings = signal<AiFinding[] | null>(null);
  protected readonly dismissing = signal<Record<string, string>>({});
  protected readonly comparison = signal<AiComparison | null>(null);
  protected readonly summary = signal<AiCommentSummary | null>(null);
  /** US-1709 */
  protected readonly runSummary = signal<AiTestRunSummary | null>(null);
  /** Stages that come from a parent item (US-512). */
  protected readonly hasParent = computed(() => this.stage() !== 'business_request');
  private readonly activeLang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
  private readonly allLanguages = injectLanguageOptions(LANGUAGE_CODES);
  /** The languages a translation can go into: all but the item's own. */
  protected readonly targets = computed(() => this.allLanguages().filter((l) => l.code !== this.contentLanguage()));
  protected readonly chosenTarget = signal<AppLanguage | null>(null);
  /** The one picked, else the reader's own, else English (or French for an English item). */
  protected readonly target = computed<AppLanguage>(() => {
    const own = this.contentLanguage();
    const reader = this.activeLang() as AppLanguage;
    return [this.chosenTarget(), reader, 'en' as const].find((l): l is AppLanguage => !!l && l !== own) ?? 'fr';
  });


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
      this.available.emit(availability.available);
      if (!availability.available) return;
      const findings = await this.api.findings(projectId, itemId);
      this.findings.set(findings.length ? findings : null);
      // Readers see their own translations too (US-515); other suggestions are for editors.
      const mine = await this.api.suggestions(projectId, itemId);
      this.show(canEdit ? mine : mine.filter((x) => x.kind === 'translate'));
    } catch {
      this.availability.set(null);
      this.available.emit(false);
    }
  }

  protected label(key: string) {
    if (key === TITLE_KEY) return 'aiHelp.translate.titleField';
    return `forms.${this.stage()}.fields.${key}.label`;
  }

  protected columnLabel(key: string, column: string) {
    return `forms.${this.stage()}.fields.${key}.columns.${column}`;
  }

  protected kind(key: string): EditKind {
    if (key === TITLE_KEY) return 'text';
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

  /** A translation's fields that came back unusable: they stay in the original language (US-515). */
  protected notTranslated(s: AiSuggestion) {
    return s.kind === 'translate' ? s.fieldKeys.filter((k) => s.proposed[k] === undefined) : [];
  }

  protected sourceCodes(s: AiSuggestion) {
    return this.codes(s.sources);
  }

  protected codes(sources: AiSuggestion['sources']) {
    return sources.flatMap((x) => (x.kind === 'item_version' && x.code ? [`${x.code} v${x.versionNumber}`] : []));
  }

  protected choice(s: AiSuggestion): Choice {
    // Proposed test cases start unticked: each one is the person's choice (US-1309).
    return this.choices()[s.id] ?? { selected: s.kind === 'test_cases' ? [] : this.offered(s), edits: {} };
  }

  /** US-1309: the proposed test cases, in order. */
  protected cases(s: AiSuggestion): Record<string, string>[] {
    const rows = s.proposed['test_cases'];
    return Array.isArray(rows) ? (rows as Record<string, string>[]) : [];
  }

  /** US-1309: add the ticked cases only. */
  protected async acceptCases(s: AiSuggestion) {
    const rows = this.choice(s).selected.map(Number).sort((a, b) => a - b);
    if (!rows.length) return;
    await this.run(`accept-${s.id}`, async () => {
      const res = await this.api.decide(this.projectId(), this.itemId(), s.id, { decision: 'accept', rows });
      this.remove(s.id);
      if (res.applied) this.apply.emit(res.applied);
    });
  }

  /** US-1309 */
  protected async proposeCases() {
    await this.run('cases', async () => this.add(await this.api.testCases(this.projectId(), this.itemId(), this.caseStory() ? { story: this.caseStory() } : {})));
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

  /** US-510 */
  protected async review() {
    await this.run('review', async () => {
      const res = await this.api.review(this.projectId(), this.itemId(), this.transloco.getActiveLang());
      this.findings.set(res.findings);
      this.noteUsage(res.usage);
    });
  }

  protected setReason(id: string, reason: string | null) {
    this.dismissing.update(({ [id]: _, ...rest }) => (reason === null ? rest : { ...rest, [id]: reason }));
  }

  protected async dismiss(f: AiFinding) {
    const reason = (this.dismissing()[f.id] ?? '').trim();
    if (reason.length < 3) return;
    await this.run(`dismiss-${f.id}`, async () => {
      await this.api.dismissFinding(this.projectId(), this.itemId(), f.id, reason);
      this.setReason(f.id, null);
      this.findings.update((list) => (list ?? []).filter((x) => x.id !== f.id));
    });
  }

  /** Takes the person to the field a finding points to. */
  protected goTo(field: string | null) {
    if (!field) return;
    const host = document.getElementById(`field-${field}`);
    host?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    host?.querySelector<HTMLElement>('input, textarea, mat-select, button, [tabindex]')?.focus({ preventScroll: true });
  }

  /** US-515 */
  protected async translate() {
    await this.run('translate', async () => this.add(await this.api.translate(this.projectId(), this.itemId(), { to: this.target() })));
  }

  /** US-511 */
  protected async complete() {
    await this.run('complete', async () => this.add(await this.api.complete(this.projectId(), this.itemId())));
  }

  /** US-512 */
  protected async compare() {
    await this.run('compare', async () => {
      const res = await this.api.compare(this.projectId(), this.itemId(), this.transloco.getActiveLang());
      this.comparison.set(res);
      this.noteUsage(res.usage);
    });
  }

  /** US-513 */
  protected async summarise() {
    await this.run('summary', async () => {
      const res = await this.api.summariseComments(this.projectId(), this.itemId(), this.transloco.getActiveLang());
      this.summary.set(res);
      this.noteUsage(res.usage);
    });
  }

  /** US-1709: read-only; nothing on the run changes. */
  protected async summariseRun() {
    await this.run('run-summary', async () => {
      const res = await this.api.testRunSummary(this.projectId(), this.itemId(), this.transloco.getActiveLang());
      this.runSummary.set(res);
      this.noteUsage(res.usage);
    });
  }

  /** US-1708: the release notes, drafted from the release's approved stories, records and test runs. */
  protected async draftReleaseNotes() {
    await this.run('release-notes', async () => this.add(await this.api.draft(this.projectId(), this.itemId(), { fields: ['release_notes'] })));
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
      if (res.applied && res.contentLanguage) {
        this.translated.emit({ values: res.applied, contentLanguage: res.contentLanguage, newVersion: res.newVersion === true });
      } else if (res.applied) this.apply.emit(res.applied);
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
        s.kind === 'translate'
          ? await this.api.translate(this.projectId(), this.itemId(), { to: s.mode as AppLanguage, replaces: s.id })
          : s.kind === 'complete'
          ? await this.api.complete(this.projectId(), this.itemId(), { replaces: s.id })
          : s.kind === 'test_cases'
          ? await this.api.testCases(this.projectId(), this.itemId(), { replaces: s.id })
          : s.kind === 'improve' && s.mode
          ? await this.api.improve(this.projectId(), this.itemId(), {
              field: s.fieldKeys[0],
              text: this.text(s.original[s.fieldKeys[0]]),
              mode: s.mode as ImproveMode,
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
