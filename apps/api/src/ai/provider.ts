/**
 * The AI adapter (spec v0.8 section 7, "Neutral by design"; US-502).
 *
 * The rest of the platform talks to this interface only: never to a
 * vendor's SDK, prompt format or model names. Each provider file turns one
 * request into its vendor's call and the answer back into an AiAnswer.
 */

export interface AiAsk {
  /** Instructions: the rendered system part of a versioned prompt (US-504). */
  system: string;
  /** The task and the material, already limited to what the person may see. */
  user: string;
  /** Upper bound for the answer's length. */
  maxOutputTokens: number;
  /** Abort when the person leaves or the configured timeout passes. */
  signal?: AbortSignal;
}

export interface AiAnswer {
  text: string;
  /** done: finished normally; truncated: hit maxOutputTokens; refused: the provider declined. */
  finish: 'done' | 'truncated' | 'refused';
  inputTokens: number;
  outputTokens: number;
  /** The model that actually answered (it can differ from the one configured). */
  model: string;
}

/** What tenant admins see before switching AI on (US-503). */
export interface AiProviderInfo {
  id: string;
  /** Plain name, e.g. "Anthropic Claude". */
  label: string;
  model: string;
  region: string;
  dataTermsUrl: string | null;
  dataTermsVersion: string;
}

export interface AiProvider {
  readonly info: AiProviderInfo;
  ask(ask: AiAsk): Promise<AiAnswer>;
}

/** A provider failure the person can be told about in plain words. */
export class AiProviderError extends Error {
  constructor(
    /** UNREACHABLE, REJECTED_KEY, RATE_LIMITED, TIMEOUT, PROVIDER_ERROR */
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
