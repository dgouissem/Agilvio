import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z
    .string()
    .default('postgresql://dp_api:dp_api@localhost:5432/delivery_platform'),
  OIDC_ISSUER: z.string().default('http://localhost:8080/realms/delivery-platform'),
  OIDC_AUDIENCE: z.string().default('delivery-platform-api'),
  PORT: z.coerce.number().int().default(3000),
  WEB_ORIGIN: z.string().default('http://localhost:4200'),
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
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return schema.parse(env);
}
