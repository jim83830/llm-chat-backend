import { Type } from "@sinclair/typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type App, buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { LlmTimeoutError, LlmUpstreamError, NotFoundError } from "../../src/domain/errors.js";

/**
 * Routes that exist only to make each branch of the error handler reachable.
 * Testing the handler through real routes would couple these assertions to
 * whichever feature happens to throw that error today.
 */
async function faultyRoutes(app: App): Promise<void> {
  app.get("/boom/not-found", async () => {
    throw new NotFoundError("SESSION_NOT_FOUND", "Session 123 does not exist.");
  });

  app.get("/boom/upstream", async () => {
    throw new LlmUpstreamError("The model provider rejected the request.", { status: 503 });
  });

  app.get("/boom/timeout", async () => {
    throw new LlmTimeoutError("The model did not respond in time.");
  });

  app.get("/boom/unexpected", async () => {
    throw new Error("connection string postgres://user:hunter2@db/chat failed");
  });

  app.post(
    "/boom/validate",
    { schema: { body: Type.Object({ count: Type.Number() }) } },
    async () => ({ ok: true }),
  );
}

describe("error handling", () => {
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
    await app.register(faultyRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("returns the standard envelope for an unknown route", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/nope" });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      error: {
        code: "NOT_FOUND",
        message: expect.any(String),
        requestId: expect.any(String),
      },
    });
  });

  it("maps a domain NotFoundError onto its own status and code", async () => {
    const response = await app.inject({ method: "GET", url: "/boom/not-found" });

    expect(response.statusCode).toBe(404);
    expect(response.json().error).toMatchObject({
      code: "SESSION_NOT_FOUND",
      message: "Session 123 does not exist.",
    });
  });

  it("maps an upstream LLM failure onto 502 and carries its details", async () => {
    const response = await app.inject({ method: "GET", url: "/boom/upstream" });

    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatchObject({
      code: "LLM_UPSTREAM_ERROR",
      details: { status: 503 },
    });
  });

  it("maps an LLM timeout onto 504", async () => {
    const response = await app.inject({ method: "GET", url: "/boom/timeout" });

    expect(response.statusCode).toBe(504);
    expect(response.json().error.code).toBe("LLM_TIMEOUT");
  });

  it("rejects a payload that violates the route schema", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/boom/validate",
      payload: { count: "not a number" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("never leaks internal detail from an unexpected error", async () => {
    const response = await app.inject({ method: "GET", url: "/boom/unexpected" });

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe("INTERNAL_ERROR");
    // The thrown message contained a database password. A generic message is
    // the whole point of this branch.
    expect(response.body).not.toContain("hunter2");
    expect(response.body).not.toContain("postgres://");
  });

  it("uses the same request id in the body and the response header", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/boom/not-found",
      headers: { "x-request-id": "trace-me" },
    });

    expect(response.json().error.requestId).toBe("trace-me");
    expect(response.headers["x-request-id"]).toBe("trace-me");
  });
});
