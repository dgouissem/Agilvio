import { ForbiddenException, Injectable } from '@nestjs/common';
import { TenantDb } from '../db/tenant-db.service.js';
import type { VerifiedIdentity } from '../auth/token-verifier.js';

/**
 * Links a Keycloak identity to a platform user.
 * - Known Keycloak subject: that user.
 * - Otherwise a user created by the set-up script or an invitation with the
 *   same verified email and no subject yet: bind the subject to it once.
 * - Otherwise: a new user with no company.
 */
@Injectable()
export class UsersService {
  constructor(private readonly db: TenantDb) {}

  resolve(identity: VerifiedIdentity) {
    return this.db.global(async (tx) => {
      const bySubject = await tx.user.findUnique({ where: { keycloakSubject: identity.subject } });
      if (bySubject) return bySubject;

      const byEmail = await tx.user.findUnique({ where: { email: identity.email } });
      if (byEmail) {
        if (byEmail.keycloakSubject || !identity.emailVerified) {
          // Another login already owns this email, or Keycloak has not verified it.
          throw new ForbiddenException({ code: 'ACCOUNT_LINK_REFUSED' });
        }
        return tx.user.update({
          where: { id: byEmail.id },
          data: { keycloakSubject: identity.subject },
        });
      }

      return tx.user.create({
        data: {
          keycloakSubject: identity.subject,
          email: identity.email,
          displayName: identity.name,
        },
      });
    });
  }

  /**
   * First sign-in after an invitation (US-106): pending memberships become
   * active, once Keycloak has verified the email by the invitation link.
   */
  async acceptInvitations(userId: string, emailVerified: boolean): Promise<void> {
    if (!emailVerified) return;
    const pending = await this.db.withUser(userId, (tx) =>
      tx.tenantMembership.findMany({ where: { userId, status: 'invited' }, select: { tenantId: true } }),
    );
    for (const { tenantId } of pending) {
      await this.db.withTenant({ tenantId, userId }, async (tx) => {
        await tx.tenantMembership.update({
          where: { tenantId_userId: { tenantId, userId } },
          data: { status: 'active' },
        });
        await tx.auditEvent.create({
          data: { tenantId, actorUserId: userId, action: 'person.joined', recordType: 'TenantMembership', recordId: userId },
        });
      });
    }
  }

  /**
   * The company whose Microsoft sign-in this is (US-107), when the email's
   * domain is one of that company's domains. Refuses anything else, so one
   * company's directory can not sign people in as another company's staff.
   */
  async ssoTenantFor(alias: string, email: string): Promise<string> {
    const domain = email.split('@')[1] ?? '';
    const [{ tenantId }] = await this.db.global((tx) =>
      tx.$queryRaw<{ tenantId: string | null }[]>`SELECT app.sso_tenant_for(${alias}, ${domain}) AS "tenantId"`,
    );
    if (!tenantId) throw new ForbiddenException({ code: 'SSO_DOMAIN_NOT_ALLOWED' });
    return tenantId;
  }

  /**
   * First sign-in through the company's Microsoft sign-in: the person joins
   * the company as an ordinary member (no project roles yet). A deactivated
   * person stays deactivated.
   */
  async joinViaSso(userId: string, tenantId: string): Promise<void> {
    await this.db.withTenant({ tenantId, userId }, async (tx) => {
      const existing = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId } } });
      if (existing) return;
      await tx.tenantMembership.create({ data: { tenantId, userId, status: 'active' } });
      await tx.auditEvent.create({
        data: { tenantId, actorUserId: userId, action: 'person.joined_via_sso', recordType: 'TenantMembership', recordId: userId },
      });
    });
  }
}
