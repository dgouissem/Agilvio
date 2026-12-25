import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_SETTINGS } from '../app-settings';
import type { ItemStatus } from './items.models';
import type { ProjectTool } from './project-tools.api';

export type LinkType = 'relates_to' | 'depends_on' | 'duplicates' | 'replaces';

export interface TraceNode {
  id: string;
  projectId: string;
  code: string;
  title: string;
  stage: string;
  status: ItemStatus;
  /** US-1304: on stages 6 to 9, how many screens, components, tasks or test cases the item holds. */
  parts?: { kind: 'screens' | 'components' | 'tasks' | 'test_cases'; count: number };
}

export type TraceTree = TraceNode & { children: TraceTree[] };

/** Traceability of one item (US-412 to US-414). */
export interface Trace {
  item: TraceNode;
  /** Where it came from: parents, their parents... */
  up: TraceTree[];
  /** What came of it: children, their children... */
  down: TraceTree[];
  links: { id: string; type: LinkType; direction: 'out' | 'in'; item: TraceNode }[];
  /** Specification requirements no story covers yet; null for other stages. */
  uncovered: { specId: string; specCode: string; id: string; text: string }[] | null;
  /** US-2103: use cases no story covers yet, on a specification and its Feature; null for other stages. */
  uncoveredUseCases?: { specId: string; specCode: string; id: string; text: string }[] | null;
  /** US-905: on a story, the designs covering it, with the screens that show it and their files; null for other stages. */
  designs?: TraceDesign[] | null;
  /** US-1407: on a story, its implementation records, whether approved, and their pull requests; null for other stages. */
  implementations?: TraceImplementation[] | null;
  /** US-1005: on a functional specification, the components covering each requirement; null for other stages. */
  coverage?: { id: string; text: string; components: { itemId: string; itemCode: string; status: ItemStatus; id: string; component: string }[] }[] | null;
  /** US-1006: on a technical specification, approved requirements its components leave out; null for other stages. */
  uncoveredRequirements?: { ref: string; specCode: string; id: string; text: string }[] | null;
  /** US-1205: on a story, the test cases checking each acceptance criterion (text null: dropped from the approved story); null for other stages. */
  testCoverage?: { id: string; text: string | null; cases: TraceTestCase[] }[] | null;
  /** US-1206: on a test strategy, its cases whose criterion changed since it was approved; null for other stages. */
  casesToReview?: { id: string; title: string; criterion: string }[] | null;
  /** US-1304: on a Feature, acceptance criteria of its approved stories no test case checks; null for other stages. */
  criteriaWithoutCase?: { storyId: string; storyCode: string; featureId: string | null; ref: string; text: string }[] | null;
  /** US-1304: on a Feature, approved requirements no component of its technical specifications covers; null for other stages. */
  requirementsWithoutComponent?: { specId: string; specCode: string; ref: string; text: string }[] | null;
  /** US-906: on a Feature, its approved stories no approved design covers yet; null for other stages. */
  storiesWithoutDesign?: { id: string; code: string; title: string }[] | null;
  /** US-1704: on a Feature, approved stories with no approved implementation record. */
  storiesWithoutImplementation?: { id: string; code: string; title: string }[] | null;
  /** US-1704: on a Feature or a test run, test cases with no result in the latest run. */
  casesWithoutResult?: { strategyId: string; strategyCode: string; runId: string; runCode: string; caseId: string; title: string }[] | null;
  /** US-1704: an approved Feature no release covers yet. */
  inNoRelease?: boolean;
  /** US-1507: on a Feature or a story, its open defects, critical first; null for other stages. */
  /** US-1607: the approved releases this item went out in. */
  releasedIn?: { id: string; code: string; name: string; version: number; releasedAt: string }[];
  openDefects?: { counts: { total: number; critical: number; major: number; minor: number }; list: TraceDefect[] } | null;
  canEdit: boolean;
  /** US-708: branches and pull requests linked to the item and to each item shown, by item id. */
  code?: Record<string, TraceCode[]>;
}

export interface TraceDefect {
  run: { id: string; code: string };
  key: string;
  title: string;
  severity: 'critical' | 'major' | 'minor' | null;
  caseKey: string | null;
  /** Its bug in the project's tool. */
  ticket: { tool: ProjectTool; id: string; url: string; state: string | null } | null;
}

export interface TraceImplementation {
  id: string;
  code: string;
  title: string;
  status: ItemStatus;
  plan: { id: string; code: string };
  /** State and CI as the code search last saw them; null when the address is no longer linked. */
  pullRequests: { url: string; repository: string | null; number: number | null; title: string | null; state: string | null; ci: string | null }[];
}

export interface TraceDesign {
  id: string;
  code: string;
  title: string;
  status: ItemStatus;
  screens: { id: string; screen: string; purpose: string }[];
  links: { url: string; kind: string | null; screen: string | null }[];
}

export interface TraceTestCase {
  itemId: string;
  itemCode: string;
  status: ItemStatus;
  id: string;
  title: string;
  kind: string | null;
  /** The criterion changed in an approved story version after the strategy was approved. */
  toReview: boolean;
}

export interface TraceCode {
  kind: 'pull' | 'branch';
  repository: string;
  number: number | null;
  branch: string;
  title: string | null;
  state: string;
  url: string;
}

@Injectable({ providedIn: 'root' })
export class TraceApi {
  private readonly http = inject(HttpClient);
  private readonly api = APP_SETTINGS.apiUrl;

  private item(projectId: string, itemId: string) {
    return `${this.api}/projects/${projectId}/items/${itemId}`;
  }

  get(projectId: string, itemId: string) {
    return firstValueFrom(this.http.get<Trace>(`${this.item(projectId, itemId)}/trace`));
  }

  link(projectId: string, itemId: string, toItemId: string, type: LinkType) {
    return firstValueFrom(this.http.post<{ id: string }>(`${this.item(projectId, itemId)}/links`, { toItemId, type }));
  }

  unlink(projectId: string, itemId: string, linkId: string) {
    return firstValueFrom(this.http.delete<{ removed: boolean }>(`${this.item(projectId, itemId)}/links/${linkId}`));
  }
}
