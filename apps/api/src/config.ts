import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z
    .string()
    .default('postgresql://dp_api:dp_api@localhost:5432/delivery_platform'),
  OIDC_ISSUER: z.string().default('http://localhost:8080/realms/delivery-platform'),
  OIDC_AUDIENCE: z.string().default('delivery-platform-api'),
  PORT: z.coerce.number().int().default(3000),
  WEB_ORIGIN: z.string().default('http://localhost:4200'),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return schema.parse(env);
}
