import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AppRequest } from '../common/request-context.js';
import { UsersService } from '../users/users.service.js';
import { IS_PUBLIC } from './public.decorator.js';
import { TokenVerifier } from './token-verifier.js';

/** Global guard: every endpoint needs a valid Keycloak token unless @Public. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: TokenVerifier,
    private readonly users: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedException({ code: 'MISSING_TOKEN' });
    }
    const identity = await this.verifier.verify(token);
    // A company's own sign-in may only sign in that company's email domains,
    // checked before the identity is linked to any platform user.
    const ssoTenantId = identity.identityProvider
      ? await this.users.ssoTenantFor(identity.identityProvider, identity.email)
      : null;
    const user = await this.users.resolve(identity);
    await this.users.acceptInvitations(user.id, identity.emailVerified);
    if (ssoTenantId) await this.users.joinViaSso(user.id, ssoTenantId);
    req.ctx = { ...req.ctx, userId: user.id, email: user.email, platformOperator: user.platformOperator };
    return true;
  }
}
