import type { CompleteOptions, LlmCompletion, LlmMessage, LlmProvider } from "./provider.js";

export interface FakeProviderOptions {
  /** What every successful call returns. */
  reply?: string;
  /** When set, every call rejects with this instead of answering. */
  failWith?: Error;
}

/**
 * The provider the test suite runs against.
 *
 * Because it satisfies the same interface as the real adapter, the entire suite
 * runs offline, deterministically, and without an API key — which is the
 * concrete payoff of having made `LlmProvider` a port.
 *
 * `reply` and `failWith` are mutable so a single test can change behaviour
 * between calls, e.g. answer once and then fail.
 */
export class FakeProvider implements LlmProvider {
  /** Every call, in order. Lets tests assert on the assembled context. */
  readonly calls: Array<{ messages: LlmMessage[]; options: CompleteOptions }> = [];

  reply: string;
  failWith: Error | null;

  constructor(options: FakeProviderOptions = {}) {
    this.reply = options.reply ?? "This is a fake reply.";
    this.failWith = options.failWith ?? null;
  }

  async complete(messages: LlmMessage[], options: CompleteOptions): Promise<LlmCompletion> {
    // Recorded before the failure check, so a test can inspect what was sent
    // even on the paths that reject.
    this.calls.push({ messages, options });

    if (this.failWith !== null) {
      throw this.failWith;
    }

    return { content: this.reply, model: options.model };
  }

  get lastCall(): { messages: LlmMessage[]; options: CompleteOptions } | undefined {
    return this.calls.at(-1);
  }
}
