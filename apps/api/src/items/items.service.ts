import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../access/permission.service.js';
import { allowedActions, decide, STAGES, type Action, type Stage } from '../access/permissions.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ListsService, type TenantLists } from '../forms/lists.service.js';
import { ToolDefectsService } from '../integrations/project-tools/defects.service.js';
import { branchRegex, suggestBranch } from '../forms/branch-pattern.js';
import { runChecks } from '../forms/checks.js';
import type { Prisma } from '../generated/prisma/client.js';
import { approvedData, derivedOptions, optionValues } from '../forms/derived-options.js';
import { IMPLEMENTATION_V1 } from '../forms/definitions/implementation.js';
import { QA_VALIDATION_V1 } from '../forms/definitions/qa-validation.js';
import { JUNIT_MAX_LENGTH, matchJUnit, parseJUnit } from '../forms/junit.js';
import { CODE_PREFIX, formVersion, latestForm } from '../forms/registry.js';
import type { FormDefinition, TenantListKey } from '../forms/types.js';
import { validateFormData } from '../forms/validate.js';
import { canMove, EDITABLE } from './moves.js';
import { childStages, FROM_PARENT } from './parents.js';
import { releasedIn } from './releases.js';
import { languageInput, type Language } from '../i18n/languages.js';

const createInput = z.object({
  stage: z.enum(STAGES),
  title: z.string().trim().min(1).max(120),
  /** Start from this item (US-406): a Feature from its Epic, a story from its Feature. */
  parentId: z.uuid().optional(),
});

const saveInput = z.object({
  /** The revision the person started from; a newer one means a colleague saved. */
  revision: z.number().int().min(1),
  title: z.string().trim().min(1).max(120),
  ownerId: z.string().uuid(),
  contributorIds: z.array(z.string().uuid()).max(50).default([]),
  contentLanguage: languageInput,
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  data: z.record(z.string(), z.unknown()),
});

/** Saves closer together than this are one stretch of work in the audit log. */
const AUDIT_QUIET_MS = 15 * 60_000;


const ITEM_FIELDS = {
  id: true,
  projectId: true,
  stage: true,
  code: true,
  title: true,
  status: true,
  blockedReason: true,
  blockedAt: true,
  ownerId: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Items of the five stages and their form versions (Epic 2). An item is
 * created with a title only; its form is saved as a draft that is checked
 * field by field against the stage's form definition.
 */
@Injectable()
export class ItemsService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly lists: ListsService,
    private readonly defects: ToolDefectsService,
  ) {}

  /**
   * Items are read by project members (and support, read only). A tenant
   * admin who is not on the project manages it but does not read its items.
   */
  async assertReader(ctx: TenantContext, projectId: string) {
    const facts = await this.permissions.assertProject(ctx, projectId, 'view', undefined);
    if (!facts.isProjectMember && !facts.supportAccess) throw new NotFoundException({ code: 'NOT_FOUND' });
    return facts;
  }

  async list(ctx: TenantContext, projectId: string) {
    await this.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, (tx) =>
      tx.item.findMany({
        where: { projectId },
        select: ITEM_FIELDS,
        orderBy: [{ updatedAt: 'desc' }],
      }),
    );
  }

  async create(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(createInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'create', input.stage);
    const form = latestForm(input.stage);
    if (!form) throw new BadRequestException({ code: 'FORM_NOT_AVAILABLE', stage: input.stage });

    return this.db.withTenant(ctx, async (tx) => {
      const data = await this.startingData(tx, projectId, input.stage, input.parentId);
      const code = await this.nextCode(tx, ctx.tenantId, CODE_PREFIX[input.stage]);
      const language = await this.languageFor(tx, ctx);
      const item = await tx.item.create({
        data: {
          tenantId: ctx.tenantId,
          projectId,
          stage: input.stage,
          code,
          title: input.title,
          ownerId: ctx.userId,
          createdById: ctx.userId,
        },
        select: ITEM_FIELDS,
      });
      await tx.itemVersion.create({
        data: {
          tenantId: ctx.tenantId,
          itemId: item.id,
          number: 1,
          formKey: form.key,
          formVersion: form.version,
          contentLanguage: language,
          editorIds: [ctx.userId],
          ...(data ? { data: data.values as Prisma.InputJsonObject } : {}),
        },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.created',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { code, stage: input.stage, ...(data ? { from: data.parentCode } : {}) },
      });
      return item;
    });
  }

  async get(ctx: TenantContext, projectId: string, itemId: string) {
    const facts = await this.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const { item, version, form } = await this.load(tx, projectId, itemId);
      const lists = (version.lists as TenantLists | null) ?? (await this.lists.read(tx));
      const linkable = await this.linkableItems(tx, projectId, form, itemId);
      const options = await derivedOptions(tx, projectId, form, (version.data ?? {}) as Record<string, unknown>, itemId);
      const files = await tx.itemFile.findMany({
        where: { itemId },
        select: { id: true, name: true, contentType: true, size: true, scanStatus: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      });
      const mayEdit =
        decide(facts, 'edit', item.stage as Stage).allowed &&
        EDITABLE.has(version.status) &&
        (item.ownerId === ctx.userId || version.contributorIds.includes(ctx.userId));
      const [versions, history] = await Promise.all([
        tx.itemVersion.findMany({
          where: { itemId },
          select: { number: true, status: true, submittedAt: true, decidedAt: true, createdAt: true },
          orderBy: { number: 'asc' },
        }),
        this.history(tx, itemId),
      ]);
      const isEditor = item.ownerId === ctx.userId || version.contributorIds.includes(ctx.userId);
      const may = (action: Action, stage = item.stage as Stage) => decide(facts, action, stage).allowed;
      const startable = await this.startable(tx, projectId, item, (stage) => may('create', stage));
      return {
        item,
        version: {
          id: version.id,
          number: version.number,
          status: version.status,
          submittedAt: version.submittedAt,
          formKey: version.formKey,
          formVersion: version.formVersion,
          contentLanguage: version.contentLanguage,
          contributorIds: version.contributorIds,
          tags: version.tags,
          data: version.data,
          revision: version.revision,
          updatedAt: version.updatedAt,
        },
        form,
        lists,
        linkable,
        /** Choices that come from linked items, per derived_choice field. */
        options,
        files,
        canEdit: mayEdit,
        /** The moves this person may make now; the API checks again. */
        moves: {
          submit: may('submit') && isEditor && canMove('submit', version.status),
          withdraw: may('submit') && isEditor && canMove('withdraw', version.status),
          reopen: may('reopen') && item.ownerId === ctx.userId && canMove('reopen', version.status),
          block: may('edit'),
        },
        versions,
        history,
        permissions: allowedActions(facts).stages[item.stage as Stage],
        /** Stages this person may start from this item (US-406). */
        startable,
        /** US-1607: the approved releases this item went out in. */
        releasedIn: await releasedIn(tx, itemId),
      };
    });
  }

  /**
   * Throws unless the caller may change this item's current version: a role
   * that writes the stage, owner or contributor, and a version still open.
   */
  async assertEditor(ctx: TenantContext, projectId: string, itemId: string) {
    const stage = await this.db.withTenant(ctx, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: { stage: true } });
      if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
      return item.stage as Stage;
    });
    await this.permissions.assertProject(ctx, projectId, 'edit', stage);
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.load(tx, projectId, itemId);
      const { item, version } = loaded;
      if (item.ownerId !== ctx.userId && !version.contributorIds.includes(ctx.userId)) {
        throw new ForbiddenException({ code: 'NOT_AN_EDITOR' });
      }
      if (!EDITABLE.has(version.status)) throw new ConflictException({ code: 'NOT_EDITABLE', status: version.status });
      return { ...loaded, stage };
    });
  }

  /** Saves the current draft; the screen calls it about a second after each change (US-205). */
  async saveDraft(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(saveInput, raw);
    const { stage } = await this.assertEditor(ctx, projectId, itemId);

    return this.db.withTenant(ctx, async (tx) => {
      const { item, version, form } = await this.load(tx, projectId, itemId);
      if (item.ownerId !== ctx.userId && !version.contributorIds.includes(ctx.userId)) {
        throw new ForbiddenException({ code: 'NOT_AN_EDITOR' });
      }
      if (!EDITABLE.has(version.status)) throw new ConflictException({ code: 'NOT_EDITABLE', status: version.status });
      if (input.revision !== version.revision) throw await this.changed(tx, version);

      const members = await tx.projectMembership.findMany({ where: { projectId }, select: { userId: true, roles: true } });
      const memberIds = new Set(members.map((m) => m.userId));
      const fieldErrors: { field: string; code: string }[] = [];
      const owner = members.find((m) => m.userId === input.ownerId);
      if (!owner) fieldErrors.push({ field: 'ownerId', code: 'NOT_A_MEMBER' });
      else if (!decide(factsFor(owner.roles), 'edit', stage).allowed) fieldErrors.push({ field: 'ownerId', code: 'ROLE_CANNOT_OWN' });
      input.contributorIds.forEach((id, i) => {
        if (!memberIds.has(id)) fieldErrors.push({ field: `contributorIds.${i}`, code: 'NOT_A_MEMBER' });
      });

      const lists = await this.lists.read(tx);
      const linkable = await this.linkableItems(tx, projectId, form, itemId);
      const files = await tx.itemFile.findMany({ where: { itemId }, select: { id: true } });
      const result = validateFormData(form, input.data, {
        members: memberIds,
        files: new Set(files.map((f) => f.id)),
        tenantLists: listKeys(lists),
        linkable: Object.fromEntries(Object.entries(linkable).map(([s, items]) => [s, new Set(items.map((i) => i.id))])),
      });
      const errors = [...fieldErrors, ...result.errors.map((e) => ({ ...e, field: `data.${e.field}` }))];
      if (errors.length) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: errors });

      // Only one save per revision wins, even when two arrive together.
      const updated = await tx.itemVersion.updateMany({
        where: { id: version.id, revision: version.revision },
        data: {
          contentLanguage: input.contentLanguage,
          contributorIds: [...new Set(input.contributorIds)],
          tags: [...new Set(input.tags)],
          data: result.data as object,
          editorIds: version.editorIds.includes(ctx.userId) ? version.editorIds : [...version.editorIds, ctx.userId],
          updatedById: ctx.userId,
          revision: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw await this.changed(tx, version);
      await tx.item.update({ where: { id: item.id }, data: { title: input.title, ownerId: input.ownerId } });
      // US-1505: a QA validation's saved defects go to the board as Bugs.
      await this.defects.onSaved(tx, ctx, { id: item.id, projectId, stage: item.stage }, version.data, result.data);
      // Autosave saves every few seconds; the audit log records a stretch of
      // work once: a new editor, or the first save after a quiet period.
      const quiet = Date.now() - version.updatedAt.getTime() > AUDIT_QUIET_MS;
      const newEditor = version.updatedById !== ctx.userId;
      if (quiet || newEditor || input.ownerId !== item.ownerId) await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item.draft_saved',
        recordType: 'Item',
        recordId: item.id,
        correlationId: ctx.correlationId,
        details: { code: item.code, version: version.number, ownerChanged: input.ownerId !== item.ownerId },
      });
      return { revision: version.revision + 1, data: result.data, savedAt: new Date().toISOString() };
    });
  }

  /**
   * Runs the checks on Submit against the saved draft (US-209). Errors will
   * block Submit (F2.4); warnings are shown and let the person carry on.
   */
  async check(ctx: TenantContext, projectId: string, itemId: string) {
    await this.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const loaded = await this.load(tx, projectId, itemId);
      const findings = await this.runChecks(tx, projectId, loaded);
      return {
        revision: loaded.version.revision,
        errors: findings.filter((f) => f.severity === 'error').map(({ check, field }) => ({ check, field })),
        warnings: findings.filter((f) => f.severity === 'warning').map(({ check, field }) => ({ check, field })),
      };
    });
  }

  async runChecks(tx: Tx, projectId: string, { item, version, form }: LoadedItem) {
    const data = (version.data ?? {}) as Record<string, unknown>;
    const members = await tx.projectMembership.findMany({
      where: { projectId, membership: { status: 'active' } },
      select: { userId: true },
    });
    const linkKeys = form.fields.filter((f) => f.type === 'link').map((f) => f.key);
    const linkedIds = linkKeys.flatMap((k) => [data[k]].flat()).filter((v): v is string => typeof v === 'string');
    // A linked item counts as approved while it has an approved version, even
    // when a newer draft of it is open (Reopen).
    const linked = linkedIds.length
      ? await tx.item.findMany({
          where: { projectId, id: { in: linkedIds } },
          select: { id: true, status: true, versions: { where: { status: 'approved' }, select: { id: true } } },
        })
      : [];
    const lists = (version.lists as TenantLists | null) ?? (await this.lists.read(tx));
    const options = optionValues(await derivedOptions(tx, projectId, form, data, item.id));
    // US-903: links that did not answer when last checked.
    const failed = await tx.linkCheck.findMany({ where: { itemId: item.id, ok: false }, select: { url: true } });
    const patterns = await this.patterns(tx, projectId, form, data);
    return runChecks(form, {
      data,
      ownerId: item.ownerId,
      activeMembers: new Set(members.map((m) => m.userId)),
      linkedStatus: new Map(linked.map((l) => [l.id, l.versions.length ? 'approved' : (l.status as string)])),
      tenantLists: listKeys(lists),
      options,
      today: new Date(),
      unreachable: new Set(failed.map((f) => f.url)),
      patterns,
    });
  }

  /** Company patterns the checks test fields against: the branch name of a development plan (US-1104). */
  private async patterns(tx: Tx, projectId: string, form: FormDefinition, data: Record<string, unknown>): Promise<Record<string, RegExp>> {
    if (!form.fields.some((f) => f.key === 'branch') || form.key !== 'development_preparation') return {};
    const storyId = typeof data.story === 'string' ? data.story : undefined;
    const story = storyId ? await tx.item.findFirst({ where: { id: storyId, projectId }, select: { code: true } }) : null;
    const regex = branchRegex(await this.lists.branchPattern(tx), story?.code);
    return regex ? { branch: regex } : {};
  }

  /**
   * Choices from linked items for the saved draft; the screen asks again
   * after autosave stores a new parent.
   */
  async options(ctx: TenantContext, projectId: string, itemId: string) {
    await this.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const { version, form } = await this.load(tx, projectId, itemId);
      return derivedOptions(tx, projectId, form, (version.data ?? {}) as Record<string, unknown>, itemId);
    });
  }

  /**
   * Test cases another test strategy of this project holds (US-1204), to copy
   * into this one. Copies keep their words but lose their number and their
   * story and criterion, which belong to the other Feature: they come back as
   * drafts to link and get new numbers on the next save.
   */
  /**
   * US-1503: matches a JUnit XML report to the test run's cases by TC
   * number. Only an editor of the run may import; nothing is saved, the
   * screen fills the results in and autosaves.
   */
  async junitResults(ctx: TenantContext, projectId: string, itemId: string, xml: unknown) {
    const loaded = await this.assertEditor(ctx, projectId, itemId);
    if (loaded.item.stage !== 'qa_validation') throw new ConflictException({ code: 'NOT_A_TEST_RUN' });
    if (typeof xml !== 'string' || !/<testcase\b/.test(xml) || xml.length > JUNIT_MAX_LENGTH) throw new BadRequestException({ code: 'JUNIT_INVALID' });
    const tests = parseJUnit(xml);
    const cases = await this.db.withTenant(ctx, async (tx) => {
      const options = await derivedOptions(tx, projectId, loaded.form, (loaded.version.data ?? {}) as Record<string, unknown>, itemId);
      return (options['@strategy_test_cases'] ?? []).map((o) => o.value);
    });
    return { tests: tests.length, ...matchJUnit(cases, tests) };
  }

  async copyableTestCases(ctx: TenantContext, projectId: string, itemId: string) {
    await this.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const { item } = await this.load(tx, projectId, itemId);
      if (item.stage !== 'test_strategy') throw new ConflictException({ code: 'NOT_A_TEST_STRATEGY' });
      const others = await tx.item.findMany({
        where: { projectId, stage: 'test_strategy', id: { not: itemId } },
        orderBy: { code: 'asc' },
        select: { id: true, code: true, title: true, versions: { orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
      });
      return others
        .map((o) => {
          const rows = (o.versions[0]?.data as Record<string, unknown> | null)?.test_cases;
          const cases = (Array.isArray(rows) ? rows : []).flatMap((r) => {
            if (typeof r !== 'object' || r === null) return [];
            const row = r as Record<string, unknown>;
            const copy: Record<string, unknown> = {};
            for (const key of ['title', 'kind', 'steps', 'expected', 'priority', 'automate']) if (row[key] !== undefined) copy[key] = row[key];
            return [copy];
          });
          return { id: o.id, code: o.code, title: o.title, cases };
        })
        .filter((o) => o.cases.length > 0);
    });
  }

  /**
   * The new item's first draft when it starts from a parent (US-406): the
   * link to the parent, which must be in the same project.
   */
  /**
   * Stages this person may start from this item (US-406). A technical
   * specification needs something to cover: the Feature must be approved and
   * have an approved functional specification (US-1001).
   */
  private async startable(tx: Tx, projectId: string, item: { id: string; stage: string; status: string }, mayCreate: (stage: Stage) => boolean) {
    let stages = childStages(item.stage as Stage).filter(mayCreate);
    if (stages.includes('development_preparation')) return (await this.planStartable(tx, projectId, item)) ? stages : stages.filter((s) => s !== 'development_preparation');
    const featureApproved = item.status === 'approved' || (await tx.itemVersion.count({ where: { itemId: item.id, status: 'approved' } })) > 0;
    // US-1201: a test strategy is started from an approved Feature.
    if (stages.includes('test_strategy') && !featureApproved) stages = stages.filter((s) => s !== 'test_strategy');
    // US-1401: an implementation record is started from an approved development plan.
    if (stages.includes('implementation') && !featureApproved) stages = stages.filter((s) => s !== 'implementation');
    // US-1501: a test run starts from an approved test strategy once a story of its Feature has an approved implementation.
    if (stages.includes('qa_validation') && !(featureApproved && (await this.qaStartable(tx, projectId, item.id)))) stages = stages.filter((s) => s !== 'qa_validation');
    if (!stages.includes('technical_spec')) return stages;
    const specs = await tx.item.findMany({
      where: { projectId, stage: 'functional_spec', versions: { some: { status: 'approved' } } },
      select: { versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
    });
    const covered = specs.some((s) => {
      const features = (s.versions[0]?.data as Record<string, unknown> | null)?.features;
      return Array.isArray(features) && features.includes(item.id);
    });
    return covered && featureApproved ? stages : stages.filter((s) => s !== 'technical_spec');
  }

  /** US-1501: a story of the strategy's Feature has an approved implementation record. */
  private async qaStartable(tx: Tx, projectId: string, strategyId: string) {
    const strategy = (await approvedData(tx, projectId, 'test_strategy', strategyId))[0];
    const featureId = strategy?.data.feature;
    if (typeof featureId !== 'string') return false;
    const stories = new Set((await approvedData(tx, projectId, 'user_story')).filter((s) => s.data.parent_feature === featureId).map((s) => s.id));
    const plans = new Set((await approvedData(tx, projectId, 'development_preparation')).filter((p) => stories.has(p.data.story as string)).map((p) => p.id));
    return (await approvedData(tx, projectId, 'implementation')).some((r) => plans.has(r.data.plan as string));
  }

  /**
   * A development plan builds on an approved story whose Feature has an
   * approved technical specification (US-1101).
   */
  private async planStartable(tx: Tx, projectId: string, story: { id: string }) {
    const approved = await tx.itemVersion.findFirst({
      where: { itemId: story.id, status: 'approved' },
      orderBy: { number: 'desc' },
      select: { data: true },
    });
    const featureId = (approved?.data as Record<string, unknown> | null)?.parent_feature;
    if (typeof featureId !== 'string') return false;
    const specs = await tx.item.findMany({
      where: { projectId, stage: 'technical_spec', versions: { some: { status: 'approved' } } },
      select: { versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
    });
    return specs.some((s) => (s.versions[0]?.data as Record<string, unknown> | null)?.feature === featureId);
  }

  private async startingData(tx: Tx, projectId: string, stage: Stage, parentId: string | undefined) {
    if (!parentId) return undefined;
    const rule = FROM_PARENT[stage];
    if (!rule) throw new BadRequestException({ code: 'NO_PARENT_STAGE', stage });
    const parent = await tx.item.findFirst({ where: { id: parentId, projectId }, select: { stage: true, code: true, title: true } });
    if (!parent) throw new NotFoundException({ code: 'NOT_FOUND' });
    if (parent.stage !== rule.parent) throw new BadRequestException({ code: 'WRONG_PARENT_STAGE', expected: rule.parent });
    const values: Record<string, unknown> = { [rule.field]: rule.many ? [parentId] : parentId };
    // A first branch name from the story code (US-1101), in the company's pattern.
    if (stage === 'development_preparation') values.branch = suggestBranch(await this.lists.branchPattern(tx), parent.code, parent.title);
    if (stage === 'implementation') Object.assign(values, await this.fromPlan(tx, projectId, parentId));
    if (stage === 'qa_validation') Object.assign(values, await this.fromStrategy(tx, projectId, parentId));
    return { parentCode: parent.code, values };
  }

  /**
   * A test run's first draft (US-1501): a row for every case of the
   * strategy's approved version, and one for each non-functional measure.
   */
  private async fromStrategy(tx: Tx, projectId: string, strategyId: string) {
    const options = await derivedOptions(tx, projectId, QA_VALIDATION_V1, { strategy: strategyId });
    const values: Record<string, unknown> = {};
    const cases = options['@strategy_test_cases'] ?? [];
    const measures = options['@strategy_measures'] ?? [];
    if (cases.length) values.results = cases.map((o) => ({ case: o.value }));
    if (measures.length) values.non_functional = measures.map((o) => ({ measure: o.value }));
    return values;
  }

  /**
   * An implementation record's first draft from its plan (US-1401, US-1402):
   * the plan's branch and Definition of Done as approved, and a row for each
   * pull request linked to the story or the plan that is not closed.
   */
  private async fromPlan(tx: Tx, projectId: string, planId: string) {
    const plan = (await approvedData(tx, projectId, 'development_preparation', planId))[0];
    if (!plan) return {};
    const values: Record<string, unknown> = {};
    for (const key of ['branch', 'definition_of_done', 'dod_exceptions']) if (plan.data[key] !== undefined) values[key] = plan.data[key];
    const pulls = await derivedOptions(tx, projectId, IMPLEMENTATION_V1, { plan: planId });
    const open = pulls['@plan_pull_requests'].filter((o) => !o.label.endsWith('(closed)'));
    if (open.length) values.pull_requests = open.map((o) => ({ pull_request: o.value }));
    return values;
  }

  /** Status moves and Blocked changes, newest first, with who made them. */
  async history(tx: Tx, itemId: string) {
    const rows = await tx.itemHistory.findMany({ where: { itemId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const people = await tx.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.actorId))] } },
      select: { id: true, displayName: true },
    });
    const names = new Map(people.map((p) => [p.id, p.displayName]));
    return rows.map((r) => ({
      versionNumber: r.versionNumber,
      action: r.action,
      fromStatus: r.fromStatus,
      toStatus: r.toStatus,
      comment: r.comment,
      actorName: names.get(r.actorId) ?? null,
      at: r.createdAt,
    }));
  }

  /** "A colleague saved this draft meanwhile" (US-206): who, and when. */
  private async changed(tx: Tx, version: { id: string }) {
    const latest = await tx.itemVersion.findUniqueOrThrow({
      where: { id: version.id },
      select: { revision: true, updatedAt: true, updatedById: true },
    });
    const by = latest.updatedById
      ? await tx.user.findUnique({ where: { id: latest.updatedById }, select: { displayName: true } })
      : null;
    return new ConflictException({
      code: 'DRAFT_CHANGED',
      revision: latest.revision,
      savedBy: by?.displayName ?? null,
      savedAt: latest.updatedAt.toISOString(),
    });
  }

  async load(tx: Tx, projectId: string, itemId: string) {
    const item = await tx.item.findFirst({ where: { id: itemId, projectId }, select: ITEM_FIELDS });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
    const version = await tx.itemVersion.findFirstOrThrow({
      where: { itemId },
      orderBy: { number: 'desc' },
    });
    const form = formVersion(version.formKey, version.formVersion);
    if (!form) throw new Error(`form ${version.formKey} v${version.formVersion} is not registered`);
    return { item, version, form };
  }

  /** Items the form's link fields may point to: same project, target stage. */
  private async linkableItems(tx: Tx, projectId: string, form: FormDefinition, selfId: string) {
    const targets = [...new Set(form.fields.flatMap((f) => (f.type === 'link' ? [f.target] : [])))];
    const result: Record<string, { id: string; code: string; title: string; status: string }[]> = {};
    for (const stage of targets) {
      result[stage] = await tx.item.findMany({
        where: { projectId, stage, id: { not: selfId } },
        select: { id: true, code: true, title: true, status: true },
        orderBy: { code: 'asc' },
      });
    }
    return result;
  }

  private async nextCode(tx: Tx, tenantId: string, prefix: string) {
    const [{ last }] = await tx.$queryRaw<{ last: number }[]>`
      INSERT INTO item_counters (tenant_id, prefix, last) VALUES (${tenantId}::uuid, ${prefix}, 1)
      ON CONFLICT (tenant_id, prefix) DO UPDATE SET last = item_counters.last + 1
      RETURNING last`;
    return `${prefix}-${String(last).padStart(4, '0')}`;
  }

  private async languageFor(tx: Tx, ctx: TenantContext): Promise<Language> {
    const [user, settings] = await Promise.all([
      tx.user.findUnique({ where: { id: ctx.userId }, select: { preferredLanguage: true } }),
      tx.tenantSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { defaultLanguage: true } }),
    ]);
    return user?.preferredLanguage ?? settings?.defaultLanguage ?? 'en';
  }
}

export type LoadedItem = Awaited<ReturnType<ItemsService['load']>>;

/** A project member's facts, for asking whether their roles may own a stage. */
function factsFor(roles: string[]) {
  return { roles, isProjectMember: true, projectAdmin: false, tenantAdmin: false, supportAccess: false };
}

function listKeys(lists: TenantLists): Record<TenantListKey, string[]> {
  return Object.fromEntries(Object.entries(lists).map(([k, entries]) => [k, entries.map((e) => e.key)])) as Record<
    TenantListKey,
    string[]
  >;
}

export function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
