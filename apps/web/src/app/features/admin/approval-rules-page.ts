import { Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatChipsModule } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { ApprovalsApi, type RuleSet, type RuleSetHistoryEntry, type RuleStep, type Stage, type StageRules, type StageSettings, type TryResult } from '../../core/approvals.api';
import { CompanyStore } from '../../core/company.store';
import { errorKey } from '../../core/projects.api';
import { ApprovalProblems } from '../items/approval-problems';
import { PeopleApi, type CompanyMember } from './people.api';
import { ruleSentence } from './rule-sentence';
import { StageEditor } from './stage-editor';
import { LocalDatePipe } from '../../core/local-format.pipes';

type Message = { kind: 'saved' | 'error'; key: string; params?: Record<string, unknown> };

/**
 * Tenant admin: the approval-rules editor (Epic 3, F3.2). Overview in plain
 * sentences (US-306), edit a stage (US-307), Try it (US-308), publish with a
 * note and history (US-309), reset a stage to the default (US-310).
 */
@Component({
  selector: 'app-approval-rules-page',
  imports: [
    LocalDatePipe,
    FormsModule,
    MatButtonModule,
    MatChipsModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslocoDirective,
    ApprovalProblems,
    StageEditor,
  ],
  templateUrl: './approval-rules-page.html',
  styleUrl: './admin.scss',
})
export class ApprovalRulesPage {
  protected readonly store = inject(CompanyStore);
  private readonly api = inject(ApprovalsApi);
  private readonly peopleApi = inject(PeopleApi);
  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$);

  protected readonly inForce = signal<RuleSet | null>(null);
  protected readonly draft = signal<RuleSet | null>(null);
  protected readonly history = signal<RuleSetHistoryEntry[]>([]);
  protected readonly people = signal<CompanyMember[]>([]);
  protected readonly editing = signal<Stage | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<Message | null>(null);
  protected note = '';

  /** What the overview shows: the draft when there is one. */
  protected readonly shown = computed(() => this.draft() ?? this.inForce());
  protected readonly activePeople = computed(() => this.people().filter((p) => p.status === 'active'));
  protected readonly editingRules = computed(() => this.shown()?.stages.find((s) => s.stage === this.editing()) ?? null);

  protected tryProject = '';
  protected tryAuthor = '';
  protected tryRules: 'draft' | 'published' = 'draft';
  protected readonly tried = signal<TryResult | null>(null);

  constructor() {
    effect(() => {
      if (this.store.activeCompany()?.tenantAdmin) void this.load();
    });
  }

  protected sentence(stage: StageRules, people: Record<string, string>) {
    this.lang();
    const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
    return ruleSentence(t, stage.stage, stage.steps, people);
  }

  protected stageNames(stages: Stage[]) {
    return stages.map((s) => this.transloco.translate(`items.stages.${s}`)).join(', ');
  }

  private async load() {
    try {
      const [inForce, draft, history, people] = await Promise.all([this.api.rules(), this.api.draft(), this.api.history(), this.peopleApi.list()]);
      this.inForce.set(inForce);
      this.draft.set(draft);
      this.history.set(history);
      this.people.set(people);
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    }
  }

  private async run(work: () => Promise<Message | null>) {
    this.busy.set(true);
    this.message.set(null);
    try {
      this.message.set(await work());
    } catch (e) {
      this.message.set({ kind: 'error', key: errorKey(e) });
    } finally {
      this.busy.set(false);
    }
  }

  protected save(stage: Stage, body: StageSettings & { steps: RuleStep[] }) {
    return this.run(async () => {
      this.draft.set(await this.api.saveStage(stage, body));
      this.editing.set(null);
      this.tried.set(null);
      return { kind: 'saved', key: 'rulesEditor.saved' };
    });
  }

  protected reset(stage: Stage) {
    return this.run(async () => {
      this.draft.set(await this.api.resetStage(stage));
      this.editing.set(null);
      this.tried.set(null);
      return { kind: 'saved', key: 'rulesEditor.resetDone', params: { stage: this.transloco.translate(`items.stages.${stage}`) } };
    });
  }

  /** US-1302: a draft with the default rules for the stages the rules in force lack. */
  protected startDraft() {
    return this.run(async () => {
      this.draft.set(await this.api.startDraft());
      this.tried.set(null);
      return null;
    });
  }

  protected publish() {
    return this.run(async () => {
      const published = await this.api.publish(this.note.trim());
      this.note = '';
      this.draft.set(null);
      this.inForce.set(published);
      this.history.set(await this.api.history());
      this.tried.set(null);
      return { kind: 'saved', key: 'rulesEditor.published', params: { version: published.version } };
    });
  }

  protected discard() {
    return this.run(async () => {
      await this.api.discard();
      this.draft.set(null);
      this.editing.set(null);
      this.tried.set(null);
      return { kind: 'saved', key: 'rulesEditor.discarded' };
    });
  }

  protected tryIt() {
    return this.run(async () => {
      this.tried.set(await this.api.tryRules({ projectId: this.tryProject, authorId: this.tryAuthor, rules: this.tryRules }));
      return null;
    });
  }
}
