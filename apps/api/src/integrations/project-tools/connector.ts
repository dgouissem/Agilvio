import { BadGatewayException } from '@nestjs/common';
import type { TenantContext } from '../../common/request-context.js';
import type { Covered } from './covered.js';
import type { PlanTask } from './tasks.js';
import type { RunDefect } from './defects.js';
import type { MappedField, PriorityMapping, SyncedStage, ToolProjectDetails, TypeMapping } from './mapping.js';
import type { ProjectTool } from './tools.js';

/**
 * F18.2: what each project tool adds to the platform. The services in this
 * folder decide what is sent and when, keep the links and compare what comes
 * back; a connector only knows how its tool stores a ticket. Every connector
 * passes test/connector-contract.ts (US-1808).
 */

/** An approved item, as every connector gets it. */
export interface ApprovedItem {
  id: string;
  projectId: string;
  code: string;
  title: string;
  stage: SyncedStage;
  version: number;
  language: 'en' | 'fr';
  tags: string[];
  data: Record<string, unknown>;
  /** F21.2: the requirements and use cases its ticket shows. */
  covered?: Covered;
}

/** The label that finds an item's ticket again, even if the platform lost track (US-611). */
export const identityTag = (itemId: string) => `dp-${itemId}`;
/** Put on a ticket whose task or defect was dropped, when it cannot be moved to a removed state (US-1107). */
export const REMOVED_TAG = 'dp-removed';

/** The tool's project a platform project is mapped to. */
export interface MappedProject {
  id: string;
  name: string;
  area: string | null;
  /** US-2002: the board its tickets are also placed on. */
  board?: string | null;
}

/** What the tool is in charge of (US-608); names only, never emails. */
export interface Board {
  state: string | null;
  /** Finished, when the tool says so itself; left out: judged by the state's name. */
  done?: boolean | null;
  sprint: string | null;
  assignee: string | null;
  effort: number | null;
  remainingWork: number | null;
}

/** A ticket as the tool has it now. */
export interface Ticket {
  id: string;
  /** The id it was asked for by, when the tool gave it a new one since (moved, or the project's key renamed). */
  foundAs?: string;
  /** Grows with every change: a revision number, or the time of the last change. */
  rev: number;
  type: string;
  /** The id or name of the tool's project it is in. */
  project: string;
  changedAt: Date | null;
  changedBy: string | null;
  board: Board;
  /** The platform's fields as the tool holds them, by the mapping given when it was read. */
  values: Partial<Record<MappedField, unknown>>;
}

export interface SendItem {
  item: ApprovedItem;
  /** Address of the item on the platform. */
  link: string;
  mapping: TypeMapping & { type: string };
  priorities: PriorityMapping | null;
  parentId: string | null;
  /** The parent's code, when the parent's stage is only a label in the tool. */
  parentLabel: string | null;
  /** The ticket to update; null: a new one. */
  ticketId: string | null;
}

interface SendPart {
  type: string;
  /** Finds the ticket again after a stop mid-job. */
  label: string;
  parentId: string;
  ticketId: string | null;
  link: string;
  language: 'en' | 'fr';
}
export interface SendTask extends SendPart {
  task: PlanTask;
  plan: { code: string; version: number };
  /** The platform moved it to a removed state before; the plan has it again. */
  wasRemoved: boolean;
}
export interface SendDefect extends SendPart {
  defect: RunDefect;
  run: { code: string; build: string | null; environment: string | null };
}

/** One signed-in visit to a company's project in the tool. */
export interface ToolSession {
  /** The type's exact name in the tool; null: the project no longer has it. */
  type(name: string): Promise<string | null>;
  /** The tickets that still exist; the mapping says which fields to read. */
  read(ids: string[], mappingOf?: (id: string) => TypeMapping): Promise<Ticket[]>;
  /**
   * What changed in the project since then: the revision by ticket id. Lets the read-back ask only for
   * those, for a tool that counts what is read. Null: too much to tell, read all. Called at every
   * read-back, with null when all is read anyway: a tool short of its allowance makes it wait here.
   */
  changedSince?(since: Date | null): Promise<Map<string, number> | null>;
  /** The oldest ticket carrying exactly this label. */
  find(label: string): Promise<string | null>;
  /** `sent`: the platform's values as written, to compare with later; `skipped`: fields the type does not have. */
  sendItem(input: SendItem): Promise<{ ticket: Ticket; sent: Partial<Record<MappedField, unknown>>; skipped: string[] }>;
  sendTask(input: SendTask): Promise<Ticket>;
  sendDefect(input: SendDefect): Promise<Ticket>;
  /** Marks a dropped ticket, never deletes it: by a removed state of its type (when allowed), else by REMOVED_TAG. */
  markRemoved(id: string, type: string, how: 'state_or_tag' | 'tag'): Promise<'state' | 'tag'>;
  /** False: the ticket had the label already. */
  addLabel(ids: string[], label: string): Promise<{ added: number; upToDate: number }>;
  url(id: string): string;
}

export interface ToolFailure {
  code: string;
  message: string;
  /** Busy or out of reach: tried again on its own. */
  retryable: boolean;
  /** Not before this: the tool asked to wait, or it needs time to show what it did. */
  retryAfterSeconds?: number;
  /** A ticket may have been made: no other send of the item before the next try, or there could be two. */
  holdItem?: boolean;
}

export interface ToolConnector {
  readonly tool: ProjectTool;
  /** Projects can be mapped, but nothing is sent or read yet: `open` is not built. */
  readonly mapsOnly?: boolean;
  /** The company's projects in the tool, to pick from. */
  projects(ctx: TenantContext): Promise<{ id: string; name: string }[]>;
  describe(ctx: TenantContext, toolProjectId: string): Promise<ToolProjectDetails>;
  open(ctx: TenantContext, project: MappedProject): Promise<ToolSession>;
  /** An error of this tool's own calls; null: not one of its errors. */
  failure(e: unknown): ToolFailure | null;
  /** What a person types to link a ticket, as the tool's id; null: it cannot be one. */
  ticketId(typed: string): string | null;
  /** Readable text of a long value, to show it and to compare it whatever its markup. */
  plainText(value: unknown): string;
  /** From the company's connection settings: its address, and a project's page in the tool. */
  site(settings: unknown): string | null;
  projectUrl(settings: unknown, project: { id: string; name: string }): string | null;
}

/** Turns a tool's failure into an answer the screen can explain. */
export function answerFailure(connector: ToolConnector, e: unknown): never {
  const f = connector.failure(e);
  // A refusal of a sync job; on a screen the person just tries again.
  if (f) throw new BadGatewayException({ code: f.code.replace(/_REJECTED$/, '_ERROR'), message: f.message });
  throw e;
}
