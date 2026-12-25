import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { ProjectTool } from './project-tools.api';

export const SYNCED_STAGES = ['epic', 'feature', 'user_story'] as const;
export type SyncedStage = (typeof SYNCED_STAGES)[number];
export const MAPPED_FIELDS = ['title', 'description', 'acceptance_criteria', 'priority', 'business_value', 'state', 'sprint', 'assignee', 'effort', 'remaining_work'] as const;
export type MappedField = (typeof MAPPED_FIELDS)[number];
export interface TypeMapping {
  /** Null: no ticket of its own; its code is a label on the tickets below it. */
  type: string | null;
  fields: Record<MappedField, string | null>;
}
export type ProjectTypes = Record<SyncedStage, TypeMapping>;
export const PRIORITIES = ['1', '2', '3', '4'] as const;
export type Priority = (typeof PRIORITIES)[number];
/** The tool's own priority for each of the platform's four, by its id. */
export type PriorityMapping = Record<Priority, string>;

export interface MappingProblem {
  /** "task" and "bug": the types plan tasks (US-1105) and QA defects (US-1505) become. */
  stage: SyncedStage | 'task' | 'bug' | 'priority' | 'area' | 'board';
  field: MappedField | Priority | null;
  code: string;
  /** The fields the problem is about. */
  names?: string;
}
export interface MappingCheck {
  /** These stop the mapping from being saved. */
  errors: MappingProblem[];
  /** Values that will not be synced. */
  warnings: MappingProblem[];
}

/** What a project admin picks on the mapping page. */
export interface MappingDraft {
  externalProjectId: string;
  /** Null for a tool without areas. */
  area: string | null;
  /** US-2002: a board the tickets are also placed on; null: none. */
  board: string | null;
  types: ProjectTypes;
  priorities: PriorityMapping;
  /** US-1105: the ticket type plan tasks become; null: not sent. */
  taskType: string | null;
  /** US-1505: the ticket type QA defects become; null: not sent. */
  bugType: string | null;
}

export interface ToolMappingState {
  /** Null: the project has no tool and the company has connected none. */
  tool: ProjectTool | null;
  connected: boolean;
  /** The company's address in the tool. */
  site: string | null;
  mapping:
    | (Omit<MappingDraft, 'priorities'> & {
        priorities: PriorityMapping | null;
        externalProjectName: string;
        boardName: string | null;
        /** Azure DevOps only. */
        process: string | null;
        processName: string | null;
        updatedAt: string;
      })
    | null;
  /** US-603: which side is in charge of each value. */
  ownership: { key: MappedField; owner: 'platform' | 'tool'; required: boolean }[];
}

export interface TicketType {
  name: string;
  referenceName: string;
  fields: { referenceName: string; name: string }[];
}

/** What one of the tool's projects offers. */
export interface ToolProjectDetails {
  project: { id: string; name: string };
  process: string | null;
  processName: string | null;
  areas: string[];
  /** Left out: this tool has no boards of its own; null: they cannot be read. */
  boards?: { id: string; name: string }[] | null;
  ticketTypes: TicketType[];
  priorities: { id: string; name: string }[];
  suggested: ProjectTypes;
  suggestedPriorities: PriorityMapping;
  suggestedTaskType: string | null;
  suggestedBugType: string | null;
  /** Values that always go to the suggested field: shown, not chosen. */
  fixedFields?: MappedField[];
  /** Values written in the description. */
  inDescription?: MappedField[];
  /** Stages that may be a label instead of a ticket. */
  labelStages?: SyncedStage[];
  readyMade: boolean;
  /** Anyone on the internet can read the tickets there. */
  public?: boolean;
  check: MappingCheck;
}

export type SyncStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'resolved';

/** One background sync (US-611/612). */
export interface SyncJob {
  id: string;
  itemId: string | null;
  item: { code: string; title: string } | null;
  /** The project tool it talks to; null for GitHub publishing and code search. */
  tool: ProjectTool | null;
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

/** US-605 and US-1807: an item's ticket in the project's tool. */
export interface ItemTicket {
  tool: ProjectTool | null;
  mapped: boolean;
  /** Items of this stage are a label on their children's tickets in this project. */
  asLabel?: boolean;
  reference: {
    system: ProjectTool;
    externalId: string;
    url: string;
    ticketType: string | null;
    sentVersion: number | null;
    sentAt: string | null;
    /** US-608: read back from the tool. */
    boardState: string | null;
    boardSprint: string | null;
    boardAssignee: string | null;
    boardEffort: number | null;
    boardRemainingWork: number | null;
    boardChangedAt: string | null;
    readAt: string | null;
    missing: boolean;
  } | null;
  lastSend: { status: SyncStatus; errorCode: string | null; createdAt: string } | null;
  /** US-609: an edit made in the tool to approved content. */
  proposal: TicketProposal | null;
  /** US-1106: a development plan's tasks on the board; null for other items. */
  tasks: TaskTicket[] | null;
  lastTasksSend: { status: SyncStatus; errorCode: string | null; createdAt: string } | null;
  /** US-1406: on an implementation record, the plan whose tasks are shown. */
  tasksPlan: { id: string; code: string } | null;
  /** US-1505 and US-1506: on a QA validation, its defects as bugs on the board. */
  defects?: DefectTicket[];
  lastDefectsSend?: { status: SyncStatus; errorCode: string | null; createdAt: string } | null;
}

/** One defect of a QA validation and its bug (US-1505, US-1506). */
export interface DefectTicket {
  defectKey: string;
  title: string;
  severity: 'critical' | 'major' | 'minor' | null;
  ticketId: string;
  url: string;
  removedAt: string | null;
  boardState: string | null;
  boardAssignee: string | null;
  readAt: string | null;
  missing: boolean;
  /** Closed on the board: the defect counts as fixed. */
  fixedOnBoard: boolean;
}

/** One task of an approved development plan and its ticket (US-1105 to US-1107). */
export interface TaskTicket {
  taskKey: string;
  title: string;
  ticketId: string;
  url: string;
  sentVersion: number;
  removedAt: string | null;
  removedHow: 'state' | 'tag' | null;
  boardState: string | null;
  boardAssignee: string | null;
  boardRemainingWork: number | null;
  readAt: string | null;
  missing: boolean;
}

export interface TicketProposal {
  id: string;
  ticketId: string;
  changedBy: string | null;
  changedAt: string | null;
  approvedVersion: number;
  fields: Partial<Record<'title' | 'description' | 'acceptance_criteria' | 'priority' | 'business_value', { sent: unknown; now: unknown }>>;
  createdAt: string;
}

export type BackfillAction = 'create' | 'update' | 'up_to_date' | 'waiting';

/** US-607: what sending the already-approved items would do. */
export interface BackfillPlan {
  tool: ProjectTool;
  externalProjectName: string;
  counts: Record<BackfillAction, number>;
  items: { id: string; code: string; title: string; stage: SyncedStage; version: number; action: BackfillAction; ticketId: string | null; url: string | null }[];
}

/** F18.2: a project's mapping to its tool, its tickets there and the background syncs, the same for every tool. */
@Injectable({ providedIn: 'root' })
export class TicketsApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  mapping(projectId: string) {
    return firstValueFrom(this.http.get<ToolMappingState>(`${this.api}/projects/${projectId}/project-tool/mapping`));
  }

  toolProjects(projectId: string) {
    return firstValueFrom(this.http.get<{ id: string; name: string }[]>(`${this.api}/projects/${projectId}/project-tool/projects`));
  }

  toolProject(projectId: string, toolProjectId: string) {
    return firstValueFrom(this.http.get<ToolProjectDetails>(`${this.api}/projects/${projectId}/project-tool/projects/${encodeURIComponent(toolProjectId)}`));
  }

  /** US-1804: the problems of a mapping, before it is saved. */
  checkMapping(projectId: string, draft: MappingDraft) {
    return firstValueFrom(this.http.post<MappingCheck>(`${this.api}/projects/${projectId}/project-tool/mapping/check`, draft));
  }

  saveMapping(projectId: string, draft: MappingDraft) {
    return firstValueFrom(this.http.put<ToolMappingState & { warnings: MappingProblem[] }>(`${this.api}/projects/${projectId}/project-tool/mapping`, draft));
  }

  removeMapping(projectId: string) {
    return firstValueFrom(this.http.delete<void>(`${this.api}/projects/${projectId}/project-tool/mapping`));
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

  forItem(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<ItemTicket>(`${this.api}/projects/${projectId}/items/${itemId}/ticket`));
  }

  backfillPreview(projectId: string) {
    return firstValueFrom(this.http.get<BackfillPlan>(`${this.api}/projects/${projectId}/project-tool/backfill`));
  }

  backfill(projectId: string) {
    return firstValueFrom(this.http.post<{ queued: number; counts: Record<BackfillAction, number> }>(`${this.api}/projects/${projectId}/project-tool/backfill`, {}));
  }

  link(projectId: string, itemId: string, ticketId: string) {
    return firstValueFrom(this.http.post<ItemTicket>(`${this.api}/projects/${projectId}/items/${itemId}/ticket/link`, { ticketId }));
  }

  decideProposal(projectId: string, itemId: string, proposalId: string, decision: 'apply' | 'keep_approved') {
    return firstValueFrom(this.http.post<{ status: string; newVersion: number | null }>(`${this.api}/projects/${projectId}/items/${itemId}/ticket/proposals/${proposalId}`, { decision }));
  }
}
