/**
 * US-1808: the general part holds for a tool that is nothing like Azure
 * DevOps: ticket keys instead of numbers, named priorities, no areas, no
 * revision number, and its own way to store long text.
 */
import { ConflictException } from '@nestjs/common';
import type { TenantContext } from '../src/common/request-context.js';
import { REMOVED_TAG, type SendDefect, type SendTask, type Ticket, type ToolConnector, type ToolSession } from '../src/integrations/project-tools/connector.js';
import { MAPPED_FIELDS, toolPriority, type MappedField, type TypeMapping } from '../src/integrations/project-tools/mapping.js';
import { coveredSections } from '../src/integrations/project-tools/covered.js';
import { connectorContract } from './connector-contract.js';
import { createTestApp, ownerPrisma } from './helpers.js';

class BoardError extends Error {
  constructor(readonly code: 'JIRA_SIGN_IN_FAILED' | 'JIRA_ERROR') {
    super(code);
  }
}
interface Card {
  key: string;
  type: string;
  updated: number;
  labels: string[];
  parent: string | null;
  editor: string | null;
  fields: Record<string, unknown>;
}

const FIELDS: Record<MappedField, string | null> = {
  title: 'summary',
  description: 'description',
  acceptance_criteria: null,
  priority: 'priority',
  business_value: null,
  state: 'status',
  sprint: null,
  assignee: 'assignee',
  effort: null,
  remaining_work: null,
};
const refs = [...new Set(MAPPED_FIELDS.flatMap((f) => FIELDS[f] ?? []))];
const PRIORITIES = ['Highest', 'High', 'Medium', 'Low', 'Lowest'];

class BoardTool implements ToolConnector {
  readonly tool = 'jira';
  readonly siteOf = new Map<string, string>();
  readonly cards = new Map<string, Card[]>();
  next: 'busy' | 'refused_sign_in' | 'lost_answer' | null = null;
  private clock = Date.now();

  async projects() {
    return [{ id: 'KAN', name: 'Kanban' }];
  }
  async describe() {
    const type = (name: string) => ({ name, referenceName: name, fields: refs.map((f) => ({ referenceName: f, name: f })) });
    const mapping = (name: string): TypeMapping => ({ type: name, fields: FIELDS });
    return {
      project: { id: 'KAN', name: 'Kanban' },
      process: null,
      processName: null,
      areas: [],
      ticketTypes: ['Initiative', 'Epic', 'Story', 'Sub-task', 'Bug'].map(type),
      priorities: PRIORITIES.map((p) => ({ id: p, name: p })),
      suggested: { epic: mapping('Initiative'), feature: mapping('Epic'), user_story: mapping('Story') },
      suggestedPriorities: { 1: 'Highest', 2: 'High', 3: 'Medium', 4: 'Low' },
      suggestedTaskType: 'Sub-task',
      suggestedBugType: 'Bug',
      readyMade: true,
    };
  }
  failure(e: unknown) {
    return e instanceof BoardError ? { code: e.code, message: e.message, retryable: e.code === 'JIRA_ERROR' } : null;
  }
  ticketId = (typed: string) => (/^[A-Z]+-\d+$/i.test(typed.trim()) ? typed.trim().toUpperCase() : null);
  plainText = (v: unknown) => (typeof v === 'object' && v ? (v as { lines: string[] }).lines.join('\n') : String(v ?? ''));
  site = () => 'https://acme.example.net';
  projectUrl = () => 'https://acme.example.net/projects/KAN';

  tick() {
    return ++this.clock;
  }

  async open(ctx: TenantContext): Promise<ToolSession> {
    const site = this.siteOf.get(ctx.tenantId);
    if (!site) throw new ConflictException({ code: 'NOT_CONNECTED' });
    const cards = this.cards.get(site) ?? [];
    this.cards.set(site, cards);
    const card = (id: string) => cards.find((c) => c.key === id)!;
    const ticket = (c: Card): Ticket => ({
      id: c.key,
      rev: c.updated,
      type: c.type,
      project: 'KAN',
      changedAt: new Date(c.updated),
      changedBy: c.editor,
      board: { state: (c.fields.status as string) ?? null, sprint: null, assignee: (c.fields.assignee as string) ?? null, effort: null, remainingWork: null },
      values: { title: c.fields.summary, description: c.fields.description, priority: c.fields.priority },
    });
    const write = (input: { ticketId: string | null; type: string; parentId: string | null }, labels: string[], fields: Record<string, unknown>) => {
      const fail = this.next;
      this.next = null;
      if (fail === 'busy') throw new BoardError('JIRA_ERROR');
      if (fail === 'refused_sign_in') throw new BoardError('JIRA_SIGN_IN_FAILED');
      let c = input.ticketId ? card(input.ticketId) : undefined;
      if (!c) cards.push((c = { key: `KAN-${cards.length + 1}`, type: input.type, updated: 0, labels: [], parent: null, editor: null, fields: { status: 'To Do' } }));
      Object.assign(c.fields, fields);
      c.labels = [...new Set([...c.labels.filter((l) => l !== REMOVED_TAG), ...labels])];
      c.parent = input.parentId;
      c.updated = this.tick();
      c.editor = null;
      if (fail === 'lost_answer') throw new BoardError('JIRA_ERROR');
      return c;
    };
    const part = (input: SendTask | SendDefect, title: string) => ticket(write(input, [input.label], { summary: title }));
    return {
      type: async (name) => (await this.describe()).ticketTypes.find((x) => x.name === name)?.name ?? null,
      read: async (ids) => cards.filter((c) => ids.includes(c.key)).map(ticket),
      find: async (label) => cards.find((c) => c.labels.includes(label))?.key ?? null,
      sendItem: async (input) => {
        const priority = Number(input.item.data.priority);
        const sent = {
          title: input.item.title,
          description: { lines: [String(input.item.data.objective ?? input.item.data.description ?? ''), ...coveredSections(input.item.stage, input.item.language, input.item.covered).flatMap((x) => [x.title, ...x.lines.map((l) => `${l.number}${l.text}`)]), input.link] },
          ...(priority ? { priority: toolPriority(input.priorities, priority) } : {}),
        };
        const c = write({ ticketId: input.ticketId, type: input.mapping.type, parentId: input.parentId }, [`dp-${input.item.id}`, input.item.code], { summary: sent.title, description: sent.description, priority: sent.priority });
        return { ticket: ticket(c), sent, skipped: [] };
      },
      sendTask: async (input) => part(input, `${input.task.key} ${input.task.task}`),
      sendDefect: async (input) => part(input, `${input.defect.key} ${input.defect.title}`),
      markRemoved: async (id) => {
        card(id).labels.push(REMOVED_TAG);
        return 'tag';
      },
      addLabel: async (ids, label) => {
        const todo = ids.map(card).filter((c) => !c.labels.includes(label));
        for (const c of todo) c.labels.push(label);
        return { added: todo.length, upToDate: ids.length - todo.length };
      },
      url: (id) => `https://${site}.example.net/browse/${id}`,
    };
  }
}

const board = new BoardTool();
connectorContract('A tool unlike Azure DevOps', {
  tool: 'jira',
  projectId: 'KAN',
  otherPriority: 'Lowest',
  start: (keys) => createTestApp(keys, undefined, undefined, undefined, undefined, { connectors: [board] }),
  connect: async (_app, company, _headers, site) => {
    board.siteOf.set(company.tenantId, site);
    const owner = ownerPrisma();
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${company.tenantId}, true)`;
      await tx.integrationConnection.create({ data: { tenantId: company.tenantId, kind: 'jira', status: 'active', settings: {}, secretRef: 'x', createdById: company.adminUserId, updatedById: company.adminUserId } });
    });
    await owner.$disconnect();
  },
  tickets: (site) => (board.cards.get(site) ?? []).map((c) => ({ id: c.key, title: String(c.fields.summary), labels: c.labels, parentId: c.parent, priority: c.fields.priority })),
  edit: (site, id, { title, state, assignee }) => {
    const c = board.cards.get(site)!.find((x) => x.key === id)!;
    Object.assign(c.fields, { ...(title ? { summary: title } : {}), ...(state ? { status: state } : {}), ...(assignee ? { assignee } : {}) });
    c.editor = 'Dana Developer';
    c.updated = board.tick();
  },
  failNextWrite: (how) => {
    board.next = how;
  },
});
