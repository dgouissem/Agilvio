import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import type { AppConfig } from '../../config.js';
import { PrismaService } from '../../db/prisma.service.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { APP_CONFIG, JIRA_CLIENT, SECRET_STORE } from '../../tokens.js';
import { APPROVAL_NEEDED } from '../project-tools/tools.js';
import { secretName, type SecretStore } from '../secrets/secret-store.js';
import { JiraError, type JiraApi, type JiraSite, type JiraTarget } from './jira-client.js';
import { hourOf, JiraAllowance, type JiraUse } from './jira-allowance.js';
import { JiraKeys } from './jira-keys.js';

const KIND = 'jira';
/** How long an approval started from the platform may take to come back. */
const STATE_MINUTES = 30;
/** Failures of a waiting send that a new approval solves. */
const SOLVED_BY_APPROVAL = ['JIRA_APPROVAL_NEEDED', 'JIRA_SIGN_IN_FAILED', 'JIRA_CHOOSE_SITE', 'NOT_CONNECTED'];

export interface JiraSettings {
  /** null: the approval covers several sites and an admin has not chosen yet. */
  site: JiraSite | null;
  /** The sites to choose from. */
  sites: JiraSite[];
  approvedAt: string;
  /** Set when Jira stopped accepting the approval. */
  approvalNeededAt?: string;
}

const finishInput = z.object({ code: z.string().min(1).max(4000), state: z.string().min(1).max(2000) });
const siteInput = z.object({ siteId: z.string().max(100) });

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  return r.data;
};

function answer(e: unknown): never {
  if (e instanceof JiraError) throw new BadGatewayException({ code: e.code, message: e.message });
  throw e;
}

/**
 * F19.1: a company's Jira Cloud site. An admin approves the platform's Jira
 * app on Atlassian's own page, so no password or token is ever typed here
 * (US-1901). The keys renew themselves; when Jira no longer takes them, the
 * company's admins are told and what waits is kept (US-1902).
 */
@Injectable()
export class JiraService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(JiraService.name);
  private readonly keys: JiraKeys;
  private readonly allowance = new JiraAllowance();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(JIRA_CLIENT) private readonly jira: JiraApi,
    @Inject(SECRET_STORE) secrets: SecretStore,
  ) {
    this.keys = new JiraKeys(jira, secrets);
  }

  onApplicationBootstrap() {
    const hours = this.config.JIRA_KEY_CHECK_HOURS;
    if (!hours) return;
    this.timer = setInterval(() => void this.checkKeys().catch((e) => this.logger.error(`Jira key check failed: ${String(e)}`)), hours * 3_600_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  // ----- US-1901: connect, test and remove (tenant admin) -----

  async connection(ctx: TenantContext) {
    const { row, usage } = await this.db.withTenant(ctx, async (tx) => ({
      row: await this.row(tx),
      usage: await tx.toolUsage.findMany({ where: { system: KIND, hour: { gt: new Date(hourOf(new Date()).getTime() - 24 * 3_600_000) } }, select: { hour: true, calls: true, points: true, refused: true } }),
    }));
    // US-1911: this hour, and the last 24 of them.
    const sum = (rows: typeof usage) => rows.reduce((s, r) => ({ calls: s.calls + r.calls, points: s.points + r.points, refused: s.refused + r.refused }), { calls: 0, points: 0, refused: 0 });
    const now = hourOf(new Date()).getTime();
    return { configured: this.jira.configured(), connection: row ? present(row) : null, usage: { hour: sum(usage.filter((r) => r.hour.getTime() === now)), day: sum(usage) } };
  }

  /** Step 1: Atlassian's page, where the admin approves the app. The signed state carries who started it. */
  authorize(ctx: TenantContext) {
    if (!this.jira.configured()) throw new ConflictException({ code: 'JIRA_NOT_CONFIGURED' });
    return { url: this.jira.authorizeUrl(this.sign(ctx), this.callbackUrl()) };
  }

  /**
   * Step 2: Atlassian sends the browser to the API, because its "code" and
   * "state" would be taken for the platform's own sign-in on a web page.
   * They go on to Company settings under other names (not ending in "code" or
   * "state" either: the sign-in library removes those); nothing is saved yet.
   */
  callback(query: { code?: string; state?: string; error?: string }) {
    const settings = `${this.config.WEB_ORIGIN.replace(/\/$/, '')}/settings`;
    if (query.error || !query.code || !query.state) return `${settings}?jira_error=JIRA_APPROVAL_REFUSED`;
    return `${settings}?${new URLSearchParams({ jira_grant: query.code, jira_proof: query.state })}`;
  }

  /**
   * Step 3: the signed-in admin's own page finishes. Only the person who
   * started it, in the same company, can: nobody can be led to connect their
   * Jira to someone else's company.
   */
  async finish(ctx: TenantContext, raw: unknown) {
    const { code, state } = parse(finishInput, raw);
    this.verify(ctx, state);
    const tokens = await this.jira.exchangeCode(code, this.callbackUrl()).catch(answer);
    const sites = await this.jira.sites(tokens.accessToken).catch(answer);
    if (!sites.length) throw new ConflictException({ code: 'JIRA_NO_SITE' });

    const before = await this.db.withTenant(ctx, async (tx) => {
      const row = await this.row(tx);
      return { settings: row && settingsOf(row), mapped: await this.mapped(tx) };
    });
    // The same site as before when the approval still covers it.
    const site = sites.find((s) => s.id === before.settings?.site?.id) ?? (sites.length === 1 ? sites[0]! : null);
    if (before.mapped && site?.id !== before.settings?.site?.id) throw new ConflictException({ code: 'JIRA_SITE_IN_USE', site: before.settings?.site?.name });
    await this.keys.save(ctx.tenantId, tokens);

    const now = new Date();
    const settings: JiraSettings = { site, sites, approvedAt: now.toISOString() };
    const saved = await this.db.withTenant(ctx, async (tx) => {
      const existing = await this.row(tx);
      // Jira has just answered, so the connection works.
      const data = { status: 'active', settings: settings as object, secretRef: secretName(ctx.tenantId, KIND), updatedById: ctx.userId, lastTestedAt: now, lastTestOk: true, lastTestMessage: null };
      const row = existing
        ? await tx.integrationConnection.update({ where: { id: existing.id }, data })
        : await tx.integrationConnection.create({ data: { ...data, tenantId: ctx.tenantId, kind: KIND, createdById: ctx.userId } });
      const resumed = site ? await this.resume(tx) : 0;
      await this.record(tx, ctx, existing?.status === 'active' ? 'integration.updated' : 'integration.connected', row.id, { site: site?.url ?? null, before: before.settings?.site?.url ?? null, resumedJobs: resumed });
      return row;
    });
    return { configured: true, connection: present(saved) };
  }

  /** The approval covers several sites: the one the company works in. */
  async chooseSite(ctx: TenantContext, raw: unknown) {
    const { siteId } = parse(siteInput, raw);
    const current = await this.active(ctx);
    // Asked again: the approval may have changed since.
    const sites = await this.withKeys(ctx, current, (token) => this.jira.sites(token)).catch(answer);
    const site = sites.find((s) => s.id === siteId);
    if (!site) throw new BadRequestException({ code: 'JIRA_NO_SITE' });
    const row = await this.db.withTenant(ctx, async (tx) => {
      if (current.settings.site && current.settings.site.id !== site.id && (await this.mapped(tx))) throw new ConflictException({ code: 'JIRA_SITE_IN_USE', site: current.settings.site.name });
      const row = await tx.integrationConnection.update({ where: { id: current.id }, data: { settings: { ...current.settings, site, sites } as object, updatedById: ctx.userId } });
      const resumed = await this.resume(tx);
      await this.record(tx, ctx, 'integration.updated', row.id, { site: site.url, before: current.settings.site?.url ?? null, resumedJobs: resumed });
      return row;
    });
    return { configured: true, connection: present(row) };
  }

  /** Signs in and counts the projects the approving account may create issues in. */
  async test(ctx: TenantContext) {
    const { id, settings } = await this.active(ctx);
    let code: string | null = null;
    let message: string;
    let projects = 0;
    try {
      projects = await this.probe(ctx);
      message = `${projects} project(s) visible`;
    } catch (e) {
      const known = e instanceof JiraError ? e.code : (e as { response?: { code?: string } }).response?.code;
      if (!known) throw e;
      code = known;
      message = (e as Error).message;
    }
    const ok = code === null;
    await this.db.withTenant(ctx, async (tx) => {
      const row = await tx.integrationConnection.findUniqueOrThrow({ where: { id } });
      const { approvalNeededAt: _, ...works } = settingsOf(row);
      // Works again without a new approval: the note goes.
      await tx.integrationConnection.update({
        where: { id },
        data: { lastTestedAt: new Date(), lastTestOk: ok, lastTestMessage: message.slice(0, 500), ...(ok ? { settings: works as object } : {}) },
      });
      await this.record(tx, ctx, 'integration.tested', id, { site: settings.site?.url ?? null, ok, code, projects });
    });
    return { ok, code, message, projects };
  }

  /** The keys are removed; mappings and links are kept for a later approval. */
  async disconnect(ctx: TenantContext) {
    const { id, settings } = await this.active(ctx);
    await this.keys.forget(ctx.tenantId);
    const row = await this.db.withTenant(ctx, async (tx) => {
      const row = await tx.integrationConnection.update({ where: { id }, data: { status: 'disconnected', secretRef: null, updatedById: ctx.userId } });
      await this.record(tx, ctx, 'integration.disconnected', id, { site: settings.site?.url ?? null });
      return row;
    });
    return { configured: this.jira.configured(), connection: present(row) };
  }

  // ----- US-1902: keys that look after themselves -----

  /** Runs calls to the company's own site, with keys renewed as needed. */
  async use<T>(ctx: TenantContext, call: (client: JiraApi, target: JiraTarget) => Promise<T>, purpose: 'read' | 'any' = 'any'): Promise<T> {
    const current = await this.active(ctx);
    const { site } = current.settings;
    if (!site) throw new ConflictException({ code: 'JIRA_CHOOSE_SITE' });
    if (purpose === 'read') this.allowance.checkRead(site.id);
    else this.allowance.check(site.id);
    const { use, meter } = this.allowance.meter(site.id);
    try {
      return await this.withKeys(ctx, current, (accessToken) => call(this.jira, { siteId: site.id, accessToken, meter }));
    } finally {
      if (use.calls) await this.count(ctx, use).catch((e: unknown) => this.logger.error(`Jira usage was not counted: ${String(e)}`));
      if (use.refused) this.logger.warn(`Jira asked company ${ctx.tenantId} to wait`);
    }
  }

  private count(ctx: TenantContext, use: JiraUse) {
    return this.db.withTenant(
      ctx,
      (tx) => tx.$executeRaw`
        INSERT INTO tool_usage (tenant_id, system, hour, calls, points, refused)
        VALUES (${ctx.tenantId}::uuid, ${KIND}, ${hourOf(new Date())}, ${use.calls}, ${use.points}, ${use.refused})
        ON CONFLICT (tenant_id, system, hour) DO UPDATE
           SET calls = tool_usage.calls + EXCLUDED.calls, points = tool_usage.points + EXCLUDED.points, refused = tool_usage.refused + EXCLUDED.refused`,
    );
  }

  /** The site projects are mapped to. */
  async site(ctx: TenantContext) {
    const { site } = (await this.active(ctx)).settings;
    if (!site) throw new ConflictException({ code: 'JIRA_CHOOSE_SITE' });
    return site;
  }

  /** Uses every company's keys once, so that none runs out for lack of use and a lost approval is noticed early. */
  async checkKeys() {
    const companies = await this.prisma.$queryRaw<{ id: string }[]>`SELECT app.company_ids() AS id`;
    let checked = 0;
    for (const { id: tenantId } of companies) {
      const row = await this.db.withTenant({ tenantId }, (tx) => this.row(tx));
      if (!row || row.status !== 'active' || !settingsOf(row).site || settingsOf(row).approvalNeededAt) continue;
      const ctx: TenantContext = { tenantId, tenantAdmin: false, userId: row.updatedById, email: '', platformOperator: false, correlationId: `jira-keys-${randomUUID()}` };
      try {
        await this.probe(ctx);
      } catch (e) {
        // Busy or out of reach: the next round tries again. A lost approval has been reported.
        this.logger.warn(`Jira key check: ${e instanceof JiraError ? e.code : String(e)}`);
      }
      checked++;
    }
    return checked;
  }

  /** Counts projects; a site the approval no longer covers needs a new approval too. */
  private async probe(ctx: TenantContext) {
    return this.use(ctx, async (client, target) => {
      const sites = await client.sites(target.accessToken);
      if (!sites.some((s) => s.id === target.siteId)) throw new JiraError('JIRA_APPROVAL_NEEDED', 'The approval no longer covers this Jira site.');
      return (await client.projects(target)).length;
    });
  }

  private async withKeys<T>(ctx: TenantContext, current: { settings: JiraSettings }, call: (accessToken: string) => Promise<T>) {
    try {
      return await this.keys.use(ctx.tenantId, call);
    } catch (e) {
      if (e instanceof JiraError && e.code === 'JIRA_APPROVAL_NEEDED') await this.approvalNeeded(ctx, current.settings.approvedAt);
      throw e;
    }
  }

  /** Tells the company's admins, once per approval; a late failure of an earlier approval says nothing about this one. */
  private async approvalNeeded(ctx: TenantContext, approvedAt: string) {
    await this.db.withTenant(ctx, async (tx) => {
      const now = new Date();
      const marked = await tx.$queryRaw<{ id: string }[]>`
        UPDATE integration_connections
           SET settings = settings || ${JSON.stringify({ approvalNeededAt: now.toISOString() })}::jsonb,
               last_test_ok = false, last_tested_at = ${now}, last_test_message = 'Jira needs a new approval', updated_at = ${now}
         WHERE kind = ${KIND} AND status = 'active' AND settings->>'approvedAt' = ${approvedAt} AND settings->>'approvalNeededAt' IS NULL
        RETURNING id`;
      if (!marked.length) return;
      const admins = await tx.tenantMembership.findMany({ where: { status: 'active', tenantAdmin: true }, select: { userId: true } });
      await tx.notification.createMany({ data: admins.map(({ userId }) => ({ tenantId: ctx.tenantId, userId, kind: APPROVAL_NEEDED, actorId: userId })) });
      await this.record(tx, ctx, 'integration.approval_needed', marked[0]!.id, { adminsTold: admins.length }, null);
    });
  }

  /** What failed for want of an approval goes out again: one job per send, unless a newer one already waits. */
  private async resume(tx: Tx) {
    return tx.$executeRaw`
      UPDATE sync_jobs SET status = 'queued', attempts = 0, next_run_at = now(), finished_at = NULL, updated_at = now()
       WHERE id IN (
         SELECT DISTINCT ON (dedupe_key) id FROM sync_jobs f
          WHERE f.tool = ${KIND} AND f.status = 'failed' AND f.error_code = ANY(${SOLVED_BY_APPROVAL})
            AND NOT EXISTS (SELECT 1 FROM sync_jobs a WHERE a.dedupe_key = f.dedupe_key AND a.status IN ('queued', 'running'))
          ORDER BY dedupe_key, created_at DESC)`;
  }

  private mapped(tx: Tx) {
    return tx.toolMapping.count({ where: { system: KIND } });
  }

  private async active(ctx: TenantContext) {
    const row = await this.db.withTenant(ctx, (tx) => this.row(tx));
    if (!row || row.status !== 'active') throw new ConflictException({ code: 'NOT_CONNECTED' });
    return { id: row.id, settings: settingsOf(row) };
  }

  private row(tx: Tx) {
    return tx.integrationConnection.findFirst({ where: { kind: KIND } });
  }

  private record(tx: Tx, ctx: TenantContext, action: string, recordId: string, details: Record<string, unknown>, actorUserId: string | null = ctx.userId) {
    return this.audit.record(tx, { tenantId: ctx.tenantId, actorUserId, action, recordType: 'IntegrationConnection', recordId, correlationId: ctx.correlationId, details: { kind: KIND, ...details } });
  }

  // ----- the approval's state -----

  private callbackUrl() {
    return `${this.config.API_PUBLIC_URL.replace(/\/$/, '')}/api/v1/jira/callback`;
  }

  private mac(body: string) {
    const secret = this.config.JIRA_CLIENT_SECRET ?? (this.config.JIRA_API === 'fake' ? 'fake-jira-state-key' : null);
    if (!secret) throw new ConflictException({ code: 'JIRA_NOT_CONFIGURED' });
    const key = createHmac('sha256', 'jira-approval-state').update(secret).digest();
    return createHmac('sha256', key).update(body).digest();
  }

  private sign(ctx: TenantContext) {
    const body = Buffer.from(JSON.stringify({ t: ctx.tenantId, u: ctx.userId, e: Date.now() + STATE_MINUTES * 60_000, n: randomBytes(8).toString('hex') })).toString('base64url');
    return `${body}.${this.mac(body).toString('base64url')}`;
  }

  private verify(ctx: TenantContext, state: string) {
    const [body = '', given = ''] = state.split('.');
    const expected = this.mac(body);
    const mac = Buffer.from(given, 'base64url');
    if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) throw new BadRequestException({ code: 'JIRA_STATE_INVALID' });
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { t: string; u: string; e: number };
    if (claims.t !== ctx.tenantId || claims.u !== ctx.userId) throw new BadRequestException({ code: 'JIRA_STATE_INVALID' });
    if (claims.e < Date.now()) throw new BadRequestException({ code: 'JIRA_STATE_EXPIRED' });
  }
}

const settingsOf = (row: { settings: unknown }) => row.settings as JiraSettings;

function present(row: { id: string; status: string; settings: unknown; lastTestedAt: Date | null; lastTestOk: boolean | null; updatedAt: Date }) {
  const s = settingsOf(row);
  return {
    id: row.id,
    status: row.status,
    site: s.site,
    sites: s.sites,
    approvedAt: s.approvedAt,
    approvalNeeded: row.status === 'active' && Boolean(s.approvalNeededAt),
    lastTestedAt: row.lastTestedAt,
    lastTestOk: row.lastTestOk,
    updatedAt: row.updatedAt,
  };
}
