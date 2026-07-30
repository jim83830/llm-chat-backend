import { describe, expect, it, vi } from "vitest";

import { LlmTimeoutError, LlmUpstreamError } from "../../src/domain/errors.js";
import type { FetchLike } from "../../src/llm/openai-compatible.provider.js";
import { OpenAiCompatibleProvider } from "../../src/llm/openai-compatible.provider.js";
import type { LlmMessage } from "../../src/llm/provider.js";

/**
 * The HTTP conversation is the subject here, so `fetch` is stubbed rather than
 * the SDK. Stubbing the SDK would leave its error taxonomy — the thing this
 * adapter exists to translate — completely untested.
 */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completionBody(content: string | null): unknown {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 1_700_000_000,
    model: "meta/llama-3.1-8b-instruct",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  };
}

function providerWith(fetchImpl: FetchLike): OpenAiCompatibleProvider {
  return new OpenAiCompatibleProvider({
    baseUrl: "https://llm.test/v1",
    apiKey: "test-key",
    // The SDK retries by default. Left on, every failure case below would take
    // three round trips and the timeout case three timeouts.
    maxRetries: 0,
    fetch: fetchImpl,
  });
}

const prompt: LlmMessage[] = [
  { role: "system", content: "You are terse." },
  { role: "user", content: "Hello" },
];

const options = { model: "meta/llama-3.1-8b-instruct", timeoutMs: 5_000 };

describe("OpenAiCompatibleProvider", () => {
  it("returns the content and the model that answered", async () => {
    const provider = providerWith(async () => jsonResponse(200, completionBody("Hi.")));

    await expect(provider.complete(prompt, options)).resolves.toEqual({
      content: "Hi.",
      model: "meta/llama-3.1-8b-instruct",
    });
  });

  it("sends the requested model and the full message list", async () => {
    const fetchSpy = vi.fn<FetchLike>(async () => jsonResponse(200, completionBody("Hi.")));
    await providerWith(fetchSpy).complete(prompt, options);

    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://llm.test/v1/chat/completions");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "meta/llama-3.1-8b-instruct",
      messages: [
        { role: "system", content: "You are terse." },
        { role: "user", content: "Hello" },
      ],
    });
  });

  it("maps an upstream 500 onto LlmUpstreamError carrying the status", async () => {
    const provider = providerWith(async () =>
      jsonResponse(500, { error: { message: "backend unavailable" } }),
    );

    const thrown: unknown = await provider
      .complete(prompt, options)
      .catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(LlmUpstreamError);
    expect(thrown).toMatchObject({
      code: "LLM_UPSTREAM_ERROR",
      status: 502,
      details: { providerStatus: 500 },
    });
  });

  it("maps a rejected API key onto LlmUpstreamError rather than leaking a 401", async () => {
    const provider = providerWith(async () =>
      jsonResponse(401, { error: { message: "invalid api key" } }),
    );

    await expect(provider.complete(prompt, options)).rejects.toBeInstanceOf(LlmUpstreamError);
  });

  it("maps an aborted request onto LlmTimeoutError", async () => {
    const provider = providerWith(
      async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            // What a spec-compliant fetch rejects with on abort; the SDK
            // recognises the name and raises APIConnectionTimeoutError.
            reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
          });
        }),
    );

    await expect(provider.complete(prompt, { ...options, timeoutMs: 50 })).rejects.toBeInstanceOf(
      LlmTimeoutError,
    );
  });

  it("rejects a successful response that carries no choices", async () => {
    const provider = providerWith(async () =>
      jsonResponse(200, { id: "x", object: "chat.completion", model: "m", choices: [] }),
    );

    // A malformed 200 is the failure mode a naive adapter turns into an
    // `undefined` that only crashes further downstream.
    await expect(provider.complete(prompt, options)).rejects.toBeInstanceOf(LlmUpstreamError);
  });

  it("rejects a successful response whose content is null", async () => {
    const provider = providerWith(async () => jsonResponse(200, completionBody(null)));

    await expect(provider.complete(prompt, options)).rejects.toBeInstanceOf(LlmUpstreamError);
  });

  it("maps an unreachable host onto LlmUpstreamError", async () => {
    const provider = providerWith(async () => {
      throw new TypeError("fetch failed");
    });

    await expect(provider.complete(prompt, options)).rejects.toBeInstanceOf(LlmUpstreamError);
  });
});
