import { AiProviderError, type AiAnswer, type AiAsk, type AiProvider, type AiProviderInfo } from '../provider.js';

/**
 * Blind-test candidates (US-501) that speak the chat-completions format:
 * a model hosted on Azure (Azure OpenAI, v1 API) and Mistral. Plain HTTPS,
 * no vendor SDK. Their small differences are the Flavour below.
 */
export interface Flavour {
  id: 'azure-openai' | 'mistral';
  label: string;
  defaultBaseUrl?: string;
  defaultModel?: string;
  /** Name of the length limit field in the request body. */
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  auth: (key: string) => Record<string, string>;
}

export const AZURE_OPENAI: Flavour = {
  id: 'azure-openai',
  label: 'Azure OpenAI',
  // https://<resource>.openai.azure.com/openai/v1, and the deployment name as model.
  maxTokensField: 'max_completion_tokens',
  auth: (key) => ({ 'api-key': key }),
};

export const MISTRAL: Flavour = {
  id: 'mistral',
  label: 'Mistral AI',
  defaultBaseUrl: 'https://api.mistral.ai/v1',
  defaultModel: 'mistral-large-latest',
  maxTokensField: 'max_tokens',
  auth: (key) => ({ Authorization: `Bearer ${key}` }),
};

export interface ChatCompletionsOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs: number;
  region: string;
  dataTermsUrl?: string;
  dataTermsVersion: string;
  fetch?: typeof fetch;
}

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class ChatCompletionsProvider implements AiProvider {
  readonly info: AiProviderInfo;
  private readonly url: string;
  private readonly model: string;
  private readonly fetch: typeof fetch;

  constructor(
    private readonly flavour: Flavour,
    private readonly options: ChatCompletionsOptions,
  ) {
    const base = options.baseUrl || flavour.defaultBaseUrl;
    const model = options.model || flavour.defaultModel;
    if (!base) throw new Error(`AI_BASE_URL is needed for ${flavour.label}`);
    if (!model) throw new Error(`AI_MODEL (the deployment name) is needed for ${flavour.label}`);
    this.url = `${base.replace(/\/+$/, '')}/chat/completions`;
    this.model = model;
    this.fetch = options.fetch ?? fetch;
    this.info = {
      id: flavour.id,
      label: flavour.label,
      model,
      region: options.region,
      dataTermsUrl: options.dataTermsUrl ?? null,
      dataTermsVersion: options.dataTermsVersion,
    };
  }

  async ask(ask: AiAsk): Promise<AiAnswer> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const signal = ask.signal ? AbortSignal.any([ask.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.flavour.auth(this.options.apiKey) },
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: 'system', content: ask.system },
            { role: 'user', content: ask.user },
          ],
          [this.flavour.maxTokensField]: ask.maxOutputTokens,
        }),
        signal,
      });
    } catch (e) {
      if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
        throw new AiProviderError('TIMEOUT', 'The AI provider did not answer in time');
      }
      throw new AiProviderError('UNREACHABLE', 'The AI provider could not be reached');
    }
    if (res.status === 401 || res.status === 403) throw new AiProviderError('REJECTED_KEY', 'The AI provider did not accept the key');
    if (res.status === 429) throw new AiProviderError('RATE_LIMITED', 'The AI provider is busy');
    if (!res.ok) throw new AiProviderError('PROVIDER_ERROR', `The AI provider answered ${res.status}`);
    const body = (await res.json()) as ChatResponse;
    const choice = body.choices?.[0];
    const refused = choice?.finish_reason === 'content_filter' || Boolean(choice?.message?.refusal);
    return {
      text: refused ? '' : (choice?.message?.content ?? ''),
      finish: refused ? 'refused' : choice?.finish_reason === 'length' ? 'truncated' : 'done',
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
      model: body.model ?? this.model,
    };
  }
}
