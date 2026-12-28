import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { TenantContext } from '../common/request-context.js';
import { TenantDb } from '../db/tenant-db.service.js';
import { IDENTITY_PROVISIONER } from '../tokens.js';
import type { IdentityProvisioner } from './identity-provisioner.js';
import { languageInput } from '../i18n/languages.js';

export const inviteInput = z.object({
  email: z.email().max(254).transform((e) => e.trim().toLowerCase()),
  displayName: z.string().trim().min(1).max(200),
  tenantAdmin: z.boolean().default(false),
  language: languageInput.optional(),
});

export const statusInput = z.object({ status: z.enum(['active', 'deactivated']) });

/** Company people: invite, deactivate, reactivate (US-106). Tenant admins only. */
@Injectable()
export class PeopleService {
  private readonly logger = new Logger(PeopleService.name);

  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    @Inject(IDENTITY_PROVISIONER) private readonly identity: IdentityProvisioner,
  ) {}

  list(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.tenantMembership.findMany({
        select: {
          status: true,
          tenantAdmin: true,
          createdAt: true,
          user: { select: { id: true, email: true, displayName: true, keycloakSubject: true } },
        },
        orderBy: { user: { displayName: 'asc' } },
        take: 1000,
      });
      return rows.map(({ user: { keycloakSubject, ...user }, ...m }) => ({
        ...user,
        ...m,
        hasSignedIn: m.status !== 'invited',
      }));
    });
  }

  async invite(ctx: TenantContext, raw: unknown) {
    const input = parse(inviteInput, raw);
    const language =
      input.language ??
      (await this.db.withTenant(ctx, (tx) => tx.tenantSettings.findUnique({ where: { tenantId: ctx.tenantId } })))?.defaultLanguage ??
      'en';

    const existing = await this.db.withTenant(ctx, (tx) =>
      tx.tenantMembership.findFirst({ where: { user: { email: input.email } }, select: { status: true } }),
    );
    if (existing) throw new ConflictException({ code: 'ALREADY_IN_COMPANY', status: existing.status });

    const subject = await this.provision(() =>
      this.identity.ensureAccount({ email: input.email, displayName: input.displayName, language }),
    );

    const user = await this.db.withTenant(ctx, async (tx) => {
      const user = await tx.user.upsert({
        where: { email: input.email },
        update: {},
        create: { email: input.email, displayName: input.displayName, keycloakSubject: subject, preferredLanguage: input.language },
      });
      if (user.keycloakSubject && user.keycloakSubject !== subject) {
        throw new ConflictException({ code: 'ACCOUNT_MISMATCH' });
      }
      if (!user.keycloakSubject) await tx.user.update({ where: { id: user.id }, data: { keycloakSubject: subject } });
      await tx.tenantMembership.create({
        data: { tenantId: ctx.tenantId, userId: user.id, status: 'invited', tenantAdmin: input.tenantAdmin },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'person.invited',
        recordType: 'TenantMembership',
        recordId: user.id,
        correlationId: ctx.correlationId,
        details: { tenantAdmin: input.tenantAdmin },
      });
      return user;
    });

    await this.provision(() => this.identity.sendInvitation(subject), 'INVITATION_EMAIL_FAILED');
    return { id: user.id, email: user.email, status: 'invited' as const };
  }

  async resend(ctx: TenantContext, userId: string) {
    const membership = await this.db.withTenant(ctx, (tx) =>
      tx.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId } },
        select: { status: true, user: { select: { keycloakSubject: true } } },
      }),
    );
    if (!membership) throw new NotFoundException({ code: 'NOT_FOUND' });
    if (membership.status !== 'invited' || !membership.user.keycloakSubject) {
      throw new ConflictException({ code: 'NOT_INVITED' });
    }
    await this.provision(() => this.identity.sendInvitation(membership.user.keycloakSubject!), 'INVITATION_EMAIL_FAILED');
    await this.db.withTenant(ctx, (tx) =>
      this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'person.invitation_resent',
        recordType: 'TenantMembership',
        recordId: userId,
        correlationId: ctx.correlationId,
      }),
    );
    return { id: userId, status: 'invited' as const };
  }

  /**
   * Deactivated people lose access to this company at once. If they have no
   * other active company, their sign-in account is disabled too.
   */
  async setStatus(ctx: TenantContext, userId: string, raw: unknown) {
    const { status } = parse(statusInput, raw);
    if (userId === ctx.userId) throw new ConflictException({ code: 'CANNOT_CHANGE_SELF' });

    const before = await this.db.withTenant(ctx, async (tx) => {
      const m = await tx.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId } },
        select: { status: true, user: { select: { keycloakSubject: true } } },
      });
      if (!m) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (m.status === 'invited') throw new ConflictException({ code: 'STILL_INVITED' });
      if (m.status === status) return m;
      await tx.tenantMembership.update({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId } },
        data: { status },
      });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: status === 'deactivated' ? 'person.deactivated' : 'person.reactivated',
        recordType: 'TenantMembership',
        recordId: userId,
        correlationId: ctx.correlationId,
      });
      return m;
    });

    const subject = before.user.keycloakSubject;
    if (subject && before.status !== status) {
      // Only the person's own memberships, in every company, are read here.
      const stillActiveElsewhere = await this.db.withUser(userId, (tx) =>
        tx.tenantMembership.count({ where: { userId, status: 'active', tenantId: { not: ctx.tenantId } } }),
      );
      if (status === 'active') await this.provision(() => this.identity.setEnabled(subject, true));
      else if (stillActiveElsewhere === 0) await this.provision(() => this.identity.setEnabled(subject, false));
    }
    return { id: userId, status };
  }

  private async provision<T>(fn: () => Promise<T>, code = 'SIGN_IN_SERVICE_FAILED'): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      this.logger.warn(`${code}: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadGatewayException({ code });
    }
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
