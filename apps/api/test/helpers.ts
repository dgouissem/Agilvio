import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { AppModule } from '../src/app.module.js';
import { loadConfig } from '../src/config.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { configureApp } from '../src/setup.js';
import { createTenant } from '../src/tenancy/create-tenant.js';
import { OIDC_OPTIONS } from '../src/tokens.js';

export const ISSUER = 'https://keycloak.test/realms/delivery-platform';
export const AUDIENCE = 'delivery-platform-api';

/** A stand-in for Keycloak: our own signing key and a matching key set. */
export async function createIssuer() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  const keys = createLocalJWKSet({ keys: [jwk] });

  async function token(
    claims: { sub: string; email: string; email_verified?: boolean; name?: string },
    overrides: { issuer?: string; audience?: string; expiresIn?: string } = {},
  ) {
    return new SignJWT({ email_verified: true, name: claims.email, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer(overrides.issuer ?? ISSUER)
      .setAudience(overrides.audience ?? AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(overrides.expiresIn ?? '5m')
      .sign(privateKey);
  }
  return { keys, token };
}

export async function createTestApp(keys: ReturnType<typeof createLocalJWKSet>) {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OIDC_OPTIONS)
    .useValue({ issuer: ISSUER, audience: AUDIENCE, keys })
    .compile();
  const app: INestApplication = moduleRef.createNestApplication({ logger: false });
  configureApp(app, loadConfig());
  await app.init();
  return app;
}

/** The owner connection, used to arrange test data like the set-up script. */
export function ownerPrisma() {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL! }),
  });
}

/** A raw connection as the API's restricted role. */
export async function apiRoleClient() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  return client;
}

export const unique = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

export interface Company {
  tenantId: string;
  adminEmail: string;
  adminUserId: string;
  projectIds: string[];
}

/** Creates a company with its admin and some projects, through the real script. */
export async function createCompany(owner: PrismaClient, name: string, projectKeys: string[]): Promise<Company> {
  const slug = unique(name.toLowerCase());
  const adminEmail = `${slug}@example.test`;
  const { tenant, admin } = await createTenant(owner, { slug, name, adminEmail, adminName: name });
  const projectIds = await owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
    const ids: string[] = [];
    for (const key of projectKeys) {
      const p = await tx.project.create({ data: { tenantId: tenant.id, key, name: `${name} ${key}` } });
      await tx.projectMembership.create({
        data: { tenantId: tenant.id, projectId: p.id, userId: admin.id, roles: ['product_owner'], projectAdmin: true },
      });
      ids.push(p.id);
    }
    return ids;
  });
  return { tenantId: tenant.id, adminEmail, adminUserId: admin.id, projectIds };
}

/** Adds an existing user to another company (a person in two companies). */
export async function addMember(owner: PrismaClient, tenantId: string, userId: string, status: 'active' | 'deactivated' = 'active') {
  await owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    await tx.tenantMembership.create({ data: { tenantId, userId, status } });
  });
}

/** Puts a company member on projects with the given roles. */
export async function addToProjects(
  owner: PrismaClient,
  tenantId: string,
  userId: string,
  projectIds: string[],
  roles: string[] = [],
  projectAdmin = false,
) {
  await owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    for (const projectId of projectIds) {
      await tx.projectMembership.create({ data: { tenantId, projectId, userId, roles, projectAdmin } });
    }
  });
}

/** Creates a person who belongs to a company, and a token for them. */
export async function createPerson(
  owner: PrismaClient,
  issuer: Awaited<ReturnType<typeof createIssuer>>,
  tenantId: string,
  name: string,
) {
  const email = `${unique(name.toLowerCase())}@example.test`;
  const user = await owner.user.create({ data: { email, displayName: name } });
  await addMember(owner, tenantId, user.id);
  const token = await issuer.token({ sub: randomUUID(), email, name });
  return { userId: user.id, email, token };
}

/** Reads a company's audit events as the owner, newest first. */
export async function auditEvents(owner: PrismaClient, tenantId: string) {
  return owner.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return tx.auditEvent.findMany({ orderBy: { createdAt: 'desc' } });
  });
}
