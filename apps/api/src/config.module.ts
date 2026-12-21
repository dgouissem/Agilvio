import { Global, Module } from '@nestjs/common';
import { loadConfig } from './config.js';
import { APP_CONFIG, OIDC_OPTIONS } from './tokens.js';

const config = loadConfig();

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useValue: config },
    { provide: OIDC_OPTIONS, useValue: { issuer: config.OIDC_ISSUER, audience: config.OIDC_AUDIENCE, refusedClients: config.AI_SERVICE_CLIENT_IDS } },
  ],
  exports: [APP_CONFIG, OIDC_OPTIONS],
})
export class ConfigModule {}
