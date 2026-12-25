import type { AppConfig } from '../../config.js';
import type { AdfDoc } from './adf.js';
import type { JiraField, JiraIssueType } from './model.js';

export type JiraErrorCode =
  | 'JIRA_NOT_CONFIGURED'
  /** The company has to approve the app again: its keys ran out or were withdrawn. */
  | 'JIRA_APPROVAL_NEEDED'
  | 'JIRA_SIGN_IN_FAILED'
  | 'JIRA_NO_ACCESS'
  | 'JIRA_NOT_FOUND'
  /** Jira refused the values (a required field, a value it does not allow). */
  | 'JIRA_REJECTED'
  /** Jira asks to wait: see retryAfterSeconds. */
  | 'JIRA_BUSY'
  | 'JIRA_UNREACHABLE'
  /** An issue was being made when the answer got lost: it may exist. */
  | 'JIRA_ANSWER_LOST'
  | 'JIRA_ERROR';

/** Why a Jira call failed, in words a person can act on. */
export class JiraError extends Error {
  constructor(
    readonly code: JiraErrorCode,
    message: string,
    readonly status?: number,
    /** Shortest wait before another try, when Jira gave one. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export interface JiraTokens {
  accessToken: string;
  /** Works once: each renewal gives the next one. */
  refreshToken: string;
  expiresInSeconds: number;
}

/** A Jira Cloud site the app may use. */
export interface JiraSite {
  id: string;
  name: string;
  url: string;
}

/** Which site to call, with a valid access token. */
export interface JiraTarget {
  siteId: string;
  accessToken: string;
  /** Told about every answer, to keep within Jira's hourly allowance (US-1911). */
  meter?: (answer: JiraAnswer) => void;
}

/** What one answer says about the allowance. */
export interface JiraAnswer {
  status: number;
  /** What the call took, by Atlassian's published rules: 1, and 1 per issue or project read. */
  points: number;
  /** Less than a fifth of the allowance is left. */
  nearLimit: boolean;
  /** Set when Jira asks to wait: how long, and which limit was reached. */
  retryAfterSeconds?: number;
  reason?: string | null;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

export interface JiraIssueInput {
  summary: string;
  description: AdfDoc;
  labels: string[];
  /** Id or key of the parent. */
  parentId?: string;
  /** Values by field id, for what the project's mapping adds (priority, a required field). */
  extra?: Record<string, unknown>;
  /** Labels to take off when updating. */
  removeLabels?: string[];
}

export interface JiraIssue {
  id: string;
  key: string;
  summary: string;
  description: unknown;
  labels: string[];
  issueTypeId: string | null;
  type: string | null;
  projectId: string | null;
  parentId: string | null;
  priorityId: string | null;
  /** Keys of the issues it is linked to. */
  linkedTo: string[];
  status: string | null;
  /** Jira's own grouping of statuses, the same in every language. */
  statusCategory: 'new' | 'indeterminate' | 'done' | string | null;
  /** Display name only; an email address is never kept. */
  assignee: string | null;
  updated: Date | null;
  /** Name of the person behind the last change. */
  changedBy: string | null;
  /** Seconds. */
  remainingEstimate: number | null;
  /** The fields asked for by id, as Jira gives them. */
  custom: Record<string, unknown>;
}

const SCOPES = ['read:jira-work', 'write:jira-work'];
const READ_FIELDS = ['summary', 'description', 'labels', 'issuetype', 'project', 'parent', 'priority', 'status', 'assignee', 'issuelinks', 'updated', 'timeestimate'];
const WRITTEN_FIELDS = ['summary', 'description', 'priority'];
const MAX_PAGES = 40;
/** More changes than this at once: reading every issue of the platform costs no more. */
const MAX_CHANGES = 1000;

type RawHistory = { created?: string; author?: { displayName?: string }; items?: { field?: string; fieldId?: string }[] };
type RawIssue = {
  id: string;
  key: string;
  fields?: {
    summary?: string;
    description?: unknown;
    labels?: string[];
    issuetype?: { id?: string; name?: string };
    project?: { id?: string };
    priority?: { id?: string } | null;
    issuelinks?: { inwardIssue?: { key?: string }; outwardIssue?: { key?: string } }[];
    updated?: string;
    timeestimate?: number | null;
    parent?: { id?: string };
    status?: { name?: string; statusCategory?: { key?: string } };
    assignee?: { displayName?: string } | null;
    [custom: string]: unknown;
  };
  changelog?: { histories?: RawHistory[] };
};
/** Who last changed what the platform writes; someone who only moved the issue on did not edit the text. */
function lastEditor(i: RawIssue) {
  const all = [...(i.changelog?.histories ?? [])].sort((a, b) => Date.parse(b.created ?? '') - Date.parse(a.created ?? ''));
  const edit = all.find((h) => h.items?.some((x) => WRITTEN_FIELDS.includes(x.fieldId ?? x.field ?? '')));
  return personName((edit ?? all[0])?.author?.displayName);
}

/** An account without a name shows its email address instead: the address is never kept. */
const personName = (name: string | undefined) => name?.replace(/@.*$/, '').trim() || null;
const toIssue = (i: RawIssue, custom: string[]): JiraIssue => ({
  id: i.id,
  key: i.key,
  summary: i.fields?.summary ?? '',
  description: i.fields?.description ?? null,
  labels: i.fields?.labels ?? [],
  issueTypeId: i.fields?.issuetype?.id ?? null,
  type: i.fields?.issuetype?.name ?? null,
  projectId: i.fields?.project?.id ?? null,
  parentId: i.fields?.parent?.id ?? null,
  priorityId: i.fields?.priority?.id ?? null,
  linkedTo: (i.fields?.issuelinks ?? []).flatMap((l) => l.inwardIssue?.key ?? l.outwardIssue?.key ?? []),
  status: i.fields?.status?.name ?? null,
  statusCategory: i.fields?.status?.statusCategory?.key ?? null,
  assignee: personName(i.fields?.assignee?.displayName),
  updated: i.fields?.updated ? new Date(i.fields.updated) : null,
  changedBy: lastEditor(i),
  remainingEstimate: i.fields?.timeestimate ?? null,
  custom: Object.fromEntries(custom.map((f) => [f, i.fields?.[f] ?? null])),
});

/** Retry-After is a number of seconds, or a date. */
function retryAfter(res: Response): number | undefined {
  const value = res.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}

/** The calls; the stand-in for local development and tests has the same. */
export type JiraApi = Pick<JiraClient, keyof JiraClient>;

/** Jira Cloud REST calls (version 3), signed in with the platform's OAuth 2.0 app. */
export class JiraClient {
  constructor(private readonly config: AppConfig) {}

  configured() {
    return Boolean(this.config.JIRA_CLIENT_ID && this.config.JIRA_CLIENT_SECRET);
  }

  /** Where a company admin approves the app; Atlassian comes back to redirectUri with a code and the state. */
  authorizeUrl(state: string, redirectUri: string) {
    this.assertConfigured();
    const q = new URLSearchParams({
      audience: 'api.atlassian.com',
      client_id: this.config.JIRA_CLIENT_ID!,
      scope: [...SCOPES, 'offline_access'].join(' '),
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      prompt: 'consent',
    });
    return `${this.base('JIRA_AUTH_URL')}/authorize?${q}`;
  }

  exchangeCode(code: string, redirectUri: string) {
    return this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  }

  /** New keys. The refresh token given here stops working: keep the new one before using the access token. */
  refresh(refreshToken: string) {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** The Jira sites the approval covers, with the rights the sync needs. */
  async sites(accessToken: string): Promise<JiraSite[]> {
    const list = await this.request<{ id: string; name: string; url: string; scopes: string[] }[]>('/oauth/token/accessible-resources', accessToken);
    return list.filter((s) => SCOPES.every((scope) => s.scopes.includes(scope))).map(({ id, name, url }) => ({ id, name, url }));
  }

  /** Projects in which the approving account may create issues. */
  async projects(target: JiraTarget): Promise<JiraProject[]> {
    const all = await this.pages<JiraProject>(target, '/project/search?action=create&orderBy=name', 'values', 50);
    return all.map(({ id, key, name }) => ({ id, key, name }));
  }

  async issueTypes(target: JiraTarget, projectId: string): Promise<JiraIssueType[]> {
    const raw = await this.pages<{ id: string; name: string; hierarchyLevel?: number; subtask?: boolean }>(target, `/issue/createmeta/${numericId(projectId)}/issuetypes`, 'issueTypes', 50);
    return raw.map((t) => ({ id: t.id, name: t.name, level: t.hierarchyLevel ?? (t.subtask ? -1 : 0) }));
  }

  async fields(target: JiraTarget, projectId: string, issueTypeId: string): Promise<JiraField[]> {
    type Raw = { fieldId: string; name: string; required: boolean; hasDefaultValue?: boolean; schema?: { type?: string; custom?: string }; allowedValues?: { id?: string; name?: string; value?: string }[] };
    const raw = await this.pages<Raw>(target, `/issue/createmeta/${numericId(projectId)}/issuetypes/${numericId(issueTypeId)}`, 'fields', 50);
    return raw.map((f) => ({
      id: f.fieldId,
      name: f.name,
      required: f.required,
      hasDefault: Boolean(f.hasDefaultValue),
      type: f.schema?.type ?? 'any',
      custom: f.schema?.custom ?? null,
      allowed: (f.allowedValues ?? []).filter((v) => v.id).map((v) => ({ id: v.id!, name: v.name ?? v.value ?? v.id! })),
    }));
  }

  /** The priorities a project uses, highest first. */
  async priorities(target: JiraTarget, projectId: string): Promise<{ id: string; name: string }[]> {
    const all = await this.pages<{ id: string; name: string }>(target, `/priority/search?projectId=${numericId(projectId)}`, 'values', 50);
    return all.map(({ id, name }) => ({ id, name }));
  }

  async createIssue(target: JiraTarget, projectId: string, issueTypeId: string, input: JiraIssueInput): Promise<{ id: string; key: string }> {
    const { id, key } = await this.api<{ id: string; key: string }>(target, '/issue', {
      method: 'POST',
      body: {
        fields: {
          ...input.extra,
          project: { id: numericId(projectId) },
          issuetype: { id: numericId(issueTypeId) },
          summary: input.summary,
          description: input.description,
          labels: input.labels,
          ...(input.parentId ? { parent: issueRef(input.parentId) } : {}),
        },
      },
    });
    return { id, key };
  }

  /** Writes the platform's values; labels are added, so the team's own labels stay. */
  async updateIssue(target: JiraTarget, issueId: string, input: JiraIssueInput): Promise<void> {
    await this.api(target, `/issue/${issuePath(issueId)}`, {
      method: 'PUT',
      body: {
        fields: {
          ...input.extra,
          summary: input.summary,
          description: input.description,
          ...(input.parentId ? { parent: issueRef(input.parentId) } : {}),
        },
        update: { labels: [...input.labels.map((add) => ({ add })), ...(input.removeLabels ?? []).map((remove) => ({ remove }))] },
      },
    });
  }

  async addLabel(target: JiraTarget, issueId: string, label: string): Promise<void> {
    await this.api(target, `/issue/${issuePath(issueId)}`, { method: 'PUT', body: { update: { labels: [{ add: label }] } } });
  }

  /** "relates to" between two issues; false: this site has no such link. */
  async relate(target: JiraTarget, from: string, to: string): Promise<boolean> {
    const { issueLinkTypes = [] } = await this.api<{ issueLinkTypes?: { id: string; name: string }[] }>(target, '/issueLinkType').catch((e: unknown) => {
      // Issue links are switched off on this site.
      if (e instanceof JiraError && e.code === 'JIRA_NOT_FOUND') return {} as { issueLinkTypes?: { id: string; name: string }[] };
      throw e;
    });
    const type = issueLinkTypes.find((t) => t.name.toLowerCase() === 'relates');
    if (!type) return false;
    await this.api(target, '/issueLink', { method: 'POST', body: { type: { id: type.id }, inwardIssue: issueRef(from), outwardIssue: issueRef(to) } });
    return true;
  }

  /**
   * Issues by id or key, with more fields by id. `failed` holds the ones Jira could not give right now; an
   * id in neither list is deleted or not visible to the app.
   */
  async issues(target: JiraTarget, ids: string[], custom: string[] = []): Promise<{ issues: JiraIssue[]; failed: string[] }> {
    const issues: JiraIssue[] = [];
    const failed: string[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const body = await this.api<{ issues?: RawIssue[]; issueErrors?: { id?: string }[] }>(target, '/issue/bulkfetch', {
        method: 'POST',
        body: { issueIdsOrKeys: ids.slice(i, i + 100).map(issuePath), fields: [...READ_FIELDS, ...custom], expand: ['changelog'] },
      });
      issues.push(...(body.issues ?? []).map((x) => toIssue(x, custom)));
      failed.push(...(body.issueErrors ?? []).flatMap((e) => (e.id ? [e.id] : [])));
    }
    return { issues, failed };
  }

  /**
   * Keys of the issues that carry the platform's label, oldest first, to find an issue again when
   * the answer to a create was lost. Jira's search can lag a few seconds to
   * minutes behind, so an empty answer right after a create proves nothing.
   */
  async findByLabel(target: JiraTarget, projectId: string, label: string): Promise<string[]> {
    // Labels are made by the platform from an id: letters, digits and dashes only.
    if (!/^[A-Za-z0-9-]+$/.test(label)) throw new Error('unsafe label');
    const body = await this.api<{ issues?: { key: string; fields?: { labels?: string[] } }[] }>(target, '/search/jql', {
      method: 'POST',
      body: { jql: `project = ${numericId(projectId)} AND labels = "${label}" ORDER BY created ASC`, fields: ['labels'], maxResults: 10 },
    });
    // Jira compares labels without case.
    return (body.issues ?? []).filter((i) => i.fields?.labels?.includes(label)).map((i) => i.key);
  }

  /** Issues of a project changed in the last minutes, with the time of the change; null: more than MAX_CHANGES. */
  async changed(target: JiraTarget, projectId: string, minutes: number): Promise<{ key: string; updated: Date }[] | null> {
    const all: { key: string; updated: Date }[] = [];
    let nextPageToken: string | undefined;
    do {
      const body: { issues?: { key: string; fields: { updated: string } }[]; nextPageToken?: string } = await this.api(target, '/search/jql', {
        method: 'POST',
        // A number of minutes, because a time would be read in the time zone of the approving account.
        body: { jql: `project = ${numericId(projectId)} AND updated >= "-${Math.ceil(minutes)}m" ORDER BY updated DESC`, fields: ['updated'], maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) },
      });
      all.push(...(body.issues ?? []).map((i) => ({ key: i.key, updated: new Date(i.fields.updated) })));
      nextPageToken = body.nextPageToken;
      if (nextPageToken && all.length >= MAX_CHANGES) return null;
    } while (nextPageToken);
    return all;
  }

  private assertConfigured() {
    if (!this.configured()) throw new JiraError('JIRA_NOT_CONFIGURED', 'The Jira app is not set up on this platform.');
  }

  private base(key: 'JIRA_AUTH_URL' | 'JIRA_API_URL') {
    return this.config[key].replace(/\/$/, '');
  }

  private async token(grant: Record<string, string>): Promise<JiraTokens> {
    this.assertConfigured();
    const res = await this.fetch(`${this.base('JIRA_AUTH_URL')}/oauth/token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...grant, client_id: this.config.JIRA_CLIENT_ID, client_secret: this.config.JIRA_CLIENT_SECRET }),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (res.status === 429) throw new JiraError('JIRA_BUSY', 'Atlassian asked to wait.', 429, retryAfter(res));
    if (res.status >= 500) throw new JiraError('JIRA_ERROR', `Atlassian answered ${res.status}.`, res.status);
    if (grant.grant_type === 'refresh_token' && body.error === 'invalid_grant') {
      throw new JiraError('JIRA_APPROVAL_NEEDED', 'The Jira connection has to be approved again.', res.status);
    }
    if (!res.ok || !body.access_token || !body.refresh_token) throw new JiraError('JIRA_SIGN_IN_FAILED', 'Atlassian did not accept the sign-in.', res.status);
    return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresInSeconds: body.expires_in ?? 3600 };
  }

  private async pages<T>(target: JiraTarget, path: string, key: string, size: number): Promise<T[]> {
    const all: T[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.api<Record<string, unknown> & { total?: number; isLast?: boolean }>(target, `${path}${path.includes('?') ? '&' : '?'}startAt=${all.length}&maxResults=${size}`);
      const items = (body[key] ?? []) as T[];
      all.push(...items);
      if (!items.length || body.isLast || (body.total !== undefined && all.length >= body.total)) break;
    }
    return all;
  }

  private api<T>(target: JiraTarget, path: string, send?: { method: 'POST' | 'PUT'; body: unknown }) {
    if (!/^[A-Za-z0-9-]+$/.test(target.siteId)) throw new Error('unsafe site id');
    return this.request<T>(`/ex/jira/${target.siteId}/rest/api/3${path}`, target.accessToken, send, target.meter);
  }

  private async request<T>(path: string, accessToken: string, send?: { method: 'POST' | 'PUT'; body: unknown }, meter?: JiraTarget['meter']): Promise<T> {
    const res = await this.fetch(`${this.base('JIRA_API_URL')}${path}`, {
      method: send?.method ?? 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(send ? { 'Content-Type': 'application/json' } : {}) },
      body: send ? JSON.stringify(send.body) : undefined,
    });
    const nearLimit = res.headers.get('x-ratelimit-nearlimit') === 'true';
    if (!res.ok) meter?.({ status: res.status, points: 1, nearLimit, ...(res.status === 429 ? { retryAfterSeconds: retryAfter(res), reason: res.headers.get('ratelimit-reason') } : {}) });
    if (res.status === 429) throw new JiraError('JIRA_BUSY', 'Jira asked to wait.', 429, retryAfter(res));
    if (res.status === 401) throw new JiraError('JIRA_SIGN_IN_FAILED', 'Jira did not accept the sign-in.', 401);
    if (res.status === 403) throw new JiraError('JIRA_NO_ACCESS', 'The account that approved the app has no access to this.', 403);
    if (res.status === 404) throw new JiraError('JIRA_NOT_FOUND', 'Not found in Jira.', 404);
    if (!res.ok) {
      // Jira explains a refused change, field by field.
      const body = (await res.json().catch(() => ({}))) as { errorMessages?: string[]; errors?: Record<string, string> };
      const detail = [...(body.errorMessages ?? []), ...Object.entries(body.errors ?? {}).map(([field, why]) => `${field}: ${why}`)].join(' ').slice(0, 300);
      throw new JiraError(res.status === 400 ? 'JIRA_REJECTED' : 'JIRA_ERROR', `Jira answered ${res.status}.${detail ? ` ${detail}` : ''}`, res.status, retryAfter(res));
    }
    // A change is answered without a body.
    const text = await res.text();
    const body = (text ? JSON.parse(text) : undefined) as T;
    meter?.({ status: res.status, points: 1 + objectsRead(path, body), nearLimit });
    return body;
  }

  private async fetch(url: string, init: RequestInit) {
    try {
      return await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(this.config.JIRA_TIMEOUT_SECONDS * 1000) });
    } catch {
      throw new JiraError('JIRA_UNREACHABLE', 'Jira could not be reached.');
    }
  }
}

/** The issues and projects in an answer, which Atlassian counts one by one. */
function objectsRead(path: string, body: unknown) {
  const key = /\/(search\/jql|issue\/bulkfetch)$/.test(path) ? 'issues' : /\/project\/search\?/.test(path) ? 'values' : null;
  const list = key && (body as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(list) ? list.length : 0;
}

/** Ids in addresses and queries are numbers; anything else is a mistake, never sent. */
function numericId(id: string) {
  if (!/^\d+$/.test(id)) throw new Error('unsafe Jira id');
  return id;
}

/** An issue by its number or its key (MOB-12). */
function issuePath(idOrKey: string) {
  if (!/^(\d+|[A-Z][A-Z0-9_]*-\d+)$/.test(idOrKey)) throw new Error('unsafe Jira issue');
  return idOrKey;
}
const issueRef = (idOrKey: string) => (/^\d+$/.test(issuePath(idOrKey)) ? { id: idOrKey } : { key: idOrKey });
