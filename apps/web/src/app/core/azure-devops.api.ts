import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';

export type AuthMethod = 'service_principal' | 'pat';

/** The company's Azure DevOps connection, without its secret (US-601). */
export interface AdoConnection {
  id: string;
  status: 'active' | 'disconnected';
  organizationUrl: string;
  authMethod: AuthMethod;
  entraTenantId: string | null;
  clientId: string | null;
  hasSecret: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
  updatedAt: string;
}

export interface ConnectRequest {
  organizationUrl: string;
  authMethod: AuthMethod;
  entraTenantId?: string;
  clientId?: string;
  secret?: string;
}

export const SYNCED_STAGES = ['epic', 'feature', 'user_story'] as const;
export type SyncedStage = (typeof SYNCED_STAGES)[number];
export const MAPPED_FIELDS = ['title', 'description', 'acceptance_criteria', 'priority', 'business_value', 'state', 'sprint', 'assignee', 'effort', 'remaining_work'] as const;
export type MappedField = (typeof MAPPED_FIELDS)[number];
export interface TypeMapping {
  type: string;
  fields: Record<MappedField, string | null>;
}
export type ProjectTypes = Record<SyncedStage, TypeMapping>;
export type ProcessKind = 'agile' | 'scrum' | 'custom';

export interface MappingCheck {
  /** "task": the type development plan tasks become (US-1105). */
  errors: { stage: SyncedStage | 'task'; field: MappedField | null; code: string }[];
  warnings: { stage: SyncedStage; field: MappedField; code: string }[];
}

export interface AdoMappingState {
  connected: boolean;
  organizationUrl: string | null;
  mapping: {
    adoProjectId: string;
    adoProjectName: string;
    areaPath: string;
    process: ProcessKind;
    processName: string;
    types: ProjectTypes;
    /** US-1105: the work item type plan tasks become; null: not sent. */
    taskType: string | null;
    /** US-1505: the work item type QA defects become; null: not sent. */
    bugType: string | null;
    updatedAt: string;
  } | null;
  /** US-603: which system is in charge of each field. */
  ownership: { key: MappedField; owner: 'platform' | 'azure_devops'; required: boolean }[];
}

export interface AdoProjectDetails {
  project: { id: string; name: string };
  process: ProcessKind;
  processName: string;
  areaPaths: string[];
  workItemTypes: { name: string; referenceName: string; fields: { referenceName: string; name: string }[] }[];
  suggested: ProjectTypes;
  suggestedTaskType: string | null;
  suggestedBugType: string | null;
  check: MappingCheck;
}

export type SyncStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'resolved';

/** One background sync (US-611/612). */
export interface SyncJob {
  id: string;
  itemId: string | null;
  item: { code: string; title: string } | null;
  kind: 'push_item' | 'pull_changes' | 'link_item' | 'publish_github' | 'publish_prompts' | 'scan_code' | 'push_tasks' | 'push_defects' | 'tag_release';
  status: SyncStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  resolutionNote: string | null;
  createdByName: string | null;
  resolvedByName: string | null;
  createdAt: string;
}

/** US-605: an item's work item in Azure DevOps. */
export interface ItemAdo {
  mapped: boolean;
  reference: {
    externalId: string;
    url: string;
    workItemType: string | null;
    sentVersion: number | null;
    sentAt: string | null;
    /** US-608: read back from Azure DevOps. */
    adoState: string | null;
    adoSprint: string | null;
    adoAssignee: string | null;
    adoEffort: number | null;
    adoRemainingWork: number | null;
    adoChangedAt: string | null;
    readAt: string | null;
    missing: boolean;
  } | null;
  lastSend: { status: SyncStatus; errorCode: string | null; createdAt: string } | null;
  /** US-609: an edit made in Azure DevOps to approved content. */
  proposal: AdoProposal | null;
  /** US-1106: a development plan's tasks on the board; null for other items. */
  tasks: AdoTask[] | null;
  lastTasksSend: { status: SyncStatus; errorCode: string | null; createdAt: string } | null;
  /** US-1406: on an implementation record, the plan whose tasks are shown. */
  tasksPlan: { id: string; code: string } | null;
  /** US-1505 and US-1506: on a QA validation, its defects as Bugs on the board. */
  defects?: AdoDefect[];
  lastDefectsSend?: { status: SyncStatus; errorCode: string | null; createdAt: string } | null;
}

/** One defect of a QA validation and its Bug (US-1505, US-1506). */
export interface AdoDefect {
  defectKey: string;
  title: string;
  severity: 'critical' | 'major' | 'minor' | null;
  workItemId: number;
  url: string;
  removedAt: string | null;
  adoState: string | null;
  adoAssignee: string | null;
  readAt: string | null;
  missing: boolean;
  /** Closed on the board: the defect counts as fixed. */
  fixedOnBoard: boolean;
}

/** One task of an approved development plan and its work item (US-1105 to US-1107). */
export interface AdoTask {
  taskKey: string;
  title: string;
  workItemId: number;
  url: string;
  sentVersion: number;
  removedAt: string | null;
  removedHow: 'state' | 'tag' | null;
  adoState: string | null;
  adoAssignee: string | null;
  adoRemainingWork: number | null;
  readAt: string | null;
  missing: boolean;
}

export interface AdoProposal {
  id: string;
  workItemId: string;
  changedBy: string | null;
  changedAt: string | null;
  approvedVersion: number;
  fields: Partial<Record<'title' | 'description' | 'acceptance_criteria' | 'priority' | 'business_value', { sent: unknown; now: unknown }>>;
  createdAt: string;
}

export type BackfillAction = 'create' | 'update' | 'up_to_date' | 'waiting';

/** US-607: what sending the already-approved items would do. */
export interface BackfillPlan {
  adoProjectName: string;
  counts: Record<BackfillAction, number>;
  items: { id: string; code: string; title: string; stage: SyncedStage; version: number; action: BackfillAction; workItemId: number | null; url: string | null }[];
}

@Injectable({ providedIn: 'root' })
export class AzureDevOpsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  connection() {
    return firstValueFrom(this.http.get<{ connection: AdoConnection | null }>(`${this.api}/tenant/azure-devops`));
  }

  connect(body: ConnectRequest) {
    return firstValueFrom(this.http.put<AdoConnection>(`${this.api}/tenant/azure-devops`, body));
  }

  test() {
    return firstValueFrom(this.http.post<{ ok: boolean; code: string | null; message: string; projects: number }>(`${this.api}/tenant/azure-devops/test`, {}));
  }

  disconnect() {
    return firstValueFrom(this.http.delete<AdoConnection>(`${this.api}/tenant/azure-devops`));
  }

  mapping(projectId: string) {
    return firstValueFrom(this.http.get<AdoMappingState>(`${this.api}/projects/${projectId}/azure-devops`));
  }

  adoProjects(projectId: string) {
    return firstValueFrom(this.http.get<{ id: string; name: string }[]>(`${this.api}/projects/${projectId}/azure-devops/projects`));
  }

  adoProject(projectId: string, adoProjectId: string) {
    return firstValueFrom(this.http.get<AdoProjectDetails>(`${this.api}/projects/${projectId}/azure-devops/projects/${adoProjectId}`));
  }

  saveMapping(projectId: string, body: { adoProjectId: string; areaPath: string; types?: ProjectTypes; taskType?: string | null; bugType?: string | null }) {
    return firstValueFrom(this.http.put<AdoMappingState & { warnings: MappingCheck['warnings'] }>(`${this.api}/projects/${projectId}/azure-devops`, body));
  }

  removeMapping(projectId: string) {
    return firstValueFrom(this.http.delete<void>(`${this.api}/projects/${projectId}/azure-devops`));
  }

  syncJobs(projectId: string, status?: SyncStatus) {
    const params: Record<string, string> = status ? { status } : {};
    return firstValueFrom(this.http.get<{ counts: Partial<Record<SyncStatus, number>>; jobs: SyncJob[] }>(`${this.api}/projects/${projectId}/sync-jobs`, { params }));
  }

  retrySync(projectId: string, jobId: string) {
    return firstValueFrom(this.http.post<SyncJob>(`${this.api}/projects/${projectId}/sync-jobs/${jobId}/retry`, {}));
  }

  resolveSync(projectId: string, jobId: string, note: string) {
    return firstValueFrom(this.http.post<SyncJob>(`${this.api}/projects/${projectId}/sync-jobs/${jobId}/resolve`, { note }));
  }

  itemAdo(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemAdo>(`${this.api}/projects/${projectId}/items/${itemId}/azure-devops`));
  }

  backfillPreview(projectId: string) {
    return firstValueFrom(this.http.get<BackfillPlan>(`${this.api}/projects/${projectId}/azure-devops/backfill`));
  }

  backfill(projectId: string) {
    return firstValueFrom(this.http.post<{ queued: number; counts: Record<BackfillAction, number> }>(`${this.api}/projects/${projectId}/azure-devops/backfill`, {}));
  }

  linkWorkItem(projectId: string, itemId: string, workItemId: number) {
    return firstValueFrom(this.http.post<ItemAdo>(`${this.api}/projects/${projectId}/items/${itemId}/azure-devops/link`, { workItemId }));
  }

  decideProposal(projectId: string, itemId: string, proposalId: string, decision: 'apply' | 'keep_approved') {
    return firstValueFrom(this.http.post<{ status: string; newVersion: number | null }>(`${this.api}/projects/${projectId}/items/${itemId}/azure-devops/proposals/${proposalId}`, { decision }));
  }
}
