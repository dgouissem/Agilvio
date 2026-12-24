import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PermissionService } from '../access/permission.service.js';
import { STAGES, type Stage } from '../access/permissions.js';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { AppConfig } from '../config.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { AI_PROVIDER, APP_CONFIG, PROMPT_LIBRARY } from '../tokens.js';
import { readStyle } from './drafting/style.js';
import type { PromptLibrary } from './prompts.js';
import { AiProviderError, type AiProvider } from './provider.js';

/** What the AI was shown, kept on the AIRequest. */
export interface AiSource {
  /** item_draft: the item being written, as its author has it now. */
  kind: 'item_version' | 'item_draft' | 'knowledge_centre' | 'none';
  id?: string;
  code?: string;
  versionNumber?: number;
}

export interface AiRun {
  purpose: string;
  promptId: string;
  values?: Record<string, string>;
  projectId?: string;
  /** The stage the material comes from; the person must be allowed to view it (US-516). */
  stage?: Stage;
  itemId?: string;
  sources?: AiSource[];
}

/** This month's AI spending against the company's limit (US-519). */
export interface AiUsage {
  /** First day of the month, UTC: the budget resets on the 1st. */
  month: string;
  spentEur: number;
  limitEur: number;
  /** At or over 80 % of the limit. */
  warning: boolean;
  /** At or over the limit: AI is paused until next month or a higher limit. */
  paused: boolean;
}

/** Share of the limit at which people are warned (US-519). */
export const WARNING_SHARE = 0.8;

/** Material an AI request may use, loaded with the person's rights (US-516). */
export interface AiItemMaterial {
  source: AiSource;
  stage: Stage;
  title: string;
  status: string;
  contentLanguage: string;
  /** The form version the data was saved with. */
  formVersion: number;
  data: Record<string, unknown>;
}

export interface AiResult {
  requestId: string;
  text: string;
  finish: 'done' | 'truncated' | 'refused';
  promptId: string;
  promptVersion: number;
  provider: string;
  model: string;
  usage: AiUsage;
}

const switchInput = z.object({
  enabled: z.boolean(),
  /** The data terms version the admin was shown; required to switch on. */
  termsVersion: z.string().max(50).optional(),
});

/**
 * Every AI call goes through here (US-502 to US-504): it checks the company
 * and project switches, renders a versioned prompt, calls the adapter and
 * writes the AIRequest, whatever the outcome.
 */
@Injectable()
export class AiService {
  constructor(
    @Inject(AI_PROVIDER) private readonly provider: AiProvider | null,
    @Inject(PROMPT_LIBRARY) private readonly prompts: PromptLibrary,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService,
  ) {}

  /**
   * US-1307: what the AI must know about a stage, from the prompt
   * stage-<stage> (stages 6 to 9 have one), for the {{stageNotes}} value.
   * Empty for a stage without notes.
   */
  stageNotes(stage: string): string {
    const id = `stage-${stage.replace(/_/g, '-')}`;
    return this.prompts.all().some((p) => p.id === id) ? this.prompts.systemText(id) : '';
  }

  /** For tenant admins: the provider, its data terms and the company switch. */
  async status(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const settings = await tx.tenantSettings.findUniqueOrThrow({
        where: { tenantId: ctx.tenantId },
        select: { aiEnabled: true, aiTerms: true, aiStyle: true },
      });
      return {
        configured: this.provider !== null,
        provider: this.provider?.info ?? null,
        enabled: settings.aiEnabled,
        acceptedTerms: settings.aiTerms,
        style: readStyle(settings.aiStyle),
        usage: await this.usage(tx, ctx.tenantId),
      };
    });
  }

  /** This month's spending and the limit, for anyone in the company (shown where AI is offered). */
  usageFor(ctx: TenantContext) {
    return this.db.withTenant(ctx, (tx) => this.usage(tx, ctx.tenantId));
  }

  /** US-519: the monthly limit in euros; 0 pauses AI. Audited. */
  async setLimit(ctx: TenantContext, raw: unknown) {
    const input = parse(z.object({ monthlyLimitEur: z.number().min(0).max(100_000).multipleOf(0.01) }), raw);
    await this.db.withTenant(ctx, async (tx) => {
      const before = await tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId }, select: { aiMonthlyLimitEur: true } });
      if (Number(before.aiMonthlyLimitEur) === input.monthlyLimitEur) return;
      await tx.tenantSettings.update({
        where: { tenantId: ctx.tenantId },
        data: { aiMonthlyLimitEur: new Prisma.Decimal(input.monthlyLimitEur.toFixed(2)) },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'tenant.ai_limit_changed',
        recordType: 'TenantSettings',
        recordId: ctx.tenantId,
        correlationId: ctx.correlationId,
        details: { limitBefore: Number(before.aiMonthlyLimitEur), limitAfter: input.monthlyLimitEur },
      });
    });
    return this.status(ctx);
  }

  /**
   * US-517: who used AI on what, for one month: totals by person, project,
   * purpose and outcome, and the requests themselves (newest first).
   */
  async report(ctx: TenantContext, month?: string) {
    const start = monthStart(month);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    return this.db.withTenant(ctx, async (tx) => {
      const where = { createdAt: { gte: start, lt: end } };
      const sum = { _sum: { costEur: true, inputTokens: true, outputTokens: true }, _count: { _all: true } } as const;
      const [total, byUser, byProject, byPurpose, byOutcome, requests] = await Promise.all([
        tx.aiRequest.aggregate({ where, ...sum }),
        tx.aiRequest.groupBy({ by: ['userId'], where, ...sum }),
        tx.aiRequest.groupBy({ by: ['projectId'], where, ...sum }),
        tx.aiRequest.groupBy({ by: ['purpose'], where, ...sum }),
        tx.aiRequest.groupBy({ by: ['outcome'], where, ...sum }),
        tx.aiRequest.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: 500,
          select: {
            id: true, createdAt: true, userId: true, projectId: true, itemId: true, purpose: true, promptId: true,
            promptVersion: true, provider: true, model: true, sources: true, inputTokens: true, outputTokens: true,
            costEur: true, outcome: true, errorCode: true,
          },
        }),
      ]);
      const userIds = [...new Set(byUser.map((r) => r.userId))];
      const projectIds = [...new Set(byProject.flatMap((r) => (r.projectId ? [r.projectId] : [])))];
      const itemIds = [...new Set(requests.flatMap((r) => (r.itemId ? [r.itemId] : [])))];
      const [people, projects, items] = await Promise.all([
        tx.tenantMembership.findMany({ where: { userId: { in: userIds } }, select: { user: { select: { id: true, displayName: true, email: true } } } }),
        tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, key: true, name: true } }),
        tx.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, code: true } }),
      ]);
      const personName = new Map(people.map((p) => [p.user.id, p.user.displayName || p.user.email]));
      const projectName = new Map(projects.map((p) => [p.id, `${p.key} ${p.name}`]));
      const itemCode = new Map(items.map((i) => [i.id, i.code]));
      const line = (r: { _sum: { costEur: Prisma.Decimal | null; inputTokens: number | null; outputTokens: number | null }; _count: { _all: number } }) => ({
        requests: r._count._all,
        costEur: Number(r._sum.costEur ?? 0),
        inputTokens: r._sum.inputTokens ?? 0,
        outputTokens: r._sum.outputTokens ?? 0,
      });
      const byCost = <T extends { costEur: number }>(rows: T[]) => rows.sort((a, b) => b.costEur - a.costEur);
      return {
        month: start.toISOString().slice(0, 7),
        total: line(total),
        usage: await this.usage(tx, ctx.tenantId),
        byPerson: byCost(byUser.map((r) => ({ userId: r.userId, name: personName.get(r.userId) ?? null, ...line(r) }))),
        byProject: byCost(byProject.map((r) => ({ projectId: r.projectId, name: r.projectId ? (projectName.get(r.projectId) ?? null) : null, ...line(r) }))),
        byPurpose: byCost(byPurpose.map((r) => ({ purpose: r.purpose, ...line(r) }))),
        byOutcome: byCost(byOutcome.map((r) => ({ outcome: r.outcome, ...line(r) }))),
        requests: requests.map((r) => ({
          ...r,
          costEur: Number(r.costEur),
          personName: personName.get(r.userId) ?? null,
          projectName: r.projectId ? (projectName.get(r.projectId) ?? null) : null,
          itemCode: r.itemId ? (itemCode.get(r.itemId) ?? null) : null,
        })),
      };
    });
  }

  /**
   * US-516: an item as the AI may see it: only in the active company, only
   * if the person may view its stage on its project, and only approved
   * versions when asked (drafts of parents are never a source).
   */
  async itemMaterial(ctx: TenantContext, projectId: string, itemId: string, options: { approvedOnly?: boolean } = {}): Promise<AiItemMaterial> {
    const item = await this.db.withTenant(ctx, (tx) =>
      tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true, stage: true } }),
    );
    if (!item || !(STAGES as readonly string[]).includes(item.stage)) throw new NotFoundException({ code: 'NOT_FOUND' });
    const stage = item.stage as Stage;
    await this.permissions.assertProject(ctx, projectId, 'view', stage);
    return this.db.withTenant(ctx, async (tx) => {
      const found = await tx.item.findFirstOrThrow({
        where: { id: itemId, projectId },
        select: {
          code: true,
          title: true,
          versions: {
            where: options.approvedOnly ? { status: { in: ['approved', 'superseded'] } } : {},
            orderBy: { number: 'desc' },
            take: options.approvedOnly ? 5 : 1,
            select: { number: true, status: true, contentLanguage: true, data: true, formVersion: true },
          },
        },
      });
      // The latest approved one; a superseded version only if nothing newer is approved.
      const version = options.approvedOnly
        ? (found.versions.find((v) => v.status === 'approved') ?? found.versions[0])
        : found.versions[0];
      if (!version) throw new ConflictException({ code: 'NO_APPROVED_VERSION' });
      return {
        source: { kind: 'item_version', id: itemId, code: found.code, versionNumber: version.number },
        stage,
        title: found.title,
        status: version.status,
        contentLanguage: version.contentLanguage,
        formVersion: version.formVersion,
        data: (version.data ?? {}) as Record<string, unknown>,
      };
    });
  }

  /** US-503: switch AI on or off for the company; switching on needs the current data terms. */
  async setCompanySwitch(ctx: TenantContext, raw: unknown) {
    const input = parse(switchInput, raw);
    const info = this.provider?.info;
    if (input.enabled) {
      if (!info) throw new ConflictException({ code: 'AI_NOT_CONFIGURED' });
      if (input.termsVersion !== info.dataTermsVersion) throw new BadRequestException({ code: 'AI_TERMS_NOT_ACCEPTED' });
    }
    await this.db.withTenant(ctx, async (tx) => {
      const before = await tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId }, select: { aiEnabled: true } });
      if (before.aiEnabled === input.enabled && !input.enabled) return;
      const terms = input.enabled && info
        ? { provider: info.id, model: info.model, region: info.region, termsVersion: info.dataTermsVersion, acceptedBy: ctx.userId, acceptedAt: new Date().toISOString() }
        : undefined;
      await tx.tenantSettings.update({
        where: { tenantId: ctx.tenantId },
        data: { aiEnabled: input.enabled, ...(terms ? { aiTerms: terms } : {}) },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'tenant.ai_switched',
        recordType: 'TenantSettings',
        recordId: ctx.tenantId,
        correlationId: ctx.correlationId,
        details: { enabled: input.enabled, ...(terms ? { provider: terms.provider, model: terms.model, termsVersion: terms.termsVersion } : {}) },
      });
    });
    return this.status(ctx);
  }

  /** US-503: keep AI out of one project, or let it back in. */
  async setProjectSwitch(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(z.object({ enabled: z.boolean() }), raw);
    return this.db.withTenant(ctx, async (tx) => {
      const before = await tx.project.findUnique({ where: { id: projectId }, select: { aiEnabled: true } });
      if (!before) throw new NotFoundException({ code: 'NOT_FOUND' });
      const project = await tx.project.update({ where: { id: projectId }, data: { aiEnabled: input.enabled }, select: { id: true, aiEnabled: true } });
      if (before.aiEnabled !== input.enabled) {
        await this.audit.record(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'project.ai_switched',
          recordType: 'Project',
          recordId: projectId,
          correlationId: ctx.correlationId,
          details: { enabled: input.enabled },
        });
      }
      return project;
    });
  }

  /**
   * Checks the provider answers, with a prompt that holds no company data.
   * Allowed while the company switch is off, so admins can test before
   * switching on.
   */
  testConnection(ctx: TenantContext) {
    return this.call(ctx, { purpose: 'connection_test', promptId: 'connection-test', sources: [{ kind: 'none' }] });
  }

  /** Runs one AI request for a person, in a company and project where AI is on. */
  async run(ctx: TenantContext, run: AiRun): Promise<AiResult> {
    // US-516: the AI works for the person, so it sees only what they may see.
    // Every member may view every stage; a tenant admin who is not on the
    // project may not read its items, and neither may their AI requests.
    if (run.projectId) await this.permissions.assertProject(ctx, run.projectId, 'view', run.stage ?? 'business_request');
    await this.assertAllowed(ctx, run.projectId);
    const usage = await this.usageFor(ctx);
    if (usage.paused) {
      throw new HttpException({ code: 'AI_LIMIT_REACHED', limitEur: usage.limitEur, spentEur: usage.spentEur }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.call(ctx, run);
  }

  /** AI is on for the company and, when given, the project. */
  async assertAllowed(ctx: TenantContext, projectId?: string, tx?: Tx) {
    if (!this.provider) throw new ServiceUnavailableException({ code: 'AI_NOT_CONFIGURED' });
    const check = async (t: Tx) => {
      const s = await t.tenantSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: { aiEnabled: true } });
      if (!s?.aiEnabled) throw new ForbiddenException({ code: 'AI_OFF' });
      if (projectId) {
        const p = await t.project.findUnique({ where: { id: projectId }, select: { aiEnabled: true } });
        if (!p) throw new NotFoundException({ code: 'NOT_FOUND' });
        if (!p.aiEnabled) throw new ForbiddenException({ code: 'AI_OFF_FOR_PROJECT' });
      }
    };
    return tx ? check(tx) : this.db.withTenant(ctx, check);
  }

  private async call(ctx: TenantContext, run: AiRun): Promise<AiResult> {
    const provider = this.provider;
    if (!provider) throw new ServiceUnavailableException({ code: 'AI_NOT_CONFIGURED' });
    const prompt = this.prompts.render(run.promptId, run.values);
    const started = Date.now();
    let answer: Awaited<ReturnType<AiProvider['ask']>> | null = null;
    let failure: AiProviderError | null = null;
    try {
      answer = await provider.ask({
        system: prompt.system,
        user: prompt.user,
        maxOutputTokens: prompt.maxOutputTokens,
        signal: AbortSignal.timeout(this.config.AI_TIMEOUT_SECONDS * 1000),
      });
    } catch (e) {
      failure = e instanceof AiProviderError ? e : new AiProviderError('PROVIDER_ERROR', 'The AI request failed');
    }
    const inputTokens = answer?.inputTokens ?? 0;
    const outputTokens = answer?.outputTokens ?? 0;
    const cost =
      (inputTokens * this.config.AI_PRICE_INPUT_EUR_PER_MTOK + outputTokens * this.config.AI_PRICE_OUTPUT_EUR_PER_MTOK) / 1_000_000;
    const outcome = failure ? 'failed' : answer!.finish === 'done' ? 'ok' : answer!.finish;
    // Logged in its own transaction after the call: the provider's answer
    // time never holds a database transaction open.
    const row = await this.db.withTenant(ctx, (tx) =>
      tx.aiRequest.create({
        data: {
          tenantId: ctx.tenantId,
          projectId: run.projectId ?? null,
          itemId: run.itemId ?? null,
          userId: ctx.userId,
          purpose: run.purpose,
          promptId: prompt.id,
          promptVersion: prompt.version,
          provider: provider.info.id,
          model: answer?.model ?? provider.info.model,
          sources: (run.sources ?? []) as unknown as Prisma.InputJsonValue,
          inputTokens,
          outputTokens,
          costEur: new Prisma.Decimal(cost.toFixed(6)),
          outcome,
          errorCode: failure?.code ?? null,
          durationMs: Date.now() - started,
        },
        select: { id: true },
      }),
    );
    if (failure) throw new ServiceUnavailableException({ code: `AI_${failure.code}`, requestId: row.id });
    const usage = await this.usageFor(ctx);
    return {
      usage,
      requestId: row.id,
      text: answer!.text,
      finish: answer!.finish,
      promptId: prompt.id,
      promptVersion: prompt.version,
      provider: provider.info.id,
      model: answer!.model,
    };
  }

  /** US-519: spending since the 1st of this month (UTC) against the company's limit. */
  private async usage(tx: Tx, tenantId: string): Promise<AiUsage> {
    const start = monthStart();
    const [settings, spent] = await Promise.all([
      tx.tenantSettings.findUniqueOrThrow({ where: { tenantId }, select: { aiMonthlyLimitEur: true } }),
      tx.aiRequest.aggregate({ where: { createdAt: { gte: start } }, _sum: { costEur: true } }),
    ]);
    const limitEur = Number(settings.aiMonthlyLimitEur);
    const spentEur = Number(spent._sum.costEur ?? 0);
    return {
      month: start.toISOString().slice(0, 10),
      spentEur: Number(spentEur.toFixed(4)),
      limitEur,
      warning: spentEur >= limitEur * WARNING_SHARE,
      paused: spentEur >= limitEur,
    };
  }
}

/** The first day of the given month (YYYY-MM), or of this month, at 00:00 UTC. */
export function monthStart(month?: string, now = new Date()): Date {
  if (month === undefined) return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'month', message: 'YYYY-MM' }] });
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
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
