import type { Role } from "../domain/types.js";

/** One turn of conversation as the model sees it. */
export interface LlmMessage {
  role: Role;
  content: string;
}

export interface CompleteOptions {
  model: string;
  timeoutMs: number;
}

export interface LlmCompletion {
  content: string;
  /** Which model actually answered, as reported by the provider. */
  model: string;
}

/**
 * The boundary between this service and any language model.
 *
 * Services depend on this interface and never on a concrete provider, which is
 * what makes three otherwise-separate concerns collapse into one abstraction:
 * the cloud integration, an offline and deterministic test suite, and — since
 * Ollama speaks the same protocol — running a local model by changing two
 * environment variables.
 *
 * Implementations must translate every failure into an `AppError`. A raw SDK
 * error escaping this boundary would defeat the point of having it.
 */
export interface LlmProvider {
  complete(messages: LlmMessage[], options: CompleteOptions): Promise<LlmCompletion>;
}
