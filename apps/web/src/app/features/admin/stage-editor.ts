import { Component, computed, inject, input, OnInit, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import type { RuleStep, StageRules, StageSettings } from '../../core/approvals.api';
import { ruleSentence } from './rule-sentence';

export const PROJECT_ROLES = [
  'requester',
  'product_owner',
  'sponsor',
  'business_analyst',
  'solution_architect',
  'scrum_master',
  'ux_designer',
  'tech_lead',
  'developer',
  'qa_engineer',
  'devops_engineer',
  'stakeholder',
  'release_owner',
];

/** One step as the form edits it. */
export interface StepModel {
  kind: 'role' | 'person';
  role: string;
  userId: string;
  everyone: boolean;
  minCount: number;
  afterPrevious: boolean;
  /** '' for nobody, 'role:<key>' or 'user:<id>'. */
  standIn: string;
}

export function toModel(step: RuleStep): StepModel {
  return {
    kind: step.userId ? 'person' : 'role',
    role: step.role ?? 'product_owner',
    userId: step.userId ?? '',
    everyone: step.everyone,
    minCount: step.minCount,
    afterPrevious: step.afterPrevious,
    standIn: step.standInRole ? `role:${step.standInRole}` : step.standInUserId ? `user:${step.standInUserId}` : '',
  };
}

export function fromModel(m: StepModel, index: number): RuleStep {
  const person = m.kind === 'person';
  return {
    role: person ? null : m.role,
    userId: person ? m.userId || null : null,
    everyone: person ? false : m.everyone,
    minCount: person || m.everyone ? 1 : Math.max(1, Math.floor(m.minCount) || 1),
    afterPrevious: index === 0 ? false : m.afterPrevious,
    standInRole: m.standIn.startsWith('role:') ? m.standIn.slice(5) : null,
    standInUserId: m.standIn.startsWith('user:') ? m.standIn.slice(5) : null,
  };
}

/** Edit one stage's steps and settings (US-307). The sentence updates as you edit. */
@Component({
  selector: 'app-stage-editor',
  imports: [FormsModule, MatButtonModule, MatCheckboxModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslocoDirective],
  templateUrl: './stage-editor.html',
  styleUrl: './admin.scss',
})
export class StageEditor implements OnInit {
  readonly rules = input.required<StageRules>();
  readonly people = input.required<{ id: string; displayName: string }[]>();
  readonly busy = input(false);
  readonly saved = output<StageSettings & { steps: RuleStep[] }>();
  readonly cancelled = output<void>();

  protected readonly roles = PROJECT_ROLES;
  protected readonly steps = signal<StepModel[]>([]);
  protected settings: StageSettings = { reasonToReject: true, reasonForChanges: true, reasonToApprove: false, reviewDays: 5 };
  /** Bumped on every change so the sentence follows the form. */
  private readonly changed = signal(0);

  private readonly transloco = inject(TranslocoService);
  private readonly lang = toSignal(this.transloco.langChanges$);

  ngOnInit() {
    const r = this.rules();
    this.steps.set(r.steps.map(toModel));
    this.settings = { reasonToReject: r.reasonToReject, reasonForChanges: r.reasonForChanges, reasonToApprove: r.reasonToApprove, reviewDays: r.reviewDays };
  }

  protected readonly names = computed(() => Object.fromEntries(this.people().map((p) => [p.id, p.displayName])));

  protected readonly sentence = computed(() => {
    this.changed();
    this.lang();
    const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
    return ruleSentence(t, this.rules().stage, this.steps().map(fromModel), this.names());
  });

  protected touch() {
    this.changed.update((n) => n + 1);
  }

  protected add() {
    this.steps.update((s) => [...s, { kind: 'role', role: 'product_owner', userId: '', everyone: false, minCount: 1, afterPrevious: true, standIn: '' }]);
  }

  protected remove(i: number) {
    this.steps.update((s) => s.filter((_, j) => j !== i));
  }

  protected move(i: number, by: -1 | 1) {
    this.steps.update((s) => {
      const next = [...s];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });
  }

  protected valid() {
    this.changed();
    return this.steps().length > 0 && this.steps().every((s) => (s.kind === 'role' ? !!s.role : !!s.userId)) && this.settings.reviewDays >= 1 && this.settings.reviewDays <= 60;
  }

  protected save() {
    this.saved.emit({ ...this.settings, reviewDays: Math.floor(this.settings.reviewDays), steps: this.steps().map(fromModel) });
  }
}
