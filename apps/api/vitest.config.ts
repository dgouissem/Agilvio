import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC keeps decorator metadata, which NestJS dependency injection needs.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['test/**/*.spec.ts', 'src/**/*.spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    env: {
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        'postgresql://dp_api:dp_api@localhost:5432/delivery_platform_test',
      MIGRATION_DATABASE_URL:
        process.env.TEST_MIGRATION_DATABASE_URL ??
        'postgresql://dp_owner:dp_owner@localhost:5432/delivery_platform_test',
      OIDC_ISSUER: 'https://keycloak.test/realms/delivery-platform',
      OIDC_AUDIENCE: 'delivery-platform-api',
      // Background jobs run only when a test calls them.
      REVIEW_REMINDER_MINUTES: '0',
      SYNC_JOB_SECONDS: '0',
      GITHUB_API: 'fake',
      LINK_CHECK: 'fake',
      JIRA_API: 'fake',
      JIRA_KEY_CHECK_HOURS: '0',
      ADO_READ_BACK_SECONDS: '0',
      GITHUB_CODE_SCAN_SECONDS: '0',
      EMAIL_NOTIFICATION_MINUTES: '0',
      // Prices for the AIRequest cost; the provider itself is the fake one.
      AI_PRICE_INPUT_EUR_PER_MTOK: '2',
      AI_PRICE_OUTPUT_EUR_PER_MTOK: '10',
    },
  },
});
