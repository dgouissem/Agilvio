import { firstValueFrom } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, DestroyRef, effect, HostListener, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { LANGUAGE_CODES, localeOf, type AppLanguage } from '../../core/languages';
import { injectLanguageOptions } from '../../core/language-options';
import type { ProjectMember } from '../../core/api.models';
import { AiApi } from '../../core/ai.api';
import { ApprovalsApi, type Approvers } from '../../core/approvals.api';
import { CommentsApi, type ItemComment, type NewComment } from '../../core/comments.api';
import { CompanyStore } from '../../core/company.store';
import { ItemsApi } from '../../core/items.api';
import { TicketNumberPipe } from '../../core/ticket-number.pipe';
import { TicketsApi, type ItemTicket } from '../../core/tickets.api';
import { TicketPanel } from './ticket-panel';
import { GitHubPanel } from './github-panel';
import { CodePanel } from './code-panel';
import type { CheckFinding, CheckResult, DerivedOption, FieldContext, FieldDefinition, FormDefinition, ItemDetail, ItemFileInfo, ItemSummary, LinkCheck } from '../../core/items.models';
import { errorKey, ProjectsApi } from '../../core/projects.api';
import { TITLE_KEY } from './ai-values';
import { AiPanel } from './ai-panel';
import { Autosaver, type SaveOutcome } from './autosave';
import { ApprovalProblems } from './approval-problems';
import { RecordsPanel } from './records-panel';
import { TracePanel } from './trace-panel';
import { ReviewPanel } from './review-panel';
import { Comments } from './comments';
import { FormField } from './form-field';
import { ExportDialog, type ExportDialogData } from '../exports/export-dialog';
import { HandoffDialog, type HandoffDialogData } from '../handoff/handoff-dialog';
import { StageGuide } from '../help/stage-guide';
import { CopyCasesDialog, type CopyCasesData } from './copy-cases-dialog';
import { QaTools } from './qa-tools';
import { MoveDialog, type MoveDialogData } from './move-dialog';
import { NewItemDialog, type NewItemData } from './new-item-dialog';
import { LocalDatePipe } from '../../core/local-format.pipes';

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
  imports: [TicketPanel, TicketNumberPipe, CodePanel, QaTools, GitHubPanel, AiPanel, StageGuide, ApprovalProblems, Comments, LocalDatePipe, FormField, MatButtonModule, MatFormFieldModule, MatInputModule, MatProgressBarModule, MatSelectModule, RecordsPanel, RouterLink, ReviewPanel, TracePanel, TranslocoDirective],
  templateUrl: './item-page.html',
  styleUrl: './item-page.scss',
})
export class ItemPage {
  /** Route parameters. */
  readonly id = input.required<string>();
  readonly itemId = input.required<string>();
  /** A comment to open and highlight, from a notification. */
  readonly comment = input<string>();

  private readonly items = inject(ItemsApi);
  private readonly projects = inject(ProjectsApi);
  private readonly store = inject(CompanyStore);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);
  private readonly commentsApi = inject(CommentsApi);
  private readonly approvalsApi = inject(ApprovalsApi);
  private readonly aiApi = inject(AiApi);
  private readonly ticketsApi = inject(TicketsApi);
  private readonly transloco = inject(TranslocoService);

  protected readonly tagsField = TAGS;
  protected readonly contributorsField = CONTRIBUTORS;
  protected readonly languages = injectLanguageOptions(LANGUAGE_CODES);

  protected readonly detail = signal<ItemDetail | null>(null);
  /** US-605: the item's ticket in the project's tool. */
  protected readonly ticket = signal<ItemTicket | null>(null);
  protected readonly me = computed(() => this.store.me()?.user.id ?? null);
  protected readonly members = signal<ProjectMember[]>([]);
  protected readonly choiceLists = signal<Record<string, readonly string[]>>({});
  protected readonly loadError = signal<string | null>(null);

  protected readonly title = signal('');
  protected readonly ownerId = signal('');
  protected readonly contributorIds = signal<string[]>([]);
  protected readonly contentLanguage = signal<AppLanguage>('en');
  protected readonly tags = signal<string[]>([]);
  protected readonly data = signal<Record<string, unknown>>({});
  protected readonly revision = signal(0);

  protected readonly files = signal<ItemFileInfo[]>([]);
  /** Last answer of each design link (US-903). */
  protected readonly linkChecks = signal<Record<string, LinkCheck>>({});
  /** Choices from linked items; asked again when a parent link is saved. */
  protected readonly options = signal<Record<string, DerivedOption[]>>({});
  private optionsFor = '';
  protected readonly autosave = new Autosaver(() => this.saveNow());
  /** Why the last save failed, when the server said (shown with the indicator). */
  protected readonly problem = signal<{ key: string; params?: Record<string, string> } | null>(null);
  protected readonly fieldErrors = signal<FieldErrors>({});

  /** AI help is on here (from the AI panel); check results can be explained in plain words (US-514). */
  protected readonly aiAvailable = signal(false);
  protected readonly explanations = signal<Record<string, string>>({});
  protected readonly explaining = signal(false);
  protected readonly explainError = signal<string | null>(null);

  /** The last "Check" result (US-209); Submit will run the same checks. */
  protected readonly checkResult = signal<CheckResult | null>(null);
  protected readonly checking = signal(false);
  protected readonly checkFailed = signal(false);
  /** Submit stopped on warnings: the comment, until the person submits anyway. */
  protected readonly pendingSubmit = signal<{ comment: string } | null>(null);
  protected readonly moving = signal(false);
  protected readonly moveError = signal<string | null>(null);

  /** Comments on the item and its fields (US-215). */
  protected readonly comments = signal<ItemComment[]>([]);
  protected readonly commentError = signal<string | null>(null);

  /** Who is, or would be, asked to approve (US-301); problems block Submit (US-305). */
  protected readonly approvers = signal<Approvers | null>(null);
  protected readonly canComment = computed(() => this.detail()?.permissions.includes('comment') ?? false);
  protected readonly people = computed(() => this.members().map((m) => ({ id: m.id, displayName: m.displayName })));
  /** The field holding the highlighted comment, opened on arrival. */
  protected readonly highlightField = computed(() => {
    const target = this.comments().find((c) => c.id === this.comment());
    const root = target?.parentId ? this.comments().find((c) => c.id === target.parentId) : target;
    return root?.field ?? null;
  });
  private readonly byField = computed(() => {
    const map = new Map<string | null, ItemComment[]>();
    for (const c of this.comments()) {
      const root = c.parentId ? this.comments().find((p) => p.id === c.parentId) : c;
      const key = root?.field ?? null;
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    return map;
  });
  /** The draft changed since the check: its list may be out of date. */
  protected readonly checkStale = computed(() => {
    const result = this.checkResult();
    return !!result && (result.revision !== this.revision() || this.autosave.state() === 'waiting' || this.autosave.state() === 'saving');
  });
  /** Fields with a finding, highlighted in the form. */
  protected readonly flagged = computed(() => {
    const result = this.checkResult();
    const out: Record<string, 'error' | 'warning'> = {};
    for (const w of result?.warnings ?? []) out[w.field] = 'warning';
    for (const e of result?.errors ?? []) out[e.field] = 'error';
    return out;
  });

  protected readonly context = computed<FieldContext>(() => ({
    members: this.members().map((m) => ({ id: m.id, displayName: m.displayName })),
    lists: this.detail()?.lists ?? {},
    linkable: this.detail()?.linkable ?? {},
    choiceLists: this.choiceLists(),
    options: this.options(),
    data: this.data(),
    files: this.files(),
    upload: (file) => this.upload(file),
    openFile: (fileId) => this.openFile(fileId),
    linkChecks: this.linkChecks(),
    checkLink: this.detail()?.canEdit ? (url) => this.checkLink(url) : undefined,
  }));
  protected readonly readonly = computed(() => !this.detail()?.canEdit);
  /** The saved parent links: records of parents show here too (US-407). */
  protected readonly parentLinks = signal('');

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
    this.checkResult.set(null);
    this.explanations.set({});
    this.pendingSubmit.set(null);
    this.moveError.set(null);
    this.autosave.reset();
    try {
      const [detail, members, choices] = await Promise.all([
        this.items.get(projectId, itemId),
        this.projects.members(projectId),
        this.items.choices(),
      ]);
      if (projectId !== this.id() || itemId !== this.itemId()) return;
      void this.loadComments();
      void this.loadApprovers();
      this.members.set(members);
      this.choiceLists.set(choices);
      this.show(detail);
      void this.loadTicket(projectId, itemId, detail.form.key);
      void this.loadLinkChecks(projectId, itemId, detail.form);
    } catch (e) {
      this.loadError.set(errorKey(e));
    }
  }

  /** A link or a decision on an edit made in the tool: the item may have a new draft. */
  protected async ticketChanged() {
    await this.load();
  }

  private async loadTicket(projectId: string, itemId: string, stage: string) {
    this.ticket.set(null);
    // Plans and implementation records show the plan's tasks (US-1106, US-1406), QA validations their defects (US-1505).
    if (!['epic', 'feature', 'user_story', 'development_preparation', 'implementation', 'qa_validation'].includes(stage)) return;
    try {
      const ticket = await this.ticketsApi.forItem(projectId, itemId);
      if (projectId === this.id() && itemId === this.itemId()) this.ticket.set(ticket);
    } catch {
      // The link is extra: the item page works without it.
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
    this.options.set(detail.options ?? {});
    this.optionsFor = this.linkValues();
    this.parentLinks.set(this.linkValues(true));
    this.autosave.savedAt.set(detail.version.updatedAt);
  }

  /** The link fields' values: when they change, the choices they offer change. */
  private linkValues(always = false) {
    const form = this.detail()?.form;
    if (!form || (!always && !form.fields.some((f) => f.type === 'derived_choice'))) return '';
    const data = this.data();
    return JSON.stringify(form.fields.filter((f) => f.type === 'link').map((f) => data[f.key] ?? null));
  }

  private async refreshOptions() {
    const links = this.linkValues();
    if (links === this.optionsFor) return;
    this.optionsFor = links;
    try {
      this.options.set(await this.items.options(this.id(), this.itemId()));
    } catch {
      // The choices stay as they were; the next save asks again.
      this.optionsFor = '';
    }
  }

  /** Starts a Feature from this Epic, a story from this Feature... (US-406). */
  protected startChild(stage: string) {
    const data: NewItemData = { projectId: this.id(), stage, parentId: this.itemId() };
    this.dialog
      .open(NewItemDialog, { data })
      .afterClosed()
      .subscribe((item?: ItemSummary) => {
        if (item) void this.router.navigate(['/projects', this.id(), 'items', item.id]);
      });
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

  /** How many test cases the last copy added, shown next to the button. */
  protected readonly copied = signal<number | null>(null);

  /** Adds the test cases of another Feature's strategy at the end (US-1204); saved like typing. */
  protected async copyCases() {
    const data: CopyCasesData = { projectId: this.id(), itemId: this.itemId() };
    const cases = await firstValueFrom(this.dialog.open<CopyCasesDialog, CopyCasesData, Record<string, unknown>[]>(CopyCasesDialog, { data }).afterClosed());
    if (!cases?.length) return;
    const current = this.data()['test_cases'];
    this.setField('test_cases', [...(Array.isArray(current) ? current : []), ...cases.map((c) => ({ ...c }))]);
    this.copied.set(cases.length);
  }

  /** What the person accepted from an AI suggestion: saved like their own typing (US-508). */
  protected applyAi(values: Record<string, unknown>) {
    this.data.update((d) => ({ ...d, ...values }));
    this.autosave.changed();
  }

  /**
   * An accepted translation (US-515): an approved item is reopened first so
   * the translation becomes a new draft version; then the text, title and
   * language are saved like the person's own typing.
   */
  protected async applyTranslation(t: { values: Record<string, unknown>; contentLanguage: AppLanguage; newVersion: boolean }) {
    if (t.newVersion) {
      await this.move(() => this.items.reopen(this.id(), this.itemId(), this.transloco.translate('aiHelp.translate.reopenComment')));
      if (this.moveError() || !this.detail()?.canEdit) return;
    }
    const { [TITLE_KEY]: title, ...values } = t.values;
    if (typeof title === 'string' && title.trim()) this.title.set(title);
    this.contentLanguage.set(t.contentLanguage);
    this.applyAi(values);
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
      void this.refreshOptions();
      this.parentLinks.set(this.linkValues(true));
      return { ok: true, savedAt: result.savedAt };
    } catch (e) {
      const body =
        e instanceof HttpErrorResponse
          ? (e.error as { code?: string; fields?: { field: string; code?: string }[]; savedBy?: string | null; savedAt?: string })
          : null;
      if (body?.code === 'DRAFT_CHANGED') {
        const time = body.savedAt ? new Date(body.savedAt).toLocaleTimeString(localeOf(this.transloco.getActiveLang()), { timeStyle: 'short' }) : '';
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

  /** Saves what is pending, then runs the checks on the saved draft. */
  protected async runCheck() {
    this.checking.set(true);
    this.checkFailed.set(false);
    try {
      if (!this.readonly()) await this.autosave.flush();
      this.checkResult.set(await this.items.check(this.id(), this.itemId()));
      this.explanations.set({});
    } catch {
      this.checkFailed.set(true);
    } finally {
      this.checking.set(false);
    }
  }

  /** US-514: each check result in plain words, shown under it. */
  protected async explainChecks(result: CheckResult) {
    const findings = [
      ...result.errors.map((f) => ({ check: f.check, field: f.field, severity: 'error' as const })),
      ...result.warnings.map((f) => ({ check: f.check, field: f.field, severity: 'warning' as const })),
    ];
    this.explaining.set(true);
    this.explainError.set(null);
    try {
      const res = await this.aiApi.explainChecks(this.id(), this.itemId(), this.transloco.getActiveLang(), findings);
      const out: Record<string, string> = {};
      findings.forEach((f, i) => {
        const text = res.explanations[i];
        if (text) out[`${f.check}|${f.field}`] = text;
      });
      this.explanations.set(out);
    } catch (e) {
      this.explainError.set(errorKey(e));
    } finally {
      this.explaining.set(false);
    }
  }

  /** Submit (US-211): saves, asks for a comment, then the API runs the checks. */
  protected async submit() {
    if (!(await this.saved())) return;
    const comment = await this.ask({ move: 'submit', required: false, maxLength: 2000 });
    if (comment === undefined) return;
    await this.sendSubmit(comment, false);
  }

  /** After the person read the warnings. */
  protected async submitAnyway() {
    const pending = this.pendingSubmit();
    if (pending) await this.sendSubmit(pending.comment, true);
  }

  private async sendSubmit(comment: string, acceptWarnings: boolean) {
    await this.move(
      () => this.items.submit(this.id(), this.itemId(), { revision: this.revision(), comment: comment || undefined, acceptWarnings }),
      (body) => {
        if (body?.code === 'NO_ELIGIBLE_APPROVER') {
          void this.loadApprovers();
          this.moveError.set('errors.NO_ELIGIBLE_APPROVER');
          setTimeout(() => document.getElementById('approvers-heading')?.scrollIntoView({ block: 'center' }), 200);
          return true;
        }
        if (body?.code !== 'CHECKS_FAILED' && body?.code !== 'CHECKS_WARNINGS') return false;
        this.checkResult.set({ revision: this.revision(), errors: body.errors ?? [], warnings: body.warnings ?? [] });
        this.pendingSubmit.set(body.code === 'CHECKS_WARNINGS' ? { comment } : null);
        return true;
      },
    );
  }

  protected async withdraw() {
    const comment = await this.ask({ move: 'withdraw', required: false, maxLength: 2000 });
    if (comment !== undefined) await this.move(() => this.items.withdraw(this.id(), this.itemId(), comment || undefined));
  }

  /** Reopen (US-213): a new draft version; the approved one stays on record. */
  protected async reopen() {
    const comment = await this.ask({ move: 'reopen', required: false, maxLength: 2000 });
    if (comment !== undefined) await this.move(() => this.items.reopen(this.id(), this.itemId(), comment || undefined));
  }

  /** Blocked (US-212): needs a reason. */
  protected async block() {
    const reason = await this.ask({ move: 'block', required: true, maxLength: 500 });
    if (reason) await this.move(() => this.items.block(this.id(), this.itemId(), reason));
  }

  protected async unblock() {
    await this.move(() => this.items.unblock(this.id(), this.itemId()));
  }

  /** Markdown export of this item (US-415). */
  protected exportItem() {
    const d = this.detail();
    if (!d) return;
    const data: ExportDialogData = { projectId: this.id(), itemId: d.item.id, itemCode: d.item.code };
    this.dialog.open(ExportDialog, { data });
  }

  /** Agent hand-off package of the approved version (US-520). */
  protected handOff() {
    const d = this.detail();
    if (!d) return;
    const data: HandoffDialogData = { projectId: this.id(), itemId: d.item.id, itemCode: d.item.code, contentLanguage: this.contentLanguage() };
    this.dialog.open(HandoffDialog, { data });
  }

  private ask(data: MoveDialogData): Promise<string | undefined> {
    return firstValueFrom(this.dialog.open<MoveDialog, MoveDialogData, string>(MoveDialog, { data }).afterClosed());
  }

  /** Pending changes are saved first; a move needs the latest draft. */
  private async saved() {
    if (this.readonly()) return true;
    await this.autosave.flush();
    return !this.autosave.hasUnsaved && this.autosave.state() !== 'conflict' && this.autosave.state() !== 'invalid';
  }

  /** Runs a move, then shows the item as it now is. */
  private async move(
    call: () => Promise<unknown>,
    handle?: (body: { code?: string; errors?: CheckFinding[]; warnings?: CheckFinding[] } | null) => boolean,
  ) {
    this.moving.set(true);
    this.moveError.set(null);
    try {
      await call();
      await this.load();
    } catch (e) {
      const body = e instanceof HttpErrorResponse ? (e.error as { code?: string; errors?: CheckFinding[]; warnings?: CheckFinding[] }) : null;
      if (!handle?.(body)) this.moveError.set(errorKey(e));
    } finally {
      this.moving.set(false);
    }
  }

  private async loadApprovers() {
    try {
      this.approvers.set(await this.approvalsApi.forItem(this.id(), this.itemId()));
    } catch {
      this.approvers.set(null);
    }
  }

  protected commentsFor(field: string | null) {
    return this.byField().get(field) ?? [];
  }

  private async loadComments() {
    try {
      this.comments.set(await this.commentsApi.list(this.id(), this.itemId()));
      this.commentError.set(null);
      const target = this.comment();
      if (target) setTimeout(() => document.getElementById(`comment-${target}`)?.scrollIntoView({ block: 'center' }), 300);
    } catch (e) {
      this.commentError.set(errorKey(e));
    }
  }

  protected async addComment(event: { comment: NewComment; done: (ok: boolean) => void }) {
    try {
      const added = await this.commentsApi.add(this.id(), this.itemId(), event.comment);
      this.comments.update((list) => [...list, added]);
      event.done(true);
    } catch {
      event.done(false);
    }
  }

  protected async resolveComment(event: { id: string; resolved: boolean }) {
    try {
      const updated = await this.commentsApi.setResolved(this.id(), this.itemId(), event.id, event.resolved);
      this.comments.update((list) => list.map((c) => (c.id === updated.id ? updated : c)));
      this.commentError.set(null);
    } catch (e) {
      this.commentError.set(errorKey(e));
    }
  }

  protected findingKey(finding: CheckFinding) {
    return finding.check === 'required' ? 'checks.required' : `checks.${this.detail()!.form.key}.${finding.check}`;
  }

  protected findingLabel(finding: CheckFinding) {
    return `forms.${this.detail()!.form.key}.fields.${finding.field}.label`;
  }

  /** Takes the person to the field a finding points to. */
  protected goTo(finding: CheckFinding) {
    const host = document.getElementById(`field-${finding.field}`);
    if (!host) return;
    host.scrollIntoView({ behavior: 'smooth', block: 'center' });
    host.querySelector<HTMLElement>('input, textarea, mat-select, button, [tabindex]')?.focus({ preventScroll: true });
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

  /** Forms with an outside-link table (the design form) show each link's last answer. */
  private async loadLinkChecks(projectId: string, itemId: string, form: FormDefinition) {
    this.linkChecks.set({});
    if (!form.fields.some((f) => f.type === 'repeatable' && f.columns.some((c) => c.key === 'url'))) return;
    try {
      const { checks } = await this.items.linkChecks(projectId, itemId);
      if (projectId === this.id() && itemId === this.itemId()) this.linkChecks.set(Object.fromEntries(checks.map((c) => [c.url, c])));
    } catch {
      // The answers are a help; the form works without them.
    }
  }

  private async checkLink(url: string): Promise<LinkCheck> {
    // The link must be saved before the platform may call it.
    await this.autosave.flush();
    const answer = await this.items.checkLink(this.id(), this.itemId(), url);
    this.linkChecks.update((all) => ({ ...all, [answer.url]: answer }));
    return answer;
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
