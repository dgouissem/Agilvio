import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb, type Tx } from '../../db/tenant-db.service.js';
import { ADO_CLIENT, SECRET_STORE } from '../../tokens.js';
import { secretName, type SecretStore } from '../secrets/secret-store.js';
import { AdoError, type AdoClient, type AdoTarget } from './ado-client.js';

const KIND = 'azure_devops';

/** Azure DevOps Services organisation URLs only: never any other host (no request to arbitrary servers). */
const ORG_URL = /^https:\/\/(?:dev\.azure\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,49})|([A-Za-z0-9][A-Za-z0-9-]{0,49})\.visualstudio\.com)\/?$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const connectInput = z
  .object({
    organizationUrl: z.string().trim().max(200),
    authMethod: z.enum(['service_principal', 'pat']),
    entraTenantId: z.string().trim().regex(GUID).optional(),
    clientId: z.string().trim().regex(GUID).optional(),
    /** Left out: keep the secret already stored. */
    secret: z.string().trim().min(8).max(2000).optional(),
  })
  .refine((v) => v.authMethod === 'pat' || (v.entraTenantId && v.clientId), { message: 'entraTenantId and clientId are needed', path: ['clientId'] });

const parse = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: r.error.issues.map((i) => ({ field: i.path.join('.'), code: i.code })) });
  }
  return r.data;
};

export interface AdoSettings {
  organizationUrl: string;
  authMethod: 'service_principal' | 'pat';
  entraTenantId?: string;
  clientId?: string;
}

/**
 * The company's Azure DevOps organisation (Epic 6, US-601). Mapping, sending
 * and reading back are the same for every tool (project-tools); they reach
 * the organisation through `target`, by the Azure DevOps connector.
 */
@Injectable()
export class AzureDevOpsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    @Inject(SECRET_STORE) private readonly secrets: SecretStore,
    @Inject(ADO_CLIENT) private readonly ado: AdoClient,
  ) {}

  // ----- US-601: the company's connection (tenant admin) -----

  async connection(ctx: TenantContext) {
    const row = await this.db.withTenant(ctx, (tx) => this.row(tx));
    return { connection: row ? this.present(row) : null };
  }

  async connect(ctx: TenantContext, raw: unknown) {
    const input = parse(connectInput, raw);
    const m = ORG_URL.exec(input.organizationUrl);
    if (!m) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'organizationUrl', code: 'ADO_URL' }] });
    const organizationUrl = `https://dev.azure.com/${m[1] ?? m[2]}`;
    const settings: AdoSettings =
      input.authMethod === 'pat'
        ? { organizationUrl, authMethod: 'pat' }
        : { organizationUrl, authMethod: 'service_principal', entraTenantId: input.entraTenantId!.toLowerCase(), clientId: input.clientId!.toLowerCase() };

    const existing = await this.db.withTenant(ctx, (tx) => this.row(tx));
    const before = existing ? (existing.settings as unknown as AdoSettings) : null;
    const hasSecret = Boolean(existing?.secretRef && existing.status === 'active');
    // A new sign-in method or a new organisation always needs its own secret.
    const sameTarget = before && before.authMethod === settings.authMethod && before.organizationUrl === organizationUrl && before.clientId === settings.clientId;
    if (!input.secret && !(hasSecret && sameTarget)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: 'secret', code: 'REQUIRED' }] });
    }
    const name = secretName(ctx.tenantId, 'azure-devops');
    if (input.secret) await this.secrets.put(name, input.secret);

    const row = await this.db.withTenant(ctx, async (tx) => {
      const data = {
        status: 'active',
        settings: settings as object,
        secretRef: name,
        updatedById: ctx.userId,
        // A changed connection has to be tested again.
        ...(input.secret || !sameTarget ? { lastTestedAt: null, lastTestOk: null, lastTestMessage: null } : {}),
      };
      const saved = existing
        ? await tx.integrationConnection.update({ where: { id: existing.id }, data })
        : await tx.integrationConnection.create({ data: { ...data, tenantId: ctx.tenantId, kind: KIND, createdById: ctx.userId } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: existing ? 'integration.updated' : 'integration.connected',
        recordType: 'IntegrationConnection',
        recordId: saved.id,
        correlationId: ctx.correlationId,
        // Never the secret itself.
        details: { kind: KIND, organizationUrl, authMethod: settings.authMethod, clientId: settings.clientId ?? null, secretChanged: Boolean(input.secret), before: before ? { ...before } : null },
      });
      return saved;
    });
    return this.present(row);
  }

  /** US-601 connection test: signs in and lists the organisation's projects. */
  async test(ctx: TenantContext) {
    const { row, target } = await this.target(ctx);
    let ok = true;
    let code: string | null = null;
    let message: string;
    let projects = 0;
    try {
      projects = (await this.ado.listProjects(target)).length;
      message = `${projects} project(s) visible`;
    } catch (e) {
      if (!(e instanceof AdoError)) throw e;
      ok = false;
      code = e.code;
      message = e.message;
    }
    await this.db.withTenant(ctx, async (tx) => {
      await tx.integrationConnection.update({ where: { id: row.id }, data: { lastTestedAt: new Date(), lastTestOk: ok, lastTestMessage: message.slice(0, 500) } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.tested',
        recordType: 'IntegrationConnection',
        recordId: row.id,
        correlationId: ctx.correlationId,
        details: { kind: KIND, ok, code, projects },
      });
    });
    return { ok, code, message, projects };
  }

  /** Switches the connection off and removes its secret; project mappings are kept for a later reconnect. */
  async disconnect(ctx: TenantContext) {
    const existing = await this.db.withTenant(ctx, (tx) => this.row(tx));
    if (!existing || existing.status !== 'active') throw new NotFoundException({ code: 'NOT_CONNECTED' });
    if (existing.secretRef) await this.secrets.remove(existing.secretRef);
    const row = await this.db.withTenant(ctx, async (tx) => {
      const saved = await tx.integrationConnection.update({ where: { id: existing.id }, data: { status: 'disconnected', secretRef: null, updatedById: ctx.userId } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'integration.disconnected',
        recordType: 'IntegrationConnection',
        recordId: saved.id,
        correlationId: ctx.correlationId,
        details: { kind: KIND, organizationUrl: (existing.settings as unknown as AdoSettings).organizationUrl },
      });
      return saved;
    });
    return this.present(row);
  }

  /**
   * How to reach the company's organisation. Only ever this company's own connection and secret.
   */
  async target(ctx: TenantContext): Promise<{ row: { id: string }; target: AdoTarget }> {
    const row = await this.db.withTenant(ctx, (tx) => this.row(tx));
    if (!row || row.status !== 'active' || !row.secretRef) throw new ConflictException({ code: 'NOT_CONNECTED' });
    const secret = await this.secrets.get(row.secretRef);
    if (!secret) throw new ConflictException({ code: 'SECRET_MISSING' });
    const s = row.settings as unknown as AdoSettings;
    const target: AdoTarget =
      s.authMethod === 'pat'
        ? { organizationUrl: s.organizationUrl, auth: { method: 'pat', secret } }
        : { organizationUrl: s.organizationUrl, auth: { method: 'service_principal', entraTenantId: s.entraTenantId!, clientId: s.clientId!, secret } };
    return { row, target };
  }

  private row(tx: Tx) {
    return tx.integrationConnection.findFirst({ where: { kind: KIND } });
  }

  private present(row: { id: string; status: string; settings: unknown; secretRef: string | null; lastTestedAt: Date | null; lastTestOk: boolean | null; lastTestMessage: string | null; updatedAt: Date }) {
    const s = row.settings as AdoSettings;
    return {
      id: row.id,
      status: row.status,
      organizationUrl: s.organizationUrl,
      authMethod: s.authMethod,
      entraTenantId: s.entraTenantId ?? null,
      clientId: s.clientId ?? null,
      hasSecret: Boolean(row.secretRef),
      lastTestedAt: row.lastTestedAt,
      lastTestOk: row.lastTestOk,
      lastTestMessage: row.lastTestMessage,
      updatedAt: row.updatedAt,
    };
  }
}
