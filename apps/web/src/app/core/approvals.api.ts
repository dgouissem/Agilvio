import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

/** Why a step of the approval rules can't be met (US-305, decision 3). */
export interface ApprovalProblem {
  position: number;
  role: string | null;
  userId: string | null;
  reason: 'NOBODY' | 'ONLY_AUTHORS' | 'NOT_ENOUGH';
  needed?: number;
  found?: number;
}

export interface ApproverStep {
  position: number;
  role: string | null;
  userId: string | null;
  needed: number;
  afterPrevious: boolean;
  approvers: { userId: string; displayName: string; standIn: boolean }[];
}

export interface Approvers {
  ruleSetVersion: number;
  steps: ApproverStep[];
  problems: ApprovalProblem[];
  /** Who can fix it: the project's admins. */
  askNames: string[];
}

export const STAGES = [
  'business_request',
  'epic',
  'feature',
  'functional_spec',
  'user_story',
  'ux_ui_design',
  'technical_spec',
  'development_preparation',
  'test_strategy',
  'implementation',
  'qa_validation',
  'acceptance_release',
] as const;
export type Stage = (typeof STAGES)[number];

/** One step of a stage's approval rules (US-301). */
export interface RuleStep {
  role: string | null;
  userId: string | null;
  everyone: boolean;
  minCount: number;
  afterPrevious: boolean;
  standInRole: string | null;
  standInUserId: string | null;
}

export interface StageSettings {
  reasonToReject: boolean;
  reasonForChanges: boolean;
  reasonToApprove: boolean;
  reviewDays: number;
}

export interface StageRules extends StageSettings {
  stage: Stage;
  steps: (RuleStep & { position: number })[];
  isDefault: boolean;
  /** The set has no rules for this stage: published before the stage existed (US-1302). */
  missing: boolean;
}

/** A company's rule set: the one in force, a past version, or the draft. */
export interface RuleSet {
  id: string;
  version: number;
  status: 'draft' | 'published';
  note: string | null;
  publishedAt: string | null;
  people: Record<string, string>;
  stages: StageRules[];
  missingStages: Stage[];
}

export interface RuleSetHistoryEntry {
  version: number;
  note: string | null;
  publishedAt: string;
  publishedBy: string | null;
  changedStages: Stage[];
}

export interface TryResult {
  ruleSetVersion: number;
  status: 'draft' | 'published';
  project: string;
  author: string;
  stages: { stage: Stage; steps: ApproverStep[]; problems: ApprovalProblem[] }[];
}

@Injectable({ providedIn: 'root' })
export class ApprovalsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  forItem(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<Approvers>(`${this.api}/projects/${projectId}/items/${itemId}/approvers`));
  }

  projectCheck(projectId: string) {
    return firstValueFrom(
      this.http.get<{ ruleSetVersion: number; missingStages: Stage[]; stages: { stage: string; problems: ApprovalProblem[] }[] }>(`${this.api}/projects/${projectId}/approval-check`),
    );
  }

  rules() {
    return firstValueFrom(this.http.get<RuleSet>(`${this.api}/approval-rules`));
  }

  /** The draft, or null when nobody is editing (the API answers with an empty body). */
  async draft(): Promise<RuleSet | null> {
    const draft = await firstValueFrom(this.http.get<RuleSet | null>(`${this.api}/approval-rules/draft`));
    return draft && draft.id ? draft : null;
  }

  /** Starts a draft; stages the rules in force lack get the default rules (US-1302). */
  startDraft() {
    return firstValueFrom(this.http.post<RuleSet>(`${this.api}/approval-rules/draft`, {}));
  }

  saveStage(stage: Stage, body: StageSettings & { steps: RuleStep[] }) {
    return firstValueFrom(this.http.put<RuleSet>(`${this.api}/approval-rules/draft/stages/${stage}`, body));
  }

  resetStage(stage: Stage) {
    return firstValueFrom(this.http.post<RuleSet>(`${this.api}/approval-rules/draft/stages/${stage}/reset`, {}));
  }

  publish(note: string) {
    return firstValueFrom(this.http.post<RuleSet>(`${this.api}/approval-rules/draft/publish`, { note }));
  }

  discard() {
    return firstValueFrom(this.http.delete<void>(`${this.api}/approval-rules/draft`));
  }

  history() {
    return firstValueFrom(this.http.get<RuleSetHistoryEntry[]>(`${this.api}/approval-rules/history`));
  }

  tryRules(body: { projectId: string; authorId: string; rules: 'draft' | 'published' }) {
    return firstValueFrom(this.http.post<TryResult>(`${this.api}/approval-rules/try`, body));
  }
}
