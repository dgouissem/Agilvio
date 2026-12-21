import { ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { OIDC_OPTIONS } from '../tokens.js';

export interface OidcOptions {
  issuer: string;
  audience: string;
  /** Key source. Defaults to the Keycloak realm's JWKS endpoint. */
  keys?: JWTVerifyGetKey;
  /**
   * Keycloak clients whose tokens the API refuses outright (US-518): the AI
   * service never acts in the platform, so it can never approve, reject or
   * overwrite anything, even with a valid token.
   */
  refusedClients?: readonly string[];
}

export const DEFAULT_REFUSED_CLIENTS = ['delivery-platform-ai'];

export interface VerifiedIdentity {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string;
  /**
   * The Keycloak identity provider alias when the person signed in through a
   * company's own provider (US-107), for example entra-acme-bank.
   */
  identityProvider?: string;
}

/** Checks Keycloak access tokens: signature, issuer, audience, expiry. */
@Injectable()
export class TokenVerifier {
  private readonly keys: JWTVerifyGetKey;

  constructor(@Inject(OIDC_OPTIONS) private readonly options: OidcOptions) {
    this.keys =
      options.keys ??
      createRemoteJWKSet(new URL(`${options.issuer}/protocol/openid-connect/certs`));
  }

  async verify(token: string): Promise<VerifiedIdentity> {
    let payload: Awaited<ReturnType<typeof jwtVerify>>['payload'];
    try {
      ({ payload } = await jwtVerify(token, this.keys, {
        issuer: this.options.issuer,
        audience: this.options.audience,
        algorithms: ['RS256', 'PS256', 'ES256'],
      }));
    } catch {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN' });
    }
    const client = typeof payload['azp'] === 'string' ? payload['azp'] : undefined;
    if (client && (this.options.refusedClients ?? DEFAULT_REFUSED_CLIENTS).includes(client)) {
      throw new ForbiddenException({ code: 'AI_SERVICE_REFUSED' });
    }
    try {
      if (!payload.sub || typeof payload['email'] !== 'string') {
        throw new Error('token has no subject or email');
      }
      return {
        subject: payload.sub,
        email: payload['email'].toLowerCase(),
        emailVerified: payload['email_verified'] === true,
        name: typeof payload['name'] === 'string' ? payload['name'] : payload['email'],
        identityProvider: typeof payload['idp'] === 'string' && payload['idp'] ? payload['idp'] : undefined,
      };
    } catch {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN' });
    }
  }
}
