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
  INVITATION_LIFESPAN_HOURS: z.coerce.number().int().min(1).max(720).default(168),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return schema.parse(env);
}
