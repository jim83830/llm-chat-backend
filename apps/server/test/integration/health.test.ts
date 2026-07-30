import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type App, buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";

describe("health endpoints", () => {
  let app: App;

  beforeAll(async () => {
    app = buildApp({
      config: loadConfig({
        NODE_ENV: "test",
        DATABASE_URL: "postgres://unused",
        LLM_BASE_URL: "https://unused",
        LLM_API_KEY: "unused",
        LLM_MODEL: "unused",
      }),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("reports liveness without touching any dependency", async () => {
    const response = await app.inject({ method: "GET", url: "/healthz" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("echoes an upstream request id so a trace survives across services", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/healthz",
      headers: { "x-request-id": "trace-me" },
    });

    expect(response.headers["x-request-id"]).toBe("trace-me");
  });

  it("generates a request id when the caller supplies none", async () => {
    const response = await app.inject({ method: "GET", url: "/healthz" });

    expect(response.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});
