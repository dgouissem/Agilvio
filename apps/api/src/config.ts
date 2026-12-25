import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z
    .string()
    .default('postgresql://dp_api:dp_api@localhost:5432/delivery_platform'),
  OIDC_ISSUER: z.string().default('http://localhost:8080/realms/delivery-platform'),
  OIDC_AUDIENCE: z.string().default('delivery-platform-api'),
  PORT: z.coerce.number().int().default(3000),
  WEB_ORIGIN: z.string().default('http://localhost:4200'),
  /** Where browsers reach this API (GitHub sends the admin back here after installing, US-701). */
  API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  /** Keycloak service client that creates accounts and sends invitations (US-106). */
  KEYCLOAK_ADMIN_CLIENT_ID: z.string().default('delivery-platform-admin'),
  KEYCLOAK_ADMIN_CLIENT_SECRET: z.string().default('dev-only-admin-secret'),
  /** Client and page the "set your password" email sends people back to. */
  INVITATION_CLIENT_ID: z.string().default('delivery-platform-web'),
  /**
   * Where Keycloak reads a Microsoft Entra directory's sign-in settings.
   * {directory} is replaced by the company's directory (tenant) ID.
   */
  ENTRA_DISCOVERY_URL: z
    .string()
    .default('https://login.microsoftonline.com/{directory}/v2.0/.well-known/openid-configuration'),
  /**
   * Where attachments are stored (US-208): one blob container per company.
   * Locally the Azurite emulator with its published development key; in
   * Azure, leave the connection string empty and set the account URL, and
   * the API signs in with its managed identity.
   */
  AZURE_STORAGE_CONNECTION_STRING: z
    .string()
    .default(
      'DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=http://127.0.0.1:10000/devstoreaccount1;',
    ),
  AZURE_STORAGE_ACCOUNT_URL: z.string().optional(),
  /**
   * defender: a file opens only once Microsoft Defender for Storage has
   * tagged it "No threats found". skip: no scanner (local development only).
   */
  FILE_SCAN: z.enum(['defender', 'skip']).default('defender'),
  /** How often the API looks for overdue reviews to remind (US-314); 0 turns it off. */
  REVIEW_REMINDER_MINUTES: z.coerce.number().int().min(0).max(1440).default(60),
  /**
   * Notification emails (US-315) go through any standard SMTP server.
   * Locally Mailpit catches them (http://localhost:8025). The provider for
   * Azure is chosen at deployment (decision of 2026-12-20).
   */
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  /** true: TLS from the start (port 465); false: STARTTLS when offered. */
  SMTP_SECURE: z.stringbool().default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().default('Delivery Platform (pilot) <no-reply@delivery-platform.local>'),
  /** How often waiting notification emails are sent; 0 turns email off. */
  EMAIL_NOTIFICATION_MINUTES: z.coerce.number().int().min(0).max(60).default(1),
  INVITATION_LIFESPAN_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  /**
   * AI provider behind the adapter (US-502). off: no AI at all. fake: a
   * built-in stand-in that sends nothing anywhere (tests and local
   * development). The others are the blind-test candidates (US-501); the
   * chosen one is set here, so a later switch changes no workflow code.
   * See docs/ai.md.
   */
  AI_PROVIDER: z.enum(['off', 'fake', 'anthropic', 'azure-openai', 'mistral']).default('off'),
  /** Model or deployment name; each provider has a default. */
  AI_MODEL: z.string().optional(),
  /** Secret from Azure Key Vault (an App Service Key Vault reference), never committed. */
  AI_API_KEY: z.string().optional(),
  /** Endpoint, e.g. https://<resource>.openai.azure.com/openai/v1 for Azure OpenAI. */
  AI_BASE_URL: z.string().optional(),
  /** Where the provider processes data, shown to tenant admins with the data terms. */
  AI_REGION: z.string().default('EU'),
  /** Link to the provider's data processing terms, shown before AI is switched on. */
  AI_DATA_TERMS_URL: z.string().optional(),
  /** Changes when the terms change, so admins can see which terms they accepted. */
  AI_DATA_TERMS_VERSION: z.string().default('1'),
  /** Price per million tokens in euros, for the AIRequest cost (US-517, US-519). */
  AI_PRICE_INPUT_EUR_PER_MTOK: z.coerce.number().min(0).default(0),
  AI_PRICE_OUTPUT_EUR_PER_MTOK: z.coerce.number().min(0).default(0),
  /** Longest wait for one AI answer. */
  AI_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(600).default(120),
  /**
   * Keycloak clients that stand for the AI service. Their tokens are refused
   * on every endpoint (US-518): AI suggests through people, never acts.
   */
  AI_SERVICE_CLIENT_IDS: z
    .string()
    .default('delivery-platform-ai')
    .transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean)),
  /**
   * Where integration secrets live (US-601): Azure Key Vault in Azure, with
   * the API's managed identity. "local" keeps them in an encrypted file, for
   * development only; the database only ever holds a reference.
   */
  SECRET_STORE: z.enum(['keyvault', 'local']).default('keyvault'),
  AZURE_KEY_VAULT_URL: z.string().optional(),
  SECRET_STORE_LOCAL_FILE: z.string().default('.data/secrets.json'),
  /** Key of the local secret file. Development only: never used with Key Vault. */
  SECRET_STORE_LOCAL_KEY: z.string().min(16).default('local-development-only-key'),
  /** live: dev.azure.com. fake: a stand-in organisation, for local development only. */
  ADO_API: z.enum(['live', 'fake']).default('live'),
  /** How often the API runs due sync jobs (US-611); 0 turns it off. */
  SYNC_JOB_SECONDS: z.coerce.number().int().min(0).max(3600).default(30),
  /** How often each mapped project is read back from its project tool, whichever it is (US-608: within 5 minutes); 0 turns it off. */
  ADO_READ_BACK_SECONDS: z.coerce.number().int().min(0).max(3600).default(120),
  /** Longest wait for one Azure DevOps call. */
  ADO_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(120).default(30),
  /**
   * Epic 7: the platform's GitHub App (one for the platform; each company
   * installs it on its own organisation). live: api.github.com (or a GitHub
   * Enterprise address); fake: a stand-in, for local development only.
   */
  GITHUB_API: z.enum(['live', 'fake']).default('live'),
  GITHUB_API_URL: z.string().url().default('https://api.github.com'),
  GITHUB_WEB_URL: z.string().url().default('https://github.com'),
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  GITHUB_APP_CLIENT_ID: z.string().optional(),
  GITHUB_APP_CLIENT_SECRET: z.string().optional(),
  /** The App's private key (PEM; \n accepted for new lines). Kept in Key Vault and given to the API as an environment value. */
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  /** How often each project's code repositories are searched for item codes (US-707); 0 turns it off. */
  GITHUB_CODE_SCAN_SECONDS: z.coerce.number().int().min(0).max(86400).default(300),
  GITHUB_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(120).default(30),
  /**
   * Epic 19: the platform's Jira app (OAuth 2.0; one for the platform, each
   * company approves it for its own Jira Cloud site). live: the addresses
   * below, once the client ID and secret are set; fake: a stand-in site, for
   * local development only.
   */
  JIRA_API: z.enum(['live', 'fake']).default('live'),
  JIRA_CLIENT_ID: z.string().optional(),
  JIRA_CLIENT_SECRET: z.string().optional(),
  JIRA_AUTH_URL: z.string().url().default('https://auth.atlassian.com'),
  JIRA_API_URL: z.string().url().default('https://api.atlassian.com'),
  JIRA_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(120).default(30),
  /** How often each company's Jira keys are used, so they are renewed and a withdrawn approval is noticed (US-1902); 0 turns it off. */
  JIRA_KEY_CHECK_HOURS: z.coerce.number().int().min(0).max(168).default(6),
  /**
   * US-903: checking that a design link answers. live: one HEAD request to
   * the public address; fake: a stand-in that calls nothing (tests and local
   * development only).
   */
  LINK_CHECK: z.enum(['live', 'fake']).default('live'),
});

export type AppConfig = z.infer<typeof schema>;

/**
 * US-804: stand-ins that skip a real control or send nothing out are for
 * development and tests. In production the API refuses to start with them.
 */
export function productionProblems(config: AppConfig, nodeEnv: string | undefined): string[] {
  if (nodeEnv !== 'production') return [];
  const problems: string[] = [];
  if (config.ADO_API === 'fake') problems.push('ADO_API=fake');
  if (config.GITHUB_API === 'fake') problems.push('GITHUB_API=fake');
  if (config.JIRA_API === 'fake') problems.push('JIRA_API=fake');
  if (config.LINK_CHECK === 'fake') problems.push('LINK_CHECK=fake');
  if (config.AI_PROVIDER === 'fake') problems.push('AI_PROVIDER=fake');
  if (config.SECRET_STORE === 'local') problems.push('SECRET_STORE=local');
  if (config.FILE_SCAN === 'skip') problems.push('FILE_SCAN=skip');
  if (!config.API_PUBLIC_URL.startsWith('https://')) problems.push('API_PUBLIC_URL must be https');
  return problems;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const config = schema.parse(env);
  const problems = productionProblems(config, env.NODE_ENV);
  if (problems.length) throw new Error(`Not allowed in production: ${problems.join(', ')}`);
  return config;
}
