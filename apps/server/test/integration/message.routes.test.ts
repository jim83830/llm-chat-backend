import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { LlmTimeoutError, LlmUpstreamError } from "../../src/domain/errors.js";
import { type TestApp, buildTestApp } from "../helpers/app.js";

describe("message routes", () => {
  let harness: TestApp;
  let sessionId: string;

  beforeAll(async () => {
    harness = await buildTestApp();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await harness.reset();
    const created = await harness.app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: {},
    });
    sessionId = created.json().id;
  });

  function send(content: string, session = sessionId) {
    return harness.app.inject({
      method: "POST",
      url: `/v1/sessions/${session}/messages`,
      payload: { content },
    });
  }

  const unknownSession = "00000000-0000-7000-8000-000000000000";

  describe("POST /v1/sessions/:id/messages", () => {
    it("returns both turns of the exchange", async () => {
      harness.llm.reply = "The answer is 42.";

      const response = await send("What is the answer?");

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({
        userMessage: { role: "user", content: "What is the answer?", sessionId, model: null },
        assistantMessage: { role: "assistant", content: "The answer is 42.", sessionId },
      });
    });

    it("records which model answered", async () => {
      const response = await send("Hello");

      expect(response.json().assistantMessage.model).toBe(harness.config.LLM_MODEL);
    });

    it("returns 404 for an unknown session", async () => {
      const response = await send("Hello", unknownSession);

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe("SESSION_NOT_FOUND");
    });

    it("rejects empty content", async () => {
      const response = await send("");

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("VALIDATION_ERROR");
    });

    it("rejects a missing content field", async () => {
      const response = await harness.app.inject({
        method: "POST",
        url: `/v1/sessions/${sessionId}/messages`,
        payload: {},
      });

      expect(response.statusCode).toBe(400);
    });

    describe("when the model fails", () => {
      beforeEach(() => {
        harness.llm.failWith = new LlmUpstreamError("provider is down");
      });

      it("answers 502 rather than 500", async () => {
        const response = await send("Please remember this");

        expect(response.statusCode).toBe(502);
        expect(response.json().error.code).toBe("LLM_UPSTREAM_ERROR");
      });

      it("names the user message it kept", async () => {
        const response = await send("Please remember this");

        expect(response.json().error.details.userMessageId).toEqual(expect.any(String));
      });

      it("leaves that message readable in the history", async () => {
        const failed = await send("Please remember this");
        const keptId = failed.json().error.details.userMessageId;

        const history = await harness.app.inject({
          method: "GET",
          url: `/v1/sessions/${sessionId}/messages`,
        });

        // The behaviour the transaction boundary exists to produce: the user's
        // input survives an upstream failure, so a client can offer a retry
        // instead of silently losing what was typed.
        expect(history.json().data).toEqual([
          expect.objectContaining({ id: keptId, role: "user", content: "Please remember this" }),
        ]);
      });

      it("writes no assistant message", async () => {
        await send("Hello");

        const history = await harness.app.inject({
          method: "GET",
          url: `/v1/sessions/${sessionId}/messages`,
        });

        expect(history.json().data.filter((m: { role: string }) => m.role === "assistant")).toEqual(
          [],
        );
      });

      it("succeeds on a retry once the provider recovers", async () => {
        await send("Please remember this");
        harness.llm.failWith = null;
        harness.llm.reply = "Recovered.";

        const retry = await send("Please remember this");

        expect(retry.statusCode).toBe(201);
        expect(retry.json().assistantMessage.content).toBe("Recovered.");
      });
    });

    it("answers 504 when the model times out", async () => {
      harness.llm.failWith = new LlmTimeoutError("took too long");

      const response = await send("Hello");

      expect(response.statusCode).toBe(504);
      expect(response.json().error.code).toBe("LLM_TIMEOUT");
    });
  });

  describe("GET /v1/sessions/:id/messages", () => {
    it("returns an empty page for a new session", async () => {
      const response = await harness.app.inject({
        method: "GET",
        url: `/v1/sessions/${sessionId}/messages`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ data: [], nextCursor: null });
    });

    it("returns the exchange oldest first", async () => {
      await send("First");
      await send("Second");

      const response = await harness.app.inject({
        method: "GET",
        url: `/v1/sessions/${sessionId}/messages`,
      });

      expect(response.json().data.map((m: { content: string }) => m.content)).toEqual([
        "First",
        "This is a fake reply.",
        "Second",
        "This is a fake reply.",
      ]);
    });

    it("pages backwards through history without gaps or repeats", async () => {
      for (const text of ["one", "two", "three"]) {
        await send(text);
      }

      const seen: string[] = [];
      let url = `/v1/sessions/${sessionId}/messages?limit=2`;
      for (;;) {
        const body = (await harness.app.inject({ method: "GET", url })).json();
        seen.unshift(...body.data.map((m: { id: string }) => m.id));
        if (body.nextCursor === null) {
          break;
        }
        url = `/v1/sessions/${sessionId}/messages?limit=2&before=${encodeURIComponent(String(body.nextCursor))}`;
      }

      expect(seen).toHaveLength(6);
      expect(new Set(seen).size).toBe(6);
    });

    it("returns 404 for an unknown session rather than an empty page", async () => {
      const response = await harness.app.inject({
        method: "GET",
        url: `/v1/sessions/${unknownSession}/messages`,
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().error.code).toBe("SESSION_NOT_FOUND");
    });

    it("does not return another session's messages", async () => {
      await send("Mine");
      const other = (
        await harness.app.inject({ method: "POST", url: "/v1/sessions", payload: {} })
      ).json();

      const response = await harness.app.inject({
        method: "GET",
        url: `/v1/sessions/${other.id}/messages`,
      });

      expect(response.json().data).toEqual([]);
    });
  });

  describe("interaction with the session list", () => {
    it("moves a session to the top when it receives a message", async () => {
      const newer = (
        await harness.app.inject({ method: "POST", url: "/v1/sessions", payload: {} })
      ).json();

      await send("Hello");

      const list = await harness.app.inject({ method: "GET", url: "/v1/sessions" });
      expect(list.json().data.map((s: { id: string }) => s.id)).toEqual([sessionId, newer.id]);
    });

    it("titles the session from its first message", async () => {
      await send("How do keyset cursors work?");

      const session = await harness.app.inject({ method: "GET", url: `/v1/sessions/${sessionId}` });
      expect(session.json().title).toBe("How do keyset cursors work?");
    });

    it("removes the messages when the session is deleted", async () => {
      await send("Hello");

      await harness.app.inject({ method: "DELETE", url: `/v1/sessions/${sessionId}` });

      const history = await harness.app.inject({
        method: "GET",
        url: `/v1/sessions/${sessionId}/messages`,
      });
      expect(history.statusCode).toBe(404);
    });
  });

  describe("generated API documentation", () => {
    it("documents the message paths and the failure modes", async () => {
      const document = (await harness.app.inject({ method: "GET", url: "/docs/json" })).json();

      const path = document.paths["/v1/sessions/{id}/messages"];
      expect(path).toHaveProperty("get");
      expect(path).toHaveProperty("post");
      expect(Object.keys(path.post.responses)).toEqual(
        expect.arrayContaining(["201", "404", "502", "504"]),
      );
    });
  });
});
