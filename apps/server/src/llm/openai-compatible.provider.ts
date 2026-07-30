import OpenAI, { APIConnectionTimeoutError, APIError } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

import { type AppError, LlmTimeoutError, LlmUpstreamError } from "../domain/errors.js";
import type { CompleteOptions, LlmCompletion, LlmMessage, LlmProvider } from "./provider.js";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface OpenAiCompatibleProviderOptions {
  baseUrl: string;
  apiKey: string;
  /** Defaults to the SDK's 2. */
  maxRetries?: number;
  /** Injection point for tests, proxies, and instrumentation. */
  fetch?: FetchLike;
}

/**
 * Talks to any OpenAI-compatible chat completions endpoint — NVIDIA NIM,
 * OpenAI itself, or a local Ollama.
 *
 * Reusing the official SDK rather than hand-rolling the HTTP call buys retry
 * handling, typed errors, and correct SSE parsing for when streaming arrives.
 * The cost is a dependency far larger than the slice of it used here; the trade
 * is worth it mainly because it reduces "which provider" to configuration.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  private readonly client: OpenAI;

  constructor(options: OpenAiCompatibleProviderOptions) {
    this.client = new OpenAI({
      baseURL: options.baseUrl,
      apiKey: options.apiKey,
      maxRetries: options.maxRetries ?? 2,
      fetch: options.fetch,
    });
  }

  async complete(messages: LlmMessage[], options: CompleteOptions): Promise<LlmCompletion> {
    const payload: ChatCompletionMessageParam[] = messages.map((message) => ({
      role: message.role,
      content: message.content,
    }));

    let completion;
    try {
      completion = await this.client.chat.completions.create(
        { model: options.model, messages: payload },
        { timeout: options.timeoutMs },
      );
    } catch (error) {
      throw toDomainError(error);
    }

    const content = completion.choices[0]?.message.content;

    // A 200 carrying no usable content is a real failure mode of compatible-
    // but-not-identical providers. Returning undefined here would surface as a
    // confusing crash somewhere downstream instead of an honest 502.
    if (content === null || content === undefined || content.length === 0) {
      throw new LlmUpstreamError("The model returned an empty completion.", {
        finishReason: completion.choices[0]?.finish_reason ?? null,
      });
    }

    return { content, model: completion.model };
  }
}

/**
 * Translate an SDK failure into this application's vocabulary.
 *
 * Order matters: APIConnectionTimeoutError extends APIError, so the narrower
 * check has to come first.
 */
function toDomainError(error: unknown): AppError {
  if (error instanceof APIConnectionTimeoutError) {
    return new LlmTimeoutError("The model did not respond in time.");
  }

  if (error instanceof APIError) {
    return new LlmUpstreamError("The model provider returned an error.", {
      providerStatus: error.status ?? null,
      providerMessage: error.message,
    });
  }

  return new LlmUpstreamError("Could not reach the model provider.", {
    cause: error instanceof Error ? error.message : String(error),
  });
}
