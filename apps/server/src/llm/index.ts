import type { Config } from "../config.js";
import { OpenAiCompatibleProvider } from "./openai-compatible.provider.js";
import type { LlmProvider } from "./provider.js";

/**
 * Build the provider the running service uses.
 *
 * There is one implementation to choose from because every supported backend —
 * NVIDIA NIM, OpenAI, a local Ollama — speaks the same protocol. Switching
 * between them is `LLM_BASE_URL` and `LLM_MODEL`, not a code change.
 */
export function createLlmProvider(config: Config): LlmProvider {
  return new OpenAiCompatibleProvider({
    baseUrl: config.LLM_BASE_URL,
    apiKey: config.LLM_API_KEY,
  });
}

export { FakeProvider } from "./fake.provider.js";
export type { CompleteOptions, LlmCompletion, LlmMessage, LlmProvider } from "./provider.js";
