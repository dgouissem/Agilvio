import type { AppConfig } from '../../config.js';
import type { AiProvider } from '../provider.js';
import { AnthropicProvider } from './anthropic.js';
import { AZURE_OPENAI, ChatCompletionsProvider, MISTRAL } from './chat-completions.js';
import { FakeAiProvider } from './fake.js';

export type ProviderSettings = Pick<
  AppConfig,
  'AI_PROVIDER' | 'AI_MODEL' | 'AI_API_KEY' | 'AI_BASE_URL' | 'AI_REGION' | 'AI_DATA_TERMS_URL' | 'AI_DATA_TERMS_VERSION' | 'AI_TIMEOUT_SECONDS'
>;

/**
 * Builds the configured provider (US-502). The only place that knows which
 * providers exist: switching provider is a configuration change.
 * Returns null when AI is off for the whole platform.
 */
export function createProvider(c: ProviderSettings, fetchImpl?: typeof fetch): AiProvider | null {
  const common = {
    model: c.AI_MODEL,
    baseUrl: c.AI_BASE_URL,
    timeoutMs: c.AI_TIMEOUT_SECONDS * 1000,
    region: c.AI_REGION,
    dataTermsUrl: c.AI_DATA_TERMS_URL,
    dataTermsVersion: c.AI_DATA_TERMS_VERSION,
    fetch: fetchImpl,
  };
  const key = () => {
    if (!c.AI_API_KEY) throw new Error(`AI_API_KEY is needed for AI_PROVIDER=${c.AI_PROVIDER}`);
    return c.AI_API_KEY;
  };
  switch (c.AI_PROVIDER) {
    case 'off':
      return null;
    case 'fake':
      return new FakeAiProvider({ region: c.AI_REGION, dataTermsUrl: c.AI_DATA_TERMS_URL ?? null, dataTermsVersion: c.AI_DATA_TERMS_VERSION });
    case 'anthropic':
      return new AnthropicProvider({ ...common, apiKey: key() });
    case 'azure-openai':
      return new ChatCompletionsProvider(AZURE_OPENAI, { ...common, apiKey: key() });
    case 'mistral':
      return new ChatCompletionsProvider(MISTRAL, { ...common, apiKey: key() });
  }
}
