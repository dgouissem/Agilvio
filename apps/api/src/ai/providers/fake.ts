import type { AiAnswer, AiAsk, AiProvider, AiProviderInfo } from '../provider.js';

/**
 * A stand-in provider that sends nothing anywhere: used by the tests and for
 * local development (AI_PROVIDER=fake). Its answers are predictable, so the
 * tests can check what reached the provider and what the platform did with
 * the answer. A test can queue exact answers with `reply`.
 */
export class FakeAiProvider implements AiProvider {
  readonly info: AiProviderInfo;
  /** Every request it received, newest last. */
  readonly asked: AiAsk[] = [];
  private readonly queued: (Partial<AiAnswer> | Error)[] = [];

  constructor(info?: Partial<AiProviderInfo>) {
    this.info = {
      id: 'fake',
      label: 'Built-in test provider',
      model: 'fake-1',
      region: 'local',
      dataTermsUrl: null,
      dataTermsVersion: '1',
      ...info,
    };
  }

  /** The next answer (or failure) to give, instead of the default echo. */
  reply(answer: Partial<AiAnswer> | Error) {
    this.queued.push(answer);
    return this;
  }

  async ask(ask: AiAsk): Promise<AiAnswer> {
    this.asked.push(ask);
    const next = this.queued.shift();
    if (next instanceof Error) throw next;
    const text = next?.text ?? defaultAnswer(ask);
    return {
      text,
      finish: next?.finish ?? 'done',
      inputTokens: next?.inputTokens ?? estimateTokens(ask.system + ask.user),
      outputTokens: next?.outputTokens ?? estimateTokens(text),
      model: next?.model ?? this.info.model,
    };
  }
}

/** About four characters per token: good enough for a stand-in. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/**
 * Predictable answers for local use: a draft in the shape the prompt asks
 * for, the prompt's example answer, a rewrite of the material, or an echo.
 */
function defaultAnswer(ask: AiAsk): string {
  const shape = /<shape>\s*([\s\S]*?)\s*<\/shape>/.exec(ask.system);
  if (shape) {
    try {
      const parsed = JSON.parse(shape[1]) as { fields: Record<string, unknown>; title?: string };
      const fill = (key: string, v: unknown): unknown =>
        Array.isArray(v)
          ? v.slice(0, 1).map((x) => fill(key, x))
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.keys(v).map((k) => [k, `[fake] ${key} ${k}`]))
            : `[fake] ${key}`;
      const fields = Object.fromEntries(Object.entries(parsed.fields).map(([k, v]) => [k, fill(k, v)]));
      const title = typeof parsed.title === 'string' ? { title: '[fake] title' } : {};
      return JSON.stringify({ ...title, fields, openQuestions: ['[fake] What is still unknown?'], sources: [] });
    } catch {
      // Fall through to the echo.
    }
  }
  // Prompts that show an example answer get that example back.
  const example = /<example>\s*([\s\S]*?)\s*<\/example>/.exec(ask.system);
  if (example) return example[1];
  const material = /<material>\s*([\s\S]*?)\s*<\/material>/.exec(ask.user);
  if (material && /rewritten text only/.test(ask.system)) return `[fake] ${material[1]}`;
  return `[fake answer] ${ask.user.slice(0, 200)}`;
}
