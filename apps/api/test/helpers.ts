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
import { ADO_CLIENT, AI_PROVIDER, FILE_STORE, GITHUB_CLIENT, JIRA_CLIENT, IDENTITY_PROVISIONER, MAILER, OIDC_OPTIONS, SECRET_STORE, SYNC_HANDLERS, TOOL_CONNECTORS } from '../src/tokens.js';
import type { GitHubClient } from '../src/integrations/github/github-client.js';
import { FakeGitHubClient } from '../src/integrations/github/fake-github-client.js';
import type { SyncHandlers } from '../src/integrations/sync/handlers.js';
import type { AdoClient } from '../src/integrations/azure-devops/ado-client.js';
import type { ToolConnector } from '../src/integrations/project-tools/connector.js';
import { FakeAdoClient } from '../src/integrations/azure-devops/fake-ado-client.js';
import type { SecretStore } from '../src/integrations/secrets/secret-store.js';
import type { AiProvider } from '../src/ai/provider.js';
import { FakeAiProvider } from '../src/ai/providers/fake.js';
import type { Email, Mailer } from '../src/notifications/mailer.js';
import type { EntraProvider, IdentityProvisioner } from '../src/people/identity-provisioner.js';
import type { FileStore, ScanOutcome } from '../src/files/file-store.js';

export const ISSUER = 'https://keycloak.test/realms/delivery-platform';
export const AUDIENCE = 'delivery-platform-api';

/** A stand-in for Keycloak: our own signing key and a matching key set. */
export async function createIssuer() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  const keys = createLocalJWKSet({ keys: [jwk] });

  async function token(
    claims: { sub: string; email?: string; email_verified?: boolean; name?: string; idp?: string; azp?: string },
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

/** Stands in for Keycloak's admin API and records what it was asked to do. */
export class FakeProvisioner implements IdentityProvisioner {
  readonly accounts = new Map<string, { subject: string; enabled: boolean; invitations: number }>();
  failNext = false;

  async ensureAccount(person: { email: string }) {
    this.check();
    const existing = this.accounts.get(person.email);
    if (existing) return existing.subject;
    const subject = randomUUID();
    this.accounts.set(person.email, { subject, enabled: true, invitations: 0 });
    return subject;
  }

  async sendInvitation(subject: string) {
    this.check();
    this.bySubject(subject).invitations++;
  }

  async setEnabled(subject: string, enabled: boolean) {
    this.check();
    this.bySubject(subject).enabled = enabled;
  }

  readonly providers = new Map<string, EntraProvider>();

  async saveEntraProvider(provider: EntraProvider) {
    this.check();
    const previous = this.providers.get(provider.alias);
    this.providers.set(provider.alias, { ...provider, clientSecret: provider.clientSecret ?? previous?.clientSecret });
  }

  async removeProvider(alias: string) {
    this.check();
    this.providers.delete(alias);
  }

  redirectUri(alias: string) {
    return `http://keycloak.test/realms/delivery-platform/broker/${alias}/endpoint`;
  }

  bySubject(subject: string) {
    const account = [...this.accounts.values()].find((a) => a.subject === subject);
    if (!account) throw new Error(`no account ${subject}`);
    return account;
  }

  private check() {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Keycloak is down');
    }
  }
}

/** Stands in for Azure Blob Storage and the malware scanner. */
/** Keeps the emails the API sends, instead of sending them. */
export class FakeMailer implements Mailer {
  readonly sent: Email[] = [];
  failFor = new Set<string>();
  async send(email: Email) {
    if (this.failFor.has(email.to)) throw new Error('mailbox unavailable');
    this.sent.push(email);
  }
}

export class FakeFileStore implements FileStore {
  readonly blobs = new Map<string, { data: Buffer; contentType: string; scan: ScanOutcome }>();
  failNext = false;
  /** What the scanner reports for new uploads. */
  nextScan: ScanOutcome = 'clean';

  async put(tenantId: string, path: string, data: Buffer, contentType: string) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('storage is down');
    }
    this.blobs.set(`${tenantId}/${path}`, { data, contentType, scan: this.nextScan });
  }

  async readUrl(tenantId: string, path: string, fileName: string) {
    return `https://blob.test/t-${tenantId}/${path}?sig=fake&name=${encodeURIComponent(fileName)}`;
  }

  async scanResult(tenantId: string, path: string) {
    return this.blobs.get(`${tenantId}/${path}`)?.scan ?? 'pending';
  }
}

/** Integration secrets kept in memory, by name (US-601). */
import { FakeJiraClient } from '../src/integrations/jira/fake-jira-client.js';
import type { JiraApi } from '../src/integrations/jira/jira-client.js';

export class FakeSecretStore implements SecretStore {
  readonly values = new Map<string, string>();
  async put(name: string, value: string) {
    this.values.set(name, value);
  }
  async get(name: string) {
    return this.values.get(name) ?? null;
  }
  async remove(name: string) {
    this.values.delete(name);
  }
}

export async function createTestApp(
  keys: ReturnType<typeof createLocalJWKSet>,
  provisioner = new FakeProvisioner(),
  files = new FakeFileStore(),
  mailer = new FakeMailer(),
  ai: AiProvider | null = new FakeAiProvider(),
  integrations: { secrets?: SecretStore; ado?: AdoClient; syncHandlers?: SyncHandlers; github?: GitHubClient; connectors?: ToolConnector[]; jira?: JiraApi } = {},
) {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  // Only replaced when a test brings its own: otherwise the real handlers run (against the fake Azure DevOps).
  if (integrations.syncHandlers) builder = builder.overrideProvider(SYNC_HANDLERS).useValue(integrations.syncHandlers);
  if (integrations.connectors) builder = builder.overrideProvider(TOOL_CONNECTORS).useValue(integrations.connectors);
  const moduleRef = await builder
    .overrideProvider(FILE_STORE)
    .useValue(files)
    .overrideProvider(OIDC_OPTIONS)
    .useValue({ issuer: ISSUER, audience: AUDIENCE, keys })
    .overrideProvider(IDENTITY_PROVISIONER)
    .useValue(provisioner)
    .overrideProvider(MAILER)
    .useValue(mailer)
    .overrideProvider(AI_PROVIDER)
    .useValue(ai)
    .overrideProvider(SECRET_STORE)
    .useValue(integrations.secrets ?? new FakeSecretStore())
    .overrideProvider(ADO_CLIENT)
    .useValue(integrations.ado ?? new FakeAdoClient())
    .overrideProvider(JIRA_CLIENT)
    .useValue(integrations.jira ?? new FakeJiraClient())
    .overrideProvider(GITHUB_CLIENT)
    .useValue(integrations.github ?? new FakeGitHubClient())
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
  slug: string;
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
  return { tenantId: tenant.id, slug, adminEmail, adminUserId: admin.id, projectIds };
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
