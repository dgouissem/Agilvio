import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import type { IdentityProvisioner } from '../people/identity-provisioner.js';
import { IDENTITY_PROVISIONER } from '../tokens.js';

const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** Domains anyone can get an address at: never routed to one company. */
const PUBLIC_DOMAINS = new Set(['gmail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'proton.me', 'protonmail.com', 'orange.fr', 'free.fr', 'laposte.net', 'sfr.fr', 'wanadoo.fr']);

export const ssoInput = z.object({
  directoryId: z.string().trim().regex(/^[A-Za-z0-9.-]{3,100}$/, 'the directory (tenant) ID from Entra'),
  clientId: z.string().trim().regex(/^[A-Za-z0-9._-]{3,100}$/, 'the application (client) ID from Entra'),
  clientSecret: z.string().min(8).max(500).optional(),
  domains: z
    .array(z.string().trim().toLowerCase().regex(DOMAIN, 'a domain such as acme.com'))
    .min(1)
    .max(10)
    .transform((d) => [...new Set(d)])
    .refine((d) => d.every((x) => !PUBLIC_DOMAINS.has(x)), 'public email domains can not be used'),
});

/** A company's Microsoft Entra ID sign-in (US-107). Tenant admins only. */
@Injectable()
export class SsoService {
  private readonly logger = new Logger(SsoService.name);

  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    @Inject(IDENTITY_PROVISIONER) private readonly identity: IdentityProvisioner,
  ) {}

  get(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { slug: true } });
      const alias = aliasFor(tenant.slug);
      const connection = await tx.ssoConnection.findUnique({
        where: { tenantId: ctx.tenantId },
        select: { directoryId: true, clientId: true, enabled: true, updatedAt: true, domains: { select: { domain: true } } },
      });
      return {
        redirectUri: this.identity.redirectUri(alias),
        connection: connection ? { ...connection, domains: connection.domains.map((d) => d.domain).sort() } : null,
      };
    });
  }

  async save(ctx: TenantContext, raw: unknown) {
    const parsed = ssoInput.safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) });
    }
    const input = parsed.data;
    const tenant = await this.db.withTenant(ctx, (tx) =>
      tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { slug: true, name: true } }),
    );
    const alias = aliasFor(tenant.slug);

    // Check the domains first, so a taken domain does not touch Keycloak.
    await this.db.withTenant(ctx, async (tx) => {
      for (const domain of input.domains) {
        const [{ owner }] = await tx.$queryRaw<{ owner: string | null }[]>`
          SELECT app.sso_alias_for_domain(${domain}) AS owner`;
        if (owner && owner !== alias) throw new ConflictException({ code: 'DOMAIN_TAKEN', domain });
      }
    });

    try {
      await this.identity.saveEntraProvider({
        alias,
        displayName: `Microsoft (${tenant.name})`,
        directoryId: input.directoryId,
        clientId: input.clientId,
        clientSecret: input.clientSecret,
      });
    } catch (error) {
      this.logger.warn(`ENTRA_SETUP_FAILED: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadGatewayException({ code: 'ENTRA_SETUP_FAILED' });
    }

    await this.db.withTenant(ctx, async (tx) => {
      const connection = await tx.ssoConnection.upsert({
        where: { tenantId: ctx.tenantId },
        update: { directoryId: input.directoryId, clientId: input.clientId, enabled: true },
        create: { tenantId: ctx.tenantId, idpAlias: alias, directoryId: input.directoryId, clientId: input.clientId },
      });
      await tx.ssoDomain.deleteMany({ where: { connectionId: connection.id } });
      try {
        await tx.ssoDomain.createMany({
          data: input.domains.map((domain) => ({ domain, tenantId: ctx.tenantId, connectionId: connection.id })),
        });
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') throw new ConflictException({ code: 'DOMAIN_TAKEN' });
        throw error;
      }
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'sso.saved',
        recordType: 'SsoConnection',
        recordId: connection.id,
        correlationId: ctx.correlationId,
        details: { directoryId: input.directoryId, domains: input.domains, secretChanged: Boolean(input.clientSecret) },
      });
    });
    return this.get(ctx);
  }

  async remove(ctx: TenantContext) {
    const connection = await this.db.withTenant(ctx, (tx) => tx.ssoConnection.findUnique({ where: { tenantId: ctx.tenantId } }));
    if (!connection) return;
    try {
      await this.identity.removeProvider(connection.idpAlias);
    } catch (error) {
      this.logger.warn(`ENTRA_SETUP_FAILED: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadGatewayException({ code: 'ENTRA_SETUP_FAILED' });
    }
    await this.db.withTenant(ctx, async (tx) => {
      await tx.ssoConnection.delete({ where: { id: connection.id } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'sso.removed',
        recordType: 'SsoConnection',
        recordId: connection.id,
        correlationId: ctx.correlationId,
      });
    });
  }

  /** For the sign-in screen: which provider handles this email, if any. */
  discover(email: string) {
    const domain = email.trim().toLowerCase().split('@')[1] ?? '';
    if (!DOMAIN.test(domain)) return Promise.resolve({ alias: null });
    return this.db.global(async (tx) => {
      const [{ alias }] = await tx.$queryRaw<{ alias: string | null }[]>`SELECT app.sso_alias_for_domain(${domain}) AS alias`;
      return { alias };
    });
  }
}

export function aliasFor(slug: string) {
  return `entra-${slug}`;
}
