import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { type TestApp, buildTestApp } from "../helpers/app.js";

describe("session routes", () => {
  let harness: TestApp;

  beforeAll(async () => {
    harness = await buildTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  async function createSession(
    body: Record<string, unknown> = {},
  ): Promise<Record<string, string>> {
    const response = await harness.app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: body,
    });
    expect(response.statusCode).toBe(201);
    return response.json();
  }

  describe("POST /v1/sessions", () => {
    it("creates a session from an empty body", async () => {
      const session = await createSession();

      expect(session).toMatchObject({ title: null, systemPrompt: null, model: "test-model" });
      expect(session.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("falls back to the server's configured model", async () => {
      const session = await createSession();

      // Resolved at creation time and stored, so reconfiguring the server later
      // cannot silently change this conversation's model.
      expect(session.model).toBe(harness.config.LLM_MODEL);
    });

    it("honours an explicit model, title, and system prompt", async () => {
      const session = await createSession({
        title: "Trip planning",
        systemPrompt: "You are a travel agent.",
        model: "some/other-model",
      });

      expect(session).toMatchObject({
        title: "Trip planning",
        systemPrompt: "You are a travel agent.",
        model: "some/other-model",
      });
    });

    it("returns ISO timestamps, with a new session positioned by its creation time", async () => {
      const session = await createSession();

      expect(session.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(session.lastMessageAt).toBe(session.createdAt);
    });

    it("rejects an empty title", async () => {
      const response = await harness.app.inject({
        method: "POST",
        url: "/v1/sessions",
        payload: { title: "" },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("VALIDATION_ERROR");
    });

    it("rejects unknown fields rather than silently dropping them", async () => {
      const response = await harness.app.inject({
        method: "POST",
        url: "/v1/sessions",
        payload: { titel: "typo" },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  describe("GET /v1/sessions", () => {
    it("returns an empty page when nothing exists", async () => {
      const response = await harness.app.inject({ method: "GET", url: "/v1/sessions" });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ data: [], nextCursor: null });
    });

    it("lists newest first", async () => {
      const first = await createSession({ title: "First" });
      const second = await createSession({ title: "Second" });

      const response = await harness.app.inject({ method: "GET", url: "/v1/sessions" });

      expect(response.json().data.map((s: { id: string }) => s.id)).toEqual([second.id, first.id]);
    });

    it("pages through the whole list without gaps or repeats", async () => {
      const created = [];
      for (let index = 0; index < 5; index += 1) {
        created.push((await createSession({ title: `Session ${index}` })).id);
      }

      const seen: string[] = [];
      let url = "/v1/sessions?limit=2";
      for (;;) {
        const body = (await harness.app.inject({ method: "GET", url })).json();
        seen.push(...body.data.map((s: { id: string }) => s.id));
        if (body.nextCursor === null) {
          break;
        }
        url = `/v1/sessions?limit=2&cursor=${encodeURIComponent(String(body.nextCursor))}`;
      }

      expect(seen).toEqual([...created].reverse());
    });

    it("rejects a limit above the maximum", async () => {
      const response = await harness.app.inject({ method: "GET", url: "/v1/sessions?limit=101" });

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("VALIDATION_ERROR");
    });

    it("rejects a non-numeric limit", async () => {
      const response = await harness.app.inject({ method: "GET", url: "/v1/sessions?limit=lots" });

      expect(response.statusCode).toBe(400);
    });
  });

  describe("GET /v1/sessions/:id", () => {
    it("returns the session", async () => {
      const created = await createSession({ title: "Findable" });

      const response = await harness.app.inject({
        method: "GET",
        url: `/v1/sessions/${created.id}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(created);
    });

    it("returns 404 in the standard envelope for an unknown id", async () => {
      const response = await harness.app.inject({
        method: "GET",
        url: "/v1/sessions/00000000-0000-7000-8000-000000000000",
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().error).toMatchObject({
        code: "SESSION_NOT_FOUND",
        requestId: expect.any(String),
      });
    });

    it("rejects an id that is not a uuid", async () => {
      const response = await harness.app.inject({ method: "GET", url: "/v1/sessions/not-a-uuid" });

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("DELETE /v1/sessions/:id", () => {
    it("deletes the session and then reports it missing", async () => {
      const created = await createSession();

      const deleted = await harness.app.inject({
        method: "DELETE",
        url: `/v1/sessions/${created.id}`,
      });
      expect(deleted.statusCode).toBe(204);

      const refetched = await harness.app.inject({
        method: "GET",
        url: `/v1/sessions/${created.id}`,
      });
      expect(refetched.statusCode).toBe(404);
    });

    it("returns 404 when deleting twice", async () => {
      const created = await createSession();
      await harness.app.inject({ method: "DELETE", url: `/v1/sessions/${created.id}` });

      const second = await harness.app.inject({
        method: "DELETE",
        url: `/v1/sessions/${created.id}`,
      });

      expect(second.statusCode).toBe(404);
      expect(second.json().error.code).toBe("SESSION_NOT_FOUND");
    });
  });

  describe("generated API documentation", () => {
    it("documents every session path", async () => {
      const response = await harness.app.inject({ method: "GET", url: "/docs/json" });

      expect(response.statusCode).toBe(200);
      const document = response.json();
      // Requirement 4 is satisfied by generation, not by a hand-written file.
      // Asserting on the output is what keeps that true as routes change.
      expect(Object.keys(document.paths)).toEqual(
        expect.arrayContaining(["/v1/sessions", "/v1/sessions/{id}", "/healthz", "/readyz"]),
      );
      expect(document.paths["/v1/sessions"]).toHaveProperty("post");
      expect(document.paths["/v1/sessions"]).toHaveProperty("get");
      expect(document.paths["/v1/sessions/{id}"]).toHaveProperty("delete");
    });

    it("documents the error envelope alongside the success case", async () => {
      const document = (await harness.app.inject({ method: "GET", url: "/docs/json" })).json();

      const notFound = document.paths["/v1/sessions/{id}"].get.responses["404"];
      expect(notFound.content["application/json"].schema.properties.error).toBeDefined();
    });

    it("serves the Swagger UI", async () => {
      const response = await harness.app.inject({ method: "GET", url: "/docs" });

      expect([200, 302]).toContain(response.statusCode);
    });
  });
});
