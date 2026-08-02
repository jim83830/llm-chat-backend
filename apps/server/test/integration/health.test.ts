import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type TestApp, buildTestApp } from "../helpers/app.js";

describe("health endpoints", () => {
  let harness: TestApp;

  beforeAll(async () => {
    harness = await buildTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("reports liveness without touching any dependency", async () => {
    const response = await harness.app.inject({ method: "GET", url: "/healthz" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("reports readiness once the database answers", async () => {
    const response = await harness.app.inject({ method: "GET", url: "/readyz" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("echoes an upstream request id so a trace survives across services", async () => {
    const response = await harness.app.inject({
      method: "GET",
      url: "/healthz",
      headers: { "x-request-id": "trace-me" },
    });

    expect(response.headers["x-request-id"]).toBe("trace-me");
  });

  it("generates a request id when the caller supplies none", async () => {
    const response = await harness.app.inject({ method: "GET", url: "/healthz" });

    expect(response.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});
