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
    const text = next?.text ?? `[fake answer] ${ask.user.slice(0, 200)}`;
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
