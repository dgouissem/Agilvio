/**
 * US-1808: the tests every project tool's connector must pass. A connector's
 * own spec calls `connectorContract` with a stand-in of its tool; the rest
 * runs through the real API, sync jobs and database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { TenantContext } from '../src/common/request-context.js';
import { TenantDb } from '../src/db/tenant-db.service.js';
import { identityTag, REMOVED_TAG, type ToolConnector } from '../src/integrations/project-tools/connector.js';
import { ToolConnectors } from '../src/integrations/project-tools/connectors.js';
import type { ProjectTypes } from '../src/integrations/project-tools/mapping.js';
import { ToolReadBackService } from '../src/integrations/project-tools/read-back.service.js';
import type { ProjectTool } from '../src/integrations/project-tools/tools.js';
import { SyncJobsService } from '../src/integrations/sync/sync-jobs.service.js';
import { ItemMovesService } from '../src/items/item-moves.service.js';
import { ItemsService } from '../src/items/items.service.js';
import { addToProjects, createCompany, createIssuer, createPerson, ownerPrisma, type Company } from './helpers.js';

/** A ticket as the stand-in holds it. */
export interface StoredTicket {
  id: string;
  title: string;
  labels: string[];
  parentId: string | null;
  priority: unknown;
}

export interface ToolUnderTest {
  tool: ProjectTool;
  /** The platform with this tool's stand-in plugged in. */
  start(keys: Awaited<ReturnType<typeof createIssuer>>['keys']): Promise<INestApplication>;
  /** Connects a company to its own site of the tool, as a tenant admin would. */
  connect(app: INestApplication, company: Company, adminHeaders: Record<string, string>, site: 'one' | 'two'): Promise<void>;
  /** A project of the tool with a ready-made mapping. */
  projectId: string;
  /** Another priority of the tool than the suggested one for the platform's priority 1; null: the tool has none. */
  otherPriority: string | null;
  /** What the mapping needs besides the project, so that a ticket can be "Active". */
  mapping?: object;
  /** Every ticket on a site. */
  tickets(site: 'one' | 'two'): StoredTicket[];
  /** What a person changes in the tool. */
  edit(site: 'one' | 'two', id: string, change: { title?: string; state?: string; assignee?: string }): void;
  /** Makes the next call that writes fail. "lost_answer": the ticket is made, but the answer never arrives. */
  failNextWrite(how: 'busy' | 'refused_sign_in' | 'lost_answer'): void;
}

export function connectorContract(name: string, t: ToolUnderTest) {
  const owner = ownerPrisma();
  let app: INestApplication;
  let jobs: SyncJobsService;
  let connector: ToolConnector;
  let acme: Company;
  let globex: Company;
  let acmeAdmin: Record<string, string>;
  let globexAdmin: Record<string, string>;
  let epic: { id: string; code: string };
  let feature: { id: string; code: string };
  let story: { id: string; code: string };

  const http = () => request(app.getHttpServer());
  const url = (company: Company, path = '') => `/api/v1/projects/${company.projectIds[0]}${path}`;
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const inCompany = <T>(company: Company, fn: (tx: Parameters<Parameters<typeof owner.$transaction>[0]>[0]) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${company.tenantId}, true)`;
      return fn(tx);
    });
  const contextOf = (company: Company): TenantContext => ({ tenantId: company.tenantId, tenantAdmin: false, userId: company.adminUserId, email: '', platformOperator: false, correlationId: randomUUID() });

  async function create(company: Company, headers: Record<string, string>, stage: string, title: string, parentId?: string) {
    const res = await http().post(url(company, '/items')).set(headers).send({ stage, title, ...(parentId ? { parentId } : {}) });
    expect(res.status).toBe(201);
    return { id: res.body.id as string, code: res.body.code as string };
  }
  /** Puts the latest version in review and approves it through the real decision. */
  async function approve(company: Company, id: string, data: Record<string, unknown>) {
    await inCompany(company, async (tx) => {
      const v = await tx.itemVersion.findFirstOrThrow({ where: { itemId: id }, orderBy: { number: 'desc' }, select: { id: true, data: true } });
      await tx.itemVersion.update({ where: { id: v.id }, data: { data: { ...(v.data as object), ...data } as object } });
      await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE id = ${v.id}::uuid`;
      await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${id}::uuid`;
    });
    const ctx = contextOf(company);
    await app.get(TenantDb).withTenant(ctx, async (tx) => app.get(ItemMovesService).applyDecision(tx, ctx, await app.get(ItemsService).load(tx, company.projectIds[0]!, id), 'approve'));
  }
  const lastJob = (company: Company, itemId: string) => inCompany(company, (tx) => tx.syncJob.findFirstOrThrow({ where: { itemId }, orderBy: { createdAt: 'desc' } }));
  const ticketsOf = (itemId: string, site: 'one' | 'two' = 'one') => t.tickets(site).filter((x) => x.labels.includes(identityTag(itemId)));
  const shown = async (company: Company, headers: Record<string, string>, itemId: string) => (await http().get(url(company, `/items/${itemId}/ticket`)).set(headers).expect(200)).body;
  const map = (company: Company, headers: Record<string, string>, extra: object = {}) => http().put(url(company, '/project-tool/mapping')).set(headers).send({ tool: t.tool, externalProjectId: t.projectId, ...t.mapping, ...extra });
  const readBack = async () => {
    await app.get(ToolReadBackService).schedule();
    await jobs.runDue(later(1));
  };

  describe(`${name}: the common connector tests (US-1808)`, () => {
    beforeAll(async () => {
      const issuer = await createIssuer();
      app = await t.start(issuer.keys);
      jobs = app.get(SyncJobsService);
      connector = app.get(ToolConnectors).get(t.tool);
      acme = await createCompany(owner, 'Acme', ['MOB']);
      globex = await createCompany(owner, 'Globex', ['GLX']);
      const headers = async (c: Company) => ({ Authorization: `Bearer ${await issuer.token({ sub: randomUUID(), email: c.adminEmail })}`, 'X-Tenant-Id': c.tenantId });
      acmeAdmin = await headers(acme);
      globexAdmin = await headers(globex);
      for (const c of [acme, globex]) {
        // The admin also writes the items, in every role this needs.
        const helper = await createPerson(owner, issuer, c.tenantId, 'Helper');
        await addToProjects(owner, c.tenantId, helper.userId, c.projectIds, ['requester', 'sponsor']);
        await inCompany(c, (tx) => tx.projectMembership.updateMany({ where: { userId: c.adminUserId }, data: { roles: ['product_owner', 'business_analyst'] } }));
      }
      await t.connect(app, acme, acmeAdmin, 'one');
      await t.connect(app, globex, globexAdmin, 'two');
    });

    afterAll(async () => {
      await app.close();
      await owner.$disconnect();
    });

    describe('one mapping page (US-1804)', () => {
      it('offers the projects, ticket types, fields and priorities the tool really has', async () => {
        const projects = await http().get(url(acme, '/project-tool/projects')).query({ tool: t.tool }).set(acmeAdmin).expect(200);
        expect(projects.body.map((p: { id: string }) => p.id)).toContain(t.projectId);
        const { body } = await http().get(url(acme, `/project-tool/projects/${t.projectId}`)).query({ tool: t.tool }).set(acmeAdmin).expect(200);
        expect(body.ticketTypes.length).toBeGreaterThan(0);
        expect(Object.keys(body.suggestedPriorities)).toEqual(['1', '2', '3', '4']);
        expect(body.priorities.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining(t.otherPriority ? [...Object.values(body.suggestedPriorities), t.otherPriority] : []));
        expect(body.check.errors).toEqual([]);
      });

      it('lists problems before saving, and saves nothing that has one', async () => {
        const { body } = await http().get(url(acme, `/project-tool/projects/${t.projectId}`)).query({ tool: t.tool }).set(acmeAdmin);
        const types = structuredClone(body.suggested) as ProjectTypes;
        types.epic.type = 'No such type';
        types.feature.fields.title = 'no_such_field';
        const wrong = { types, priorities: { ...body.suggestedPriorities, 1: 'no such priority' } };
        const fixedTitle = (body.fixedFields ?? []).includes('title');
        const problems = [
          { stage: 'epic', field: null, code: 'TYPE_NOT_FOUND' },
          // Where the title's field is no choice, what was sent for it is ignored.
          ...(fixedTitle ? [] : [{ stage: 'feature', field: 'title', code: 'FIELD_NOT_FOUND' }]),
          ...(t.otherPriority ? [{ stage: 'priority', field: '1', code: 'PRIORITY_NOT_FOUND' }] : []),
        ];
        const check = await http().post(url(acme, '/project-tool/mapping/check')).set(acmeAdmin).send({ tool: t.tool, externalProjectId: t.projectId, ...wrong }).expect(200);
        expect(check.body.errors).toEqual(problems);
        const res = await map(acme, acmeAdmin, wrong);
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: 'MAPPING_INVALID', errors: problems });
        expect((await http().get(url(acme, '/project-tool/mapping')).query({ tool: t.tool }).set(acmeAdmin)).body.mapping).toBeNull();
      });

      it('saves the suggested mapping, and makes the tool the project’s', async () => {
        const { body } = await http().get(url(acme, `/project-tool/projects/${t.projectId}`)).query({ tool: t.tool }).set(acmeAdmin);
        const saved = await map(acme, acmeAdmin, t.otherPriority ? { priorities: { ...body.suggestedPriorities, 1: t.otherPriority } } : {}).expect(200);
        expect(saved.body).toMatchObject({ tool: t.tool, connected: true, mapping: { externalProjectId: t.projectId, ...(t.otherPriority ? { priorities: { 1: t.otherPriority } } : {}) } });
        await map(globex, globexAdmin).expect(200);
        expect((await http().get(url(acme, '/project-tool')).set(acmeAdmin)).body.tool).toBe(t.tool);
      });
    });

    describe('sending', () => {
      it('an approved item becomes one ticket, with its label, link and mapped priority', async () => {
        const request = await create(acme, acmeAdmin, 'business_request', 'Open accounts online');
        await inCompany(acme, async (tx) => {
          await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${request.id}::uuid`;
          await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${request.id}::uuid`;
          await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${request.id}::uuid`;
          await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${request.id}::uuid`;
        });
        epic = await create(acme, acmeAdmin, 'epic', 'Digital onboarding', request.id);
        await approve(acme, epic.id, { objective: 'Open an account <online>.', priority: '1' });
        await jobs.runDue();
        const [ticket, ...more] = ticketsOf(epic.id);
        expect(more).toEqual([]);
        expect(ticket).toMatchObject({ title: 'Digital onboarding', parentId: null });
        expect(ticket!.labels).toContain(epic.code);
        if (t.otherPriority) expect(String(ticket!.priority)).toBe(t.otherPriority);
        const job = await lastJob(acme, epic.id);
        expect(job).toMatchObject({ status: 'succeeded', tool: t.tool, result: { ticketId: ticket!.id, created: true } });
        const res = await shown(acme, acmeAdmin, epic.id);
        expect(res).toMatchObject({ tool: t.tool, mapped: true, reference: { system: t.tool, externalId: ticket!.id, sentVersion: 1 } });
        expect(res.reference.url).toMatch(/^https:\/\//);
      });

      it('a child sent before its parent waits for it, then hangs under it', async () => {
        await inCompany(acme, (tx) => tx.externalReference.deleteMany({ where: { itemId: epic.id } }));
        feature = await create(acme, acmeAdmin, 'feature', 'Identity check', epic.id);
        await approve(acme, feature.id, { description: 'Prove who you are.' });
        await jobs.runDue();
        expect(await lastJob(acme, feature.id)).toMatchObject({ status: 'queued', errorCode: 'PARENT_NOT_SENT' });
        await jobs.runDue(later(5));
        await jobs.runDue(later(10));
        // The Epic's ticket was found again by its label.
        const [parent, ...more] = ticketsOf(epic.id);
        expect(more).toEqual([]);
        expect(ticketsOf(feature.id)).toMatchObject([{ parentId: parent!.id }]);
      });

      it('never makes a second ticket when the answer of the first try is lost', async () => {
        const lost = await create(acme, acmeAdmin, 'feature', 'Address check', epic.id);
        await approve(acme, lost.id, { description: 'Prove where you live.' });
        t.failNextWrite('lost_answer');
        await jobs.runDue();
        expect(await lastJob(acme, lost.id)).toMatchObject({ status: 'queued', attempts: 1 });
        expect(ticketsOf(lost.id)).toHaveLength(1);
        await jobs.runDue(later(5));
        expect(await lastJob(acme, lost.id)).toMatchObject({ status: 'succeeded', attempts: 2 });
        expect(ticketsOf(lost.id)).toHaveLength(1);
      });

      it('tries again on its own when the tool is busy', async () => {
        const busy = await create(acme, acmeAdmin, 'feature', 'Welcome message', epic.id);
        await approve(acme, busy.id, { description: 'Say hello.' });
        t.failNextWrite('busy');
        await jobs.runDue();
        expect(await lastJob(acme, busy.id)).toMatchObject({ status: 'queued', attempts: 1 });
        await jobs.runDue(later(5));
        expect(await lastJob(acme, busy.id)).toMatchObject({ status: 'succeeded' });
        expect(ticketsOf(busy.id)).toHaveLength(1);
      });

      it('stops at a refused sign-in, names the tool, and Retry and Mark as fixed work (US-1805)', async () => {
        const one = await create(acme, acmeAdmin, 'feature', 'Face check', epic.id);
        await approve(acme, one.id, { description: 'Compare the photo.' });
        t.failNextWrite('refused_sign_in');
        await jobs.runDue();
        const failed = async () => (await http().get(url(acme, '/sync-jobs')).query({ status: 'failed' }).set(acmeAdmin).expect(200)).body.jobs;
        const [job, ...others] = await failed();
        expect(others).toEqual([]);
        expect(job).toMatchObject({ itemId: one.id, tool: t.tool, attempts: 1 });
        expect(job.errorCode).toMatch(/^[A-Z_]+_SIGN_IN_FAILED$/);
        expect((await http().get('/api/v1/tenant/project-tools').set(acmeAdmin)).body.tools.find((x: { tool: string }) => x.tool === t.tool).state).toBe('needs_attention');
        await http().post(url(acme, `/sync-jobs/${job.id}/retry`)).set(acmeAdmin).expect(200);
        await jobs.runDue();
        expect(ticketsOf(one.id)).toHaveLength(1);

        const two = await create(acme, acmeAdmin, 'feature', 'Voice check', epic.id);
        await approve(acme, two.id, { description: 'Compare the voice.' });
        t.failNextWrite('refused_sign_in');
        await jobs.runDue();
        const [second] = await failed();
        await http().post(url(acme, `/sync-jobs/${second.id}/resolve`)).set(acmeAdmin).send({ note: 'Made by hand' }).expect(200);
        expect(await failed()).toEqual([]);
      });
    });

    describe('reading back', () => {
      it('shows the state and the assignee’s name on the item and the dashboard (US-1807)', async () => {
        const [ticket] = ticketsOf(epic.id);
        t.edit('one', ticket!.id, { state: 'Active', assignee: 'Dana Developer' });
        await readBack();
        const res = await shown(acme, acmeAdmin, epic.id);
        expect(res).toMatchObject({ reference: { boardState: 'Active', boardAssignee: 'Dana Developer' }, proposal: null });
        expect(JSON.stringify(res)).not.toContain('dana@example.com');
        const dash = (await http().get(url(acme, '/dashboard')).set(acmeAdmin).expect(200)).body;
        expect(dash.connections.projectTool).toMatchObject({ tool: t.tool, connected: true });
      });

      it('an edit to approved text waits for the owner; keeping the approved text puts it back (US-1806)', async () => {
        const [ticket] = ticketsOf(epic.id);
        t.edit('one', ticket!.id, { title: 'Onboarding, renamed' });
        await readBack();
        await readBack();
        const { proposal } = await shown(acme, acmeAdmin, epic.id);
        expect(proposal).toMatchObject({ ticketId: ticket!.id, approvedVersion: 1, changedBy: 'Dana Developer', fields: { title: { sent: 'Digital onboarding', now: 'Onboarding, renamed' } } });
        expect(Object.keys(proposal.fields)).toEqual(['title']);
        await inCompany(acme, (tx) => tx.item.update({ where: { id: epic.id }, data: { ownerId: acme.adminUserId } }));
        await http().post(url(acme, `/items/${epic.id}/ticket/proposals/${proposal.id}`)).set(acmeAdmin).send({ decision: 'keep_approved' }).expect(200);
        await jobs.runDue();
        expect(ticketsOf(epic.id)[0]!.title).toBe('Digital onboarding');
        await readBack();
        expect((await shown(acme, acmeAdmin, epic.id)).proposal).toBeNull();
      });

      it('an existing ticket can be linked, once', async () => {
        const item = await create(acme, acmeAdmin, 'feature', 'Signature', epic.id);
        const link = (ticketId: string) => http().post(url(acme, `/items/${item.id}/ticket/link`)).set(acmeAdmin).send({ ticketId });
        expect((await link('not a ticket!')).status).toBe(400);
        const res = await link(ticketsOf(epic.id)[0]!.id);
        expect(res.body.code).toBe('TICKET_LINKED');
      });
    });

    describe('tasks, defects and releases', () => {
      const open = () => connector.open(contextOf(acme), { id: t.projectId, name: '', area: null });
      const part = async () => ({ link: 'https://platform.example/items/1', language: 'en' as const, parentId: ticketsOf(story.id)[0]!.id });
      const withLabel = (label: string) => t.tickets('one').filter((x) => x.labels.includes(label));

      it('sends a task and a defect under their story, and updates them in place', async () => {
        story = await create(acme, acmeAdmin, 'user_story', 'Scan a card', feature.id);
        await approve(acme, story.id, {});
        await jobs.runDue(later(1));
        const details = await connector.describe(contextOf(acme), t.projectId);
        const session = await open();
        const task = { key: 'TSK-01', task: 'Build the screen', kind: 'development', component: 'App', estimate: 5 };
        const taskInput = { ...(await part()), type: details.suggestedTaskType!, label: 'dp-plan-TSK-01', task, plan: { code: 'DP-0001', version: 1 }, wasRemoved: false };
        const made = await session.sendTask({ ...taskInput, ticketId: null });
        expect(await session.find('dp-plan-TSK-01')).toBe(made.id);
        await session.sendTask({ ...taskInput, ticketId: made.id, task: { ...task, task: 'Build the upload screen' } });
        expect(withLabel('dp-plan-TSK-01')).toMatchObject([{ id: made.id, title: 'TSK-01 Build the upload screen', parentId: taskInput.parentId }]);

        const defect = { key: 'DEF-01', title: 'Expired card accepted', severity: 'critical', caseKey: 'TC-02' };
        const bug = await session.sendDefect({ ...(await part()), type: details.suggestedBugType!, label: 'dp-run-DEF-01', ticketId: null, defect, run: { code: 'QA-0001', build: '1.4', environment: null } });
        expect(withLabel('dp-run-DEF-01')).toMatchObject([{ id: bug.id, title: 'DEF-01 Expired card accepted' }]);
        // A label is matched whole, not by how it starts.
        expect(await session.find('dp-run-DEF-0')).toBeNull();
      });

      it('marks a dropped ticket, never deletes it, and can bring it back', async () => {
        const details = await connector.describe(contextOf(acme), t.projectId);
        const session = await open();
        const id = (await session.find('dp-run-DEF-01'))!;
        expect(await session.markRemoved(id, details.suggestedBugType!, 'tag')).toBe('tag');
        expect(withLabel(REMOVED_TAG).map((x) => x.id)).toEqual([id]);
        await session.sendDefect({ ...(await part()), type: details.suggestedBugType!, label: 'dp-run-DEF-01', ticketId: id, defect: { key: 'DEF-01', title: 'Back', severity: null, caseKey: null }, run: { code: 'QA-0001', build: null, environment: null } });
        expect(withLabel(REMOVED_TAG)).toEqual([]);
        expect(withLabel('dp-run-DEF-01')).toHaveLength(1);
      });

      it('adds a release label once', async () => {
        const session = await open();
        const ids = [ticketsOf(epic.id)[0]!.id, ticketsOf(feature.id)[0]!.id];
        expect(await session.addLabel(ids, 'released-1.0')).toEqual({ added: 2, upToDate: 0 });
        expect(await session.addLabel(ids, 'released-1.0')).toEqual({ added: 0, upToDate: 2 });
        // A person's labels stay.
        expect(ticketsOf(epic.id)[0]!.labels).toContain(epic.code);
      });
    });

    describe('requirements and use cases in the ticket (F21.2)', () => {
      let spec: { id: string; code: string };
      let covering: { id: string; code: string };
      const words = async (itemId: string) => {
        const { types } = await inCompany(acme, (tx) => tx.toolMapping.findFirstOrThrow({ where: { projectId: acme.projectIds[0], system: t.tool } }));
        const session = await connector.open(contextOf(acme), { id: t.projectId, name: '', area: null });
        const stage = itemId === feature.id ? 'feature' : 'user_story';
        const [ticket] = await session.read([ticketsOf(itemId)[0]!.id], () => (types as unknown as ProjectTypes)[stage]);
        return connector.plainText(ticket!.values.description);
      };
      const FR1 = { id: 'FR-01', text: 'The link expires after 30 minutes', priority: 'must' };
      const FR2 = { id: 'FR-02', text: 'A new link <can> be asked for', priority: 'should' };
      const UC1 = { id: 'UC-01', goal: 'Open the link', actor: 'New customer', steps: 'Open the mail\nPress the link', result: 'The page opens' };
      const newSpecVersion = async (data: Record<string, unknown>) => {
        await http().post(url(acme, `/items/${spec.id}/reopen`)).set(acmeAdmin).send({ reason: 'A change' }).expect((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
        await approve(acme, spec.id, data);
        await jobs.runDue(later(1));
      };

      it('US-2105 a Feature shows the requirements of its specification once that is approved', async () => {
        expect(await words(feature.id)).not.toContain('FR-01');
        spec = await create(acme, acmeAdmin, 'functional_spec', 'Links', feature.id);
        await approve(acme, spec.id, { requirements: [FR1, FR2], use_cases: [UC1] });
        await jobs.runDue(later(1));
        const text = await words(feature.id);
        expect(text).toContain('Functional requirements');
        expect(text).toContain('FR-01 (Must): The link expires after 30 minutes');
        expect(text).toContain('FR-02 (Should): A new link <can> be asked for');
        expect(text).toContain('UC-01: Open the link');
        expect(text).not.toContain('Press the link');
        // The same version again: nothing to approve, and nobody's edit.
        await readBack();
        expect((await shown(acme, acmeAdmin, feature.id)).proposal).toBeNull();
      });

      it('US-2104 a story shows the ones it covers, with the steps', async () => {
        covering = await create(acme, acmeAdmin, 'user_story', 'Follow the link', feature.id);
        await approve(acme, covering.id, { requirements: [`${spec.code}/FR-01`], use_cases: [`${spec.code}/UC-01`] });
        await jobs.runDue(later(1));
        const text = await words(covering.id);
        expect(text).toContain('Requirements covered');
        expect(text).toContain('FR-01 (Must): The link expires after 30 minutes');
        expect(text).not.toContain('FR-02');
        expect(text).toContain('Press the link');
        expect(text).toContain('Result: The page opens');
      });

      it('US-2105 a new version of the specification updates only the tickets it changes', async () => {
        const sends = (id: string) => inCompany(acme, (tx) => tx.syncJob.count({ where: { itemId: id, kind: 'push_item' } }));
        const before = [await sends(feature.id), await sends(covering.id)];
        await newSpecVersion({ requirements: [FR1, { ...FR2, text: 'Two new links a day' }], use_cases: [UC1] });
        expect(await words(feature.id)).toContain('Two new links a day');
        expect([await sends(feature.id), await sends(covering.id)]).toEqual([before[0]! + 1, before[1]!]);
        await newSpecVersion({ requirements: [FR2], use_cases: [UC1] });
        expect(await words(covering.id)).toContain('FR-01: no longer in the approved specification');
        expect(ticketsOf(covering.id)).toHaveLength(1);
      });

      it('does not write over an edit that waits for the owner', async () => {
        t.edit('one', ticketsOf(feature.id)[0]!.id, { title: 'Edited meanwhile' });
        await newSpecVersion({ requirements: [FR1], use_cases: [UC1] });
        expect((await lastJob(acme, feature.id)).result).toEqual({ skipped: 'edited_in_tool' });
        expect(ticketsOf(feature.id)[0]!.title).toBe('Edited meanwhile');
        await readBack();
        const { proposal } = await shown(acme, acmeAdmin, feature.id);
        await http().post(url(acme, `/items/${feature.id}/ticket/proposals/${proposal.id}`)).set(acmeAdmin).send({ decision: 'keep_approved' }).expect(200);
        await jobs.runDue(later(1));
        expect(ticketsOf(feature.id)[0]!.title).toBe('Identity check');
        expect(await words(feature.id)).toContain('FR-01 (Must)');
      });
    });

    describe('keeping companies apart', () => {
      it('each company writes to its own site only', async () => {
        const before = t.tickets('one').length;
        const request = await create(globex, globexAdmin, 'business_request', 'Globex request');
        await inCompany(globex, async (tx) => {
          await tx.$executeRaw`UPDATE item_versions SET status = 'in_review', submitted_at = now() WHERE item_id = ${request.id}::uuid`;
          await tx.$executeRaw`UPDATE item_versions SET status = 'approved', decided_at = now() WHERE item_id = ${request.id}::uuid`;
          await tx.$executeRaw`UPDATE items SET status = 'in_review' WHERE id = ${request.id}::uuid`;
          await tx.$executeRaw`UPDATE items SET status = 'approved' WHERE id = ${request.id}::uuid`;
        });
        const other = await create(globex, globexAdmin, 'epic', 'Globex secret plan', request.id);
        await approve(globex, other.id, { objective: 'Secret.' });
        await jobs.runDue();
        expect(ticketsOf(other.id, 'two')).toHaveLength(1);
        expect(t.tickets('one')).toHaveLength(before);
        expect(t.tickets('two')).toHaveLength(1);
        await http().get(url(globex, `/items/${other.id}/ticket`)).set(acmeAdmin).expect(404);
        await http().get(url(globex, '/project-tool/mapping')).set(acmeAdmin).expect(404);
      });
    });
  });
}
