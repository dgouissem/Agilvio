import type { INestApplication } from '@nestjs/common';
import type { AppConfig } from './config.js';

export const API_PREFIX = 'api/v1';

/** Shared by main.ts and the tests, so tests run the real configuration. */
export function configureApp(app: INestApplication, config: AppConfig) {
  app.setGlobalPrefix(API_PREFIX);
  app.enableCors({
    origin: config.WEB_ORIGIN,
    allowedHeaders: ['authorization', 'content-type', 'x-tenant-id', 'x-correlation-id'],
    exposedHeaders: ['x-correlation-id'],
  });
  app.enableShutdownHooks();
}
