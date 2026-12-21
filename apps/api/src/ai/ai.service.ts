import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { AppConfig } from '../config.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb, type Tx } from '../db/tenant-db.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { AI_PROVIDER, APP_CONFIG, PROMPT_LIBRARY } from '../tokens.js';
import type { PromptLibrary } from './prompts.js';
import { AiProviderError, type AiProvider } from './provider.js';

/** What the AI was shown, kept on the AIRequest. */
export interface AiSource {
  kind: 'item_version' | 'knowledge_centre' | 'none';
  id?: string;
  code?: string;
  versionNumber?: number;
}

export interface AiRun {
  purpose: string;
  promptId: string;
  values?: Record<string, string>;
  projectId?: string;
  itemId?: string;
  sources?: AiSource[];
}

export interface AiResult {
  requestId: string;
  text: string;
  finish: 'done' | 'truncated' | 'refused';
  promptId: string;
  promptVersion: number;
  provider: string;
  model: string;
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
  ) {}

  /** For tenant admins: the provider, its data terms and the company switch. */
  async status(ctx: TenantContext) {
    const settings = await this.db.withTenant(ctx, (tx) =>
      tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId }, select: { aiEnabled: true, aiTerms: true } }),
    );
    return {
      configured: this.provider !== null,
      provider: this.provider?.info ?? null,
      enabled: settings.aiEnabled,
      acceptedTerms: settings.aiTerms,
    };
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
    await this.assertAllowed(ctx, run.projectId);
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
    return {
      requestId: row.id,
      text: answer!.text,
      finish: answer!.finish,
      promptId: prompt.id,
      promptVersion: prompt.version,
      provider: provider.info.id,
      model: answer!.model,
    };
  }
}

function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}
