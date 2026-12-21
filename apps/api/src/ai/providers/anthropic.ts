import Anthropic from '@anthropic-ai/sdk';
import { AiProviderError, type AiAnswer, type AiAsk, type AiProvider, type AiProviderInfo } from '../provider.js';

export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5-5';

/** Models that accept the server-side refusal fallback. */
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5']);

export interface AnthropicOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs: number;
  region: string;
  dataTermsUrl?: string;
  dataTermsVersion: string;
  /** Tests pass a stand-in fetch; nothing leaves the machine. */
  fetch?: typeof fetch;
}

/**
 * Blind-test candidate (US-501): Anthropic's Messages API through the
 * official SDK. Only this file knows the SDK.
 *
 * Refusals: on models that support it, the request asks the API to retry a
 * declined request on a suitable fallback model ("fallbacks": "default").
 * If the whole chain declines, the answer is marked refused and nothing is
 * suggested to the person.
 */
export class AnthropicProvider implements AiProvider {
  readonly info: AiProviderInfo;
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(options: AnthropicOptions) {
    this.model = options.model || ANTHROPIC_DEFAULT_MODEL;
    // Everything comes from the platform's configuration: no ANTHROPIC_*
    // variable or local sign-in on the server may change where requests go
    // or which account pays for them.
    this.client = new Anthropic({
      apiKey: options.apiKey,
      baseURL: options.baseUrl || 'https://api.anthropic.com',
      timeout: options.timeoutMs,
      maxRetries: 2,
      fetch: options.fetch,
    });
    this.info = {
      id: 'anthropic',
      label: 'Anthropic Claude',
      model: this.model,
      region: options.region,
      dataTermsUrl: options.dataTermsUrl ?? null,
      dataTermsVersion: options.dataTermsVersion,
    };
  }

  async ask(ask: AiAsk): Promise<AiAnswer> {
    const withFallback = FALLBACK_MODELS.has(this.model);
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: ask.maxOutputTokens,
          system: ask.system,
          messages: [{ role: 'user', content: ask.user }],
          output_config: { effort: 'medium' },
          ...(withFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        },
        { signal: ask.signal },
      );
    } catch (e) {
      throw toProviderError(e);
    }
    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    const u = message.usage;
    return {
      text: message.stop_reason === 'refusal' ? '' : text,
      finish: message.stop_reason === 'refusal' ? 'refused' : message.stop_reason === 'max_tokens' ? 'truncated' : 'done',
      inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
      outputTokens: u.output_tokens,
      model: message.model,
    };
  }
}

function toProviderError(e: unknown): AiProviderError {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new AiProviderError('REJECTED_KEY', 'The AI provider did not accept the key');
  }
  if (e instanceof Anthropic.RateLimitError) return new AiProviderError('RATE_LIMITED', 'The AI provider is busy');
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new AiProviderError('TIMEOUT', 'The AI provider did not answer in time');
  if (e instanceof Anthropic.APIUserAbortError) return new AiProviderError('TIMEOUT', 'The AI request was stopped');
  if (e instanceof Anthropic.APIConnectionError) return new AiProviderError('UNREACHABLE', 'The AI provider could not be reached');
  if (e instanceof Anthropic.APIError) return new AiProviderError('PROVIDER_ERROR', `The AI provider answered ${e.status}`);
  return new AiProviderError('PROVIDER_ERROR', 'The AI request failed');
}
