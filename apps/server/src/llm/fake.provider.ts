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

  private readonly initialReply: string;
  private readonly initialFailWith: Error | null;

  constructor(options: FakeProviderOptions = {}) {
    this.initialReply = options.reply ?? "This is a fake reply.";
    this.initialFailWith = options.failWith ?? null;
    this.reply = this.initialReply;
    this.failWith = this.initialFailWith;
  }

  /**
   * Restore the state this was constructed with.
   *
   * The app holds one provider instance for its lifetime, so a test that
   * steers behaviour would otherwise leak it into every test that follows.
   * Keeping the knowledge of what to restore here means callers cannot forget
   * a field — which is exactly how that bug appeared the first time.
   */
  reset(): void {
    this.calls.length = 0;
    this.reply = this.initialReply;
    this.failWith = this.initialFailWith;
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
