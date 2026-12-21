/**
 * US-502: each provider behind the same adapter. No request leaves the
 * machine: a stand-in fetch checks what would be sent and answers.
 */
import { describe, expect, it } from 'vitest';
import { AiProviderError } from '../src/ai/provider.js';
import { AnthropicProvider } from '../src/ai/providers/anthropic.js';
import { AZURE_OPENAI, ChatCompletionsProvider, MISTRAL } from '../src/ai/providers/chat-completions.js';
import { createProvider } from '../src/ai/providers/index.js';

type Seen = { url: string; headers: Headers; body: Record<string, unknown> };

function standIn(status: number, body: unknown) {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push({ url: req.url, headers: req.headers, body: JSON.parse(await req.text()) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { seen, fetchImpl };
}

const ask = { system: 'Rules', user: 'Task', maxOutputTokens: 100 };
const common = { timeoutMs: 5000, region: 'EU', dataTermsVersion: '1' };

const claudeMessage = (over: Record<string, unknown> = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [{ type: 'text', text: 'Hello' }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 2, cache_read_input_tokens: 3 },
  ...over,
});

describe('Anthropic', () => {
  it('sends the system and user parts, asks for refusal fallbacks, and maps the answer', async () => {
    const { seen, fetchImpl } = standIn(200, claudeMessage());
    const p = new AnthropicProvider({ ...common, apiKey: 'k', fetch: fetchImpl });
    const a = await p.ask(ask);
    expect(a).toEqual({ text: 'Hello', finish: 'done', inputTokens: 15, outputTokens: 5, model: 'claude-opus-5-5' });
    expect(seen[0].url).toBe('https://api.anthropic.com/v1/messages');
    // The key from the platform's configuration, whatever ANTHROPIC_* variables the server has.
    expect(seen[0].headers.get('authorization')).toBe('Bearer k');
    expect(seen[0].headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(seen[0].body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 100,
      system: 'Rules',
      messages: [{ role: 'user', content: 'Task' }],
      fallbacks: 'default',
    });
    expect(p.info).toMatchObject({ id: 'anthropic', model: 'claude-opus-5-5', region: 'EU' });
  });

  it('marks refusals and truncation, and never passes on refused text', async () => {
    const refused = new AnthropicProvider({ ...common, apiKey: 'k', fetch: standIn(200, claudeMessage({ stop_reason: 'refusal' })).fetchImpl });
    expect(await refused.ask(ask)).toMatchObject({ finish: 'refused', text: '' });
    const long = new AnthropicProvider({ ...common, apiKey: 'k', fetch: standIn(200, claudeMessage({ stop_reason: 'max_tokens' })).fetchImpl });
    expect(await long.ask(ask)).toMatchObject({ finish: 'truncated', text: 'Hello' });
  });

  it('reports a rejected key in plain words', async () => {
    const p = new AnthropicProvider({ ...common, apiKey: 'bad', fetch: standIn(401, { type: 'error', error: { type: 'authentication_error', message: 'x' } }).fetchImpl });
    await expect(p.ask(ask)).rejects.toEqual(new AiProviderError('REJECTED_KEY', 'The AI provider did not accept the key'));
  });
});

const chatAnswer = (over: Record<string, unknown> = {}) => ({
  model: 'm-1',
  choices: [{ message: { content: 'Bonjour' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 7, completion_tokens: 3 },
  ...over,
});

describe('Azure OpenAI and Mistral', () => {
  it('Azure: deployment as model, api-key header, max_completion_tokens', async () => {
    const { seen, fetchImpl } = standIn(200, chatAnswer());
    const p = new ChatCompletionsProvider(AZURE_OPENAI, { ...common, apiKey: 'k', baseUrl: 'https://r.openai.azure.com/openai/v1/', model: 'dep', fetch: fetchImpl });
    expect(await p.ask(ask)).toEqual({ text: 'Bonjour', finish: 'done', inputTokens: 7, outputTokens: 3, model: 'm-1' });
    expect(seen[0].url).toBe('https://r.openai.azure.com/openai/v1/chat/completions');
    expect(seen[0].headers.get('api-key')).toBe('k');
    expect(seen[0].body).toEqual({
      model: 'dep',
      messages: [
        { role: 'system', content: 'Rules' },
        { role: 'user', content: 'Task' },
      ],
      max_completion_tokens: 100,
    });
  });

  it('Mistral: default endpoint and model, bearer key, max_tokens', async () => {
    const { seen, fetchImpl } = standIn(200, chatAnswer({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }));
    const p = new ChatCompletionsProvider(MISTRAL, { ...common, apiKey: 'k', fetch: fetchImpl });
    expect(await p.ask(ask)).toMatchObject({ finish: 'truncated' });
    expect(seen[0].url).toBe('https://api.mistral.ai/v1/chat/completions');
    expect(seen[0].headers.get('authorization')).toBe('Bearer k');
    expect(seen[0].body).toMatchObject({ model: 'mistral-large-latest', max_tokens: 100 });
  });

  it('marks content filtering as refused and maps errors', async () => {
    const filtered = new ChatCompletionsProvider(MISTRAL, { ...common, apiKey: 'k', fetch: standIn(200, chatAnswer({ choices: [{ message: { content: 'x' }, finish_reason: 'content_filter' }] })).fetchImpl });
    expect(await filtered.ask(ask)).toMatchObject({ finish: 'refused', text: '' });
    const busy = new ChatCompletionsProvider(MISTRAL, { ...common, apiKey: 'k', fetch: standIn(429, {}).fetchImpl });
    await expect(busy.ask(ask)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    const down = new ChatCompletionsProvider(MISTRAL, { ...common, apiKey: 'k', fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch });
    await expect(down.ask(ask)).rejects.toMatchObject({ code: 'UNREACHABLE' });
  });

  it('needs an endpoint and deployment for Azure', () => {
    expect(() => new ChatCompletionsProvider(AZURE_OPENAI, { ...common, apiKey: 'k' })).toThrow(/AI_BASE_URL/);
  });
});

describe('configuration picks the provider', () => {
  const base = { AI_REGION: 'EU', AI_DATA_TERMS_VERSION: '1', AI_TIMEOUT_SECONDS: 60 } as const;
  it('off means no provider; fake needs no key; real providers need one', () => {
    expect(createProvider({ ...base, AI_PROVIDER: 'off' })).toBeNull();
    expect(createProvider({ ...base, AI_PROVIDER: 'fake' })?.info.id).toBe('fake');
    expect(() => createProvider({ ...base, AI_PROVIDER: 'mistral' })).toThrow(/AI_API_KEY/);
    expect(createProvider({ ...base, AI_PROVIDER: 'mistral', AI_API_KEY: 'k' })?.info.id).toBe('mistral');
    expect(createProvider({ ...base, AI_PROVIDER: 'anthropic', AI_API_KEY: 'k', AI_MODEL: 'claude-sonnet-5-5' })?.info.model).toBe('claude-sonnet-5-5');
  });
});
