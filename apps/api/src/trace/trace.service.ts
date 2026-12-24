import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../access/permission.service.js';
import { decide, type Stage } from '../access/permissions.js';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { ItemsService } from '../items/items.service.js';
import { parentIds } from '../items/parents.js';
import { approvedSpecsOf, requirementCoverage, uncoveredBy } from './coverage.js';
import { criteriaWithoutCase, partsOf, requirementsWithoutComponent } from './gaps.js';
import { approvedDesignData, designsOfStory, storiesWithoutDesign } from './designs.js';
import { implementationsOfStory } from './implementation.js';
import { bySeverity, openDefects } from './defects.js';
import { releasedIn } from '../items/releases.js';
import { casesWithoutResult, storiesWithoutImplementation } from './delivery.js';
import { casesToReview, criterionChanges, strategyBaselines, storyVersions, testCoverage, type StrategyItem } from './test-coverage.js';

export const LINK_TYPES = ['relates_to', 'depends_on', 'duplicates', 'replaces'] as const;

const linkInput = z.object({ toItemId: z.uuid(), type: z.enum(LINK_TYPES) });

interface Node {
  id: string;
  projectId: string;
  code: string;
  title: string;
  stage: string;
  status: string;
}
type Tree = Node & { children: Tree[] };
type Data = Record<string, unknown>;

/**
 * Request → Epic → Feature → story → plan → implementation record, and
 * Feature → test strategy → test run, or Feature → release: six steps at most.
 */
const MAX_DEPTH = 6;

/**
 * Traceability (Epic 4, F4.3): from any item, where it came from and what
 * came of it through the forms' parent links (US-412), the specification
 * requirements no story covers yet (US-413), and other links between items,
 * many-to-many and typed (US-414).
 */
@Injectable()
export class TraceService {
  constructor(
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
    private readonly items: ItemsService,
  ) {}

  async trace(ctx: TenantContext, projectId: string, itemId: string) {
    const facts = await this.items.assertReader(ctx, projectId);
    return this.db.withTenant(ctx, async (tx) => {
      const all = await this.projectItems(tx, projectId);
      const self = all.get(itemId);
      if (!self) throw new NotFoundException({ code: 'NOT_FOUND' });

      // US-1704: a release names its Features by code; it hangs under each of them.
      const idOfCode = new Map([...all.values()].map((i) => [i.code, i.id]));
      const parentsOfItem = (i: ProjectItem) =>
        i.stage === 'acceptance_release' ? strings(i.data.features).flatMap((c) => idOfCode.get(c) ?? []) : parentIds(i.stage, i.data);
      const parentsOf = (id: string) => parentsOfItem(all.get(id)!).filter((p) => all.has(p));
      const children = new Map<string, string[]>();
      for (const i of all.values()) {
        for (const p of parentsOfItem(i)) children.set(p, [...(children.get(p) ?? []), i.id]);
      }
      const grow = (id: string, next: (id: string) => string[], depth: number, seen: Set<string>): Tree[] =>
        depth >= MAX_DEPTH
          ? []
          : next(id)
              .filter((n) => all.has(n) && !seen.has(n))
              .sort((a, b) => all.get(a)!.code.localeCompare(all.get(b)!.code))
              .map((n) => ({ ...node(all.get(n)!), children: grow(n, next, depth + 1, new Set([...seen, n])) }));

      const links = await tx.itemLink.findMany({
        where: { OR: [{ fromItemId: itemId }, { toItemId: itemId }] },
        orderBy: { createdAt: 'asc' },
      });

      const up = grow(itemId, parentsOf, 0, new Set([itemId]));
      const down = grow(itemId, (id) => children.get(id) ?? [], 0, new Set([itemId]));

      // US-708: traceability goes on to code, the branches and pull requests linked to each item shown.
      const shown = new Set<string>([itemId]);
      const collect = (t: Tree[]) => t.forEach((n) => (shown.add(n.id), collect(n.children)));
      collect(up);
      collect(down);
      const codeLinks = await tx.codeLink.findMany({
        where: { itemId: { in: [...shown] }, dismissedAt: null },
        orderBy: [{ kind: 'desc' }, { stateChangedAt: 'desc' }],
        select: { itemId: true, kind: true, repositoryFullName: true, number: true, branch: true, title: true, state: true, url: true, ciState: true },
      });
      const code: Record<string, { kind: string; repository: string; number: number | null; branch: string; title: string | null; state: string; url: string; ci: string | null }[]> = {};
      for (const { itemId: id, repositoryFullName: repository, ciState, ...rest } of codeLinks) (code[id] ??= []).push({ repository, ...rest, ci: ciState });

      // F9.2: the screens and design files of a story (US-905); on a Feature,
      // its approved stories that no approved design covers yet (US-906).
      const designs = [...all.values()].filter((i) => i.stage === 'ux_ui_design');
      const storyDesigns = self.stage === 'user_story' ? designsOfStory(self.code, designs) : null;
      const withoutDesign =
        self.stage === 'feature'
          ? storiesWithoutDesign(
              [...all.values()].filter((i) => i.stage === 'user_story' && i.data.parent_feature === self.id),
              await approvedDesignData(tx, projectId),
            )
          : null;

      // F10.2: on a functional specification, the components covering each
      // requirement (US-1005); on a technical specification, the requirements
      // of the approved specifications it leaves out (US-1006).
      const techSpecs = [...all.values()].filter((i) => i.stage === 'technical_spec');
      const coverage = self.stage === 'functional_spec' ? requirementCoverage(self, techSpecs) : null;
      const uncoveredRequirements =
        self.stage === 'technical_spec' && typeof self.data.feature === 'string'
          ? uncoveredBy(self.data, await approvedSpecsOf(tx, projectId, self.data.feature))
          : self.stage === 'technical_spec'
            ? []
            : null;

      // F12.2: on a story, the test cases checking each of its acceptance
      // criteria (US-1205); on a test strategy, its cases whose criterion an
      // approved story version changed since the strategy was approved (US-1206).
      let testCoverageOf: ReturnType<typeof testCoverage> | null = null;
      let toReview: ReturnType<typeof casesToReview> | null = null;
      if (self.stage === 'user_story' || self.stage === 'test_strategy') {
        const strategyItems = [...all.values()].filter((i) => i.stage === 'test_strategy' && (self.stage === 'user_story' || i.id === self.id));
        const baselines = await strategyBaselines(tx, strategyItems.map((i) => i.id));
        const strategies: StrategyItem[] = strategyItems.map((i) => ({ ...i, baseline: baselines.get(i.id)! }));
        if (self.stage === 'user_story') {
          const versions = (await storyVersions(tx, [self.id])).get(self.id) ?? [];
          const approved = versions.filter((v) => v.decidedAt).sort((a, b) => b.number - a.number)[0];
          testCoverageOf = testCoverage({ code: self.code, data: approved?.data ?? self.data }, strategies, criterionChanges(versions));
        } else {
          const storyCodes = new Set(
            (Array.isArray(self.data.test_cases) ? (self.data.test_cases as Data[]) : [])
              .map((r) => (typeof r?.criterion === 'string' ? r.criterion.split('/AC-')[0] : ''))
              .filter(Boolean),
          );
          const stories = [...all.values()].filter((i) => i.stage === 'user_story' && storyCodes.has(i.code));
          const versions = await storyVersions(tx, stories.map((i) => i.id));
          const changes = new Map(stories.map((i) => [i.code, criterionChanges(versions.get(i.id) ?? [])]));
          toReview = casesToReview(strategies[0]!, changes);
        }
      }

      // US-1407: on a story, its implementation records and their pull requests.
      const implementations = self.stage === 'user_story' ? await implementationsOfStory(tx, projectId, self.id, [...all.values()]) : null;

      // US-1507: on a Feature or a story, its open defects, critical first.
      let defects: { counts: ReturnType<typeof bySeverity>; list: Awaited<ReturnType<typeof openDefects>> } | null = null;
      if (self.stage === 'feature' || self.stage === 'user_story') {
        const mine = (await openDefects(tx, [...all.values()])).filter((d) => (self.stage === 'feature' ? d.featureId : d.storyId) === self.id);
        defects = { counts: bySeverity(mine), list: mine.slice(0, 50) };
      }

      // US-1304: on a Feature, the criteria no test case checks and the requirements no component covers.
      const featureGaps =
        self.stage === 'feature'
          ? {
              criteria: await criteriaWithoutCase(tx, projectId, [...all.values()], self.id),
              requirements: await requirementsWithoutComponent(tx, projectId, [...all.values()], self.id),
            }
          : null;

      // US-1704: on a Feature, its approved stories not built yet, its test
      // cases with no result in the latest run, and whether a release covers
      // it; on a test run, its cases with no result.
      const everything = [...all.values()];
      const released = await releasedIn(tx, itemId);
      const delivery =
        self.stage === 'feature'
          ? {
              storiesWithoutImplementation: storiesWithoutImplementation(everything, self.id),
              casesWithoutResult: casesWithoutResult(everything, { featureId: self.id }),
              inNoRelease: self.status === 'approved' && released.length === 0,
            }
          : self.stage === 'qa_validation'
            ? { storiesWithoutImplementation: null, casesWithoutResult: casesWithoutResult(everything, { runId: self.id }), inNoRelease: false }
            : { storiesWithoutImplementation: null, casesWithoutResult: null, inNoRelease: false };

      return {
        item: node(self),
        ...delivery,
        criteriaWithoutCase: featureGaps?.criteria ?? null,
        requirementsWithoutComponent: featureGaps?.requirements ?? null,
        coverage,
        testCoverage: testCoverageOf,
        casesToReview: toReview,
        uncoveredRequirements,
        up,
        down,
        code,
        designs: storyDesigns,
        implementations,
        openDefects: defects,
        /** US-1607: the approved releases this item went out in. */
        releasedIn: released,
        storiesWithoutDesign: withoutDesign,
        links: links
          .filter((l) => all.has(l.fromItemId === itemId ? l.toItemId : l.fromItemId))
          .map((l) => {
            const out = l.fromItemId === itemId;
            return { id: l.id, type: l.type, direction: out ? ('out' as const) : ('in' as const), item: node(all.get(out ? l.toItemId : l.fromItemId)!) };
          }),
        uncovered: this.uncovered(self, all),
        uncoveredUseCases: this.uncovered(self, all, 'use_cases', 'goal'),
        canEdit: decide(facts, 'edit', self.stage as Stage).allowed,
      };
    });
  }

  /** Adds a typed link from this item to another of the same project (US-414). */
  async link(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(linkInput, raw);
    const from = await this.assertEditor(ctx, projectId, itemId);
    if (input.toItemId === itemId) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'toItemId', code: 'SAME_ITEM' }] });
    return this.db.withTenant(ctx, async (tx) => {
      const to = await tx.item.findFirst({ where: { id: input.toItemId, projectId }, select: { code: true } });
      if (!to) throw new NotFoundException({ code: 'NOT_FOUND' });
      const exists = await tx.itemLink.findFirst({ where: { fromItemId: itemId, toItemId: input.toItemId, type: input.type } });
      if (exists) throw new ConflictException({ code: 'ALREADY_LINKED' });
      const link = await tx.itemLink.create({
        data: { tenantId: ctx.tenantId, fromItemId: itemId, toItemId: input.toItemId, type: input.type, createdById: ctx.userId },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item_link.added',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { from: from.code, to: to.code, type: input.type },
      });
      return { id: link.id };
    });
  }

  /** Removes a link; whoever may edit either end may. */
  async unlink(ctx: TenantContext, projectId: string, itemId: string, linkId: string) {
    await this.assertEditor(ctx, projectId, itemId);
    return this.db.withTenant(ctx, async (tx) => {
      const link = await tx.itemLink.findFirst({
        where: { id: linkId, OR: [{ fromItemId: itemId }, { toItemId: itemId }] },
        select: { fromItemId: true, toItemId: true, type: true },
      });
      if (!link) throw new NotFoundException({ code: 'NOT_FOUND' });
      await tx.itemLink.delete({ where: { id: linkId } });
      const codes = await tx.item.findMany({ where: { id: { in: [link.fromItemId, link.toItemId] } }, select: { id: true, code: true } });
      const code = (id: string) => codes.find((c) => c.id === id)?.code;
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'item_link.removed',
        recordType: 'Item',
        recordId: itemId,
        correlationId: ctx.correlationId,
        details: { from: code(link.fromItemId), to: code(link.toItemId), type: link.type },
      });
      return { removed: true };
    });
  }

  /**
   * US-413: requirements of a specification that no story points to yet.
   * On a specification, its own; on a Feature, those of the specifications
   * covering it. Rejected and replaced stories don't count.
   * US-2103: the same for use cases (table 'use_cases', named by their goal).
   */
  private uncovered(self: ProjectItem, all: Map<string, ProjectItem>, table: 'requirements' | 'use_cases' = 'requirements', text = 'text') {
    if (self.stage !== 'functional_spec' && self.stage !== 'feature') return null;
    const specs =
      self.stage === 'functional_spec'
        ? [self]
        : [...all.values()].filter((i) => i.stage === 'functional_spec' && strings(i.data.features).includes(self.id));
    const covered = new Set(
      [...all.values()]
        .filter((i) => i.stage === 'user_story' && i.status !== 'rejected' && i.status !== 'superseded')
        .flatMap((i) => strings(i.data[table])),
    );
    return specs
      .sort((a, b) => a.code.localeCompare(b.code))
      .flatMap((spec) =>
        rows(spec.data[table])
          .filter((r) => typeof r.id === 'string' && !covered.has(`${spec.code}/${r.id}`))
          .map((r) => ({ specId: spec.id, specCode: spec.code, id: r.id as string, text: typeof r[text] === 'string' ? (r[text] as string) : '' })),
      );
  }

  /** Every item of the project with its latest version's data. */
  private async projectItems(tx: Tx, projectId: string) {
    const rows = await tx.item.findMany({
      where: { projectId },
      select: {
        id: true,
        projectId: true,
        code: true,
        title: true,
        stage: true,
        status: true,
        versions: { orderBy: { number: 'desc' }, take: 1, select: { data: true } },
      },
    });
    return new Map(rows.map(({ versions, ...i }) => [i.id, { ...i, data: (versions[0]?.data ?? {}) as Data }]));
  }

  private async assertEditor(ctx: TenantContext, projectId: string, itemId: string) {
    const item = await this.db.withTenant(ctx, (tx) => tx.item.findFirst({ where: { id: itemId, projectId }, select: { stage: true, code: true } }));
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND' });
    await this.permissions.assertProject(ctx, projectId, 'edit', item.stage as Stage);
    return item;
  }
}

type ProjectItem = Node & { data: Data };

function node(i: Node & { data?: Data }): Node & { parts?: ReturnType<typeof partsOf> } {
  const parts = i.data ? partsOf(i.stage, i.data) : null;
  return { id: i.id, projectId: i.projectId, code: i.code, title: i.title, stage: i.stage, status: i.status, ...(parts ? { parts } : {}) };
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [];
}

function rows(v: unknown): Data[] {
  return Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : [];
}

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw ?? {});
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
