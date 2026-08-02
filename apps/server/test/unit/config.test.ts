import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config.js";

/**
 * A complete, valid environment. Individual tests remove or override single
 * keys so that each assertion is about exactly one variable.
 */
const validEnv: NodeJS.ProcessEnv = {
  PORT: "3000",
  NODE_ENV: "test",
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/chat",
  LLM_BASE_URL: "https://integrate.api.nvidia.com/v1",
  LLM_API_KEY: "nvapi-test",
  LLM_MODEL: "meta/llama-3.1-8b-instruct",
  LLM_TIMEOUT_MS: "30000",
  CHAT_HISTORY_LIMIT: "20",
};

function envWithout(key: keyof typeof validEnv): NodeJS.ProcessEnv {
  const copy = { ...validEnv };
  delete copy[key];
  return copy;
}

describe("loadConfig", () => {
  it("accepts a complete environment", () => {
    expect(() => loadConfig(validEnv)).not.toThrow();
  });

  it("names the missing variable when a required one is absent", () => {
    expect(() => loadConfig(envWithout("DATABASE_URL"))).toThrow(/DATABASE_URL/);
  });

  it("names the missing variable when the API key is absent", () => {
    expect(() => loadConfig(envWithout("LLM_API_KEY"))).toThrow(/LLM_API_KEY/);
  });

  it("rejects an empty string for a required variable", () => {
    expect(() => loadConfig({ ...validEnv, LLM_API_KEY: "" })).toThrow(/LLM_API_KEY/);
  });

  it("coerces numeric strings into numbers", () => {
    const config = loadConfig(validEnv);
    expect(config.PORT).toBe(3000);
    expect(config.LLM_TIMEOUT_MS).toBe(30_000);
    expect(config.CHAT_HISTORY_LIMIT).toBe(20);
  });

  it("applies defaults for optional variables", () => {
    const config = loadConfig(envWithout("CHAT_HISTORY_LIMIT"));
    expect(config.CHAT_HISTORY_LIMIT).toBe(20);
  });

  it("defaults PORT and NODE_ENV when they are absent", () => {
    const config = loadConfig(envWithout("NODE_ENV"));
    expect(config.NODE_ENV).toBe("development");
    expect(loadConfig(envWithout("PORT")).PORT).toBe(3000);
  });

  it("rejects a NODE_ENV outside the allowed set", () => {
    expect(() => loadConfig({ ...validEnv, NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
  });

  it("rejects a non-numeric PORT", () => {
    expect(() => loadConfig({ ...validEnv, PORT: "not-a-port" })).toThrow(/PORT/);
  });

  it("rejects a CHAT_HISTORY_LIMIT below the minimum", () => {
    expect(() => loadConfig({ ...validEnv, CHAT_HISTORY_LIMIT: "0" })).toThrow(
      /CHAT_HISTORY_LIMIT/,
    );
  });

  it("ignores unrelated environment variables", () => {
    const config = loadConfig({ ...validEnv, SOME_UNRELATED_VAR: "x" });
    expect(config.PORT).toBe(3000);
  });
});
