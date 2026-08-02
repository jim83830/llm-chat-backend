# Design — LLM Chat Backend

Date: 2026-07-30

This document records the design decisions and, more importantly, the reasoning
behind them. `CLAUDE.md` carries the short operational summary; this is the long
form.

## 1. Goal and scope

A backend service that supports multiple independent conversation sessions. A
client can create a session, list sessions, read a session's message history, post
a message and receive an LLM-generated reply, and delete a session. No
authentication, no frontend.

In scope: requirements 1–7 of the brief. Out of scope for now: streaming (2.2),
local LLM (2.1), public deployment (8). The design keeps the door open for all
three — see §9.

The budget is 4–6 hours. That constraint is the reason for several deliberate
omissions listed in §10.

## 2. Architecture

```mermaid
flowchart LR
    C[Client] -->|HTTP| R[Fastify routes]
    R --> S[Services]
    S --> Repo[Repositories]
    S --> P[LlmProvider port]
    Repo --> D[(PostgreSQL 16)]
    P --> Real[OpenAiCompatibleProvider]
    P -.tests.-> Fake[FakeProvider]
    Real -->|OpenAI-compatible HTTP| N[NVIDIA NIM]
```

Three layers, dependencies pointing inward:

- **routes** — parse and validate the request, delegate, serialise the response.
  No business logic, no SQL.
- **services** — orchestration. `ChatService` owns the send-message workflow;
  `SessionService` owns session lifecycle. No SQL, no HTTP types.
- **repositories** — every SQL statement in the codebase. Takes and returns domain
  types, not Drizzle row shapes, so the ORM stays swappable and services stay
  testable.

`buildApp(deps)` returns a configured Fastify instance without listening on a
port; `index.ts` is the only place that binds. This is what makes integration
tests possible through `app.inject()` with no network involved.

### The LlmProvider port

The single most load-bearing decision in this design. `LlmProvider` is an
interface with one method:

```ts
interface LlmProvider {
  complete(messages: LlmMessage[], opts: CompleteOptions): Promise<LlmCompletion>;
}
```

`OpenAiCompatibleProvider` talks to any OpenAI-compatible endpoint;
`FakeProvider` returns deterministic canned responses. Services depend on the
interface, never on a concrete provider.

This one abstraction pays for itself three times over:

1. **Requirement 2** — cloud LLM integration, via NVIDIA's OpenAI-compatible API.
2. **Requirement 6** — the brief explicitly asks how external dependencies are
   handled in tests. Injecting `FakeProvider` means the whole test suite runs
   offline, deterministically, with no API key.
3. **Bonus 2.1** — Ollama also exposes an OpenAI-compatible API, so a local model
   is a change to `LLM_BASE_URL` and `LLM_MODEL`, not a change to code.

## 3. Data model

```
sessions
  id              uuid         PK        -- UUIDv7
  title           text         NULL      -- derived from the first user message
  system_prompt   text         NULL
  model           text         NOT NULL
  created_at      timestamptz  NOT NULL
  updated_at      timestamptz  NOT NULL
  last_message_at timestamptz  NOT NULL  DEFAULT now()

messages
  id          uuid          PK           -- UUIDv7
  session_id  uuid          NOT NULL  FK -> sessions(id) ON DELETE CASCADE
  role        message_role  NOT NULL     -- enum: system | user | assistant
  content     text          NOT NULL
  model       text          NULL         -- recorded on assistant messages only
  created_at  timestamptz   NOT NULL

INDEX messages_session_id_id_idx ON messages (session_id, id)
INDEX sessions_activity_idx      ON sessions (last_message_at DESC, id DESC)
```

Field semantics worth pinning down, because each has a plausible alternative
reading:

- **`sessions.model`** is `NOT NULL`. When the create request omits it, the server
  fills it from `LLM_MODEL`. Resolving the default at creation time rather than at
  send time means a session's model does not silently change when the server's
  configuration does.
- **`sessions.system_prompt`** lives on the session and is _not_ stored as a
  message row. The `message_role` enum still includes `system` so that a future
  mid-conversation system turn has somewhere to go, but no such rows are written
  today.
- **`sessions.updated_at`** tracks mutations of the session record itself (title,
  system prompt). `last_message_at` tracks conversation activity. They are
  separate because the session list sorts on the latter, and renaming a session
  should not reorder it.
- **`sessions.last_message_at`** is `NOT NULL`, defaulting to creation time. The
  obvious alternative — `NULL` until the first message, ordered `NULLS LAST` —
  fails for two reasons. A nullable sort key cannot participate in a correct
  keyset cursor, because row comparison against `NULL` does not agree with
  `NULLS LAST`, so pages silently skip rows at the boundary. And a session the
  user just created belongs at the top of their list, not buried at the bottom.
- **`sessions.title`** is `NULL` until the first user message arrives, at which
  point it is set to that message's content truncated to 80 characters. It is
  never recomputed afterwards.

### Why UUIDv7 for primary keys

A v7 UUID embeds a millisecond timestamp in its high bits, so the keys sort
chronologically. Three consequences:

- **One index serves two queries.** `(session_id, id)` covers both "read this
  session's history in order" and keyset pagination
  (`WHERE session_id = $1 AND id < $2 ORDER BY id DESC LIMIT $3`). No separate
  sequence column is needed.
- **Correct ordering under collision.** Ordering by `created_at` is unreliable
  here: a user message and its assistant reply are written seconds apart, but
  bulk-seeded or retried messages can share a millisecond, leaving their relative
  order undefined. The primary key is total and stable.
- **Better insert locality than v4.** Random v4 keys scatter writes across the
  B-tree; v7 keys append, which keeps the index compact.

The cost is one dependency (`uuid`) and giving up the pure randomness of v4 — the
ids leak an approximate creation time. With no authentication in scope and no
sensitive enumeration surface, that is an acceptable trade.

### Why `last_message_at` is denormalised

The session list is ordered by recent activity. Computing that from `messages` on
every request means an aggregate over the largest table in the schema, growing
with total message volume. A single column on `sessions`, updated on the same code
path that appends a message, turns it into an index scan. The duplication is
contained because exactly one place writes messages.

### How the model answers the required queries

| Query                          | Plan                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| List sessions, recent first    | Index scan on `sessions_activity_idx`, no join to `messages`        |
| Session message history        | Index scan on `messages_session_id_id_idx`, already in order        |
| Paginate history               | Keyset on the same index: `session_id = $1 AND id < $2`             |
| Build LLM context (last N)     | Same index, `ORDER BY id DESC LIMIT N`, reversed in memory          |
| Delete a session               | Single `DELETE`; messages removed by `ON DELETE CASCADE`            |

Pagination is keyset rather than `OFFSET` throughout. `OFFSET` degrades linearly
with depth and skips or repeats rows when the underlying data shifts between
pages — both of which matter in a message log that is being appended to.

## 4. API

Base path `/v1`.

| Method | Path                        | Purpose                                    |
| ------ | --------------------------- | ------------------------------------------ |
| POST   | `/v1/sessions`              | Create. Optional `title`, `systemPrompt`, `model` |
| GET    | `/v1/sessions`              | List, recent first, keyset paginated       |
| GET    | `/v1/sessions/:id`          | Fetch one                                  |
| DELETE | `/v1/sessions/:id`          | Hard delete; messages cascade              |
| GET    | `/v1/sessions/:id/messages` | History, `?limit&before`, keyset paginated |
| POST   | `/v1/sessions/:id/messages` | Send a message, get the LLM reply          |
| GET    | `/healthz`                  | Liveness                                   |
| GET    | `/readyz`                   | Readiness; pings the database              |
| GET    | `/docs`                     | Swagger UI                                 |

Delete is a hard delete. Soft deletion would add a predicate to every read path
and a decision about whether deleted sessions still count toward listings, for no
benefit the brief asks for.

Both list endpoints return `{ data, nextCursor }`, where `nextCursor` is the id to
pass as the next request's cursor, or `null` at the end of the collection.
`GET /v1/sessions/:id/messages` returns each page in chronological order
(oldest first) and `?before=<id>` fetches the page immediately preceding — so a
client paging backwards through history never has to reverse anything itself.
Internally that is one descending index scan, reversed before serialisation.

### The send-message workflow

1. Verify the session exists → 404 if not.
2. **Insert the user message and commit.**
3. Assemble context: `system_prompt`, then the most recent `CHAT_HISTORY_LIMIT`
   messages (default 20) in chronological order.
4. Call `LlmProvider.complete()`.
5. Insert the assistant message and bump `last_message_at`.
6. Return 201 with `{ userMessage, assistantMessage }`.

### Why step 2 commits on its own

The obvious alternative wraps steps 2–5 in one transaction. It is wrong for two
reasons, and the second is the stronger one.

**A failed LLM call must not delete the user's input.** Rolling back would erase
the message the user just typed. Every production chat product keeps the message
and offers a retry.

**A transaction must not stay open across a network call.** An LLM completion
takes seconds to tens of seconds. Holding a pooled connection and its locks for
that long means a handful of concurrent requests exhausts the pool and stalls the
service. Doing no I/O inside a transaction is a general rule; an LLM call is the
most expensive possible violation of it.

So on provider failure the endpoint returns `502 LLM_UPSTREAM_ERROR` with the
persisted `userMessage.id` in the body, and no partial assistant row exists.

The accepted consequence is that history can contain a user message with no reply.
Semantically that is fine: it is an ordinary user turn, and it is included in
context on the next attempt.

A third option — writing a `pending` assistant row and flipping it to `failed` —
would let a client render an explicit error bubble, but costs a status column and
a state machine. Not worth it at this scope. Noted in §10 as future work.

## 5. Error handling

A small `AppError` hierarchy in `domain/errors.ts` (`NotFoundError`,
`ValidationError`, `LlmUpstreamError`, `LlmTimeoutError`), mapped to HTTP status
codes by one Fastify error-handler plugin. Routes never construct error responses.

All errors serialise identically:

```json
{ "error": { "code": "SESSION_NOT_FOUND", "message": "...", "requestId": "..." } }
```

Request validation is delegated to Fastify's JSON Schema layer via TypeBox, so
malformed input is rejected before any handler runs. Provider calls carry a
timeout and a bounded retry.

## 6. Configuration

`config.ts` validates `process.env` against a TypeBox schema at startup and exits
with a readable message naming the missing or malformed variable. Nothing else in
the codebase reads `process.env`. This is the role `pydantic-settings` plays in a
Python service: fail at boot, not at the first request.

```
PORT, NODE_ENV, DATABASE_URL,
LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, LLM_TIMEOUT_MS,
CHAT_HISTORY_LIMIT
```

`.env.example` is committed and documents every variable. Node 22 loads env files
natively through `--env-file`, so no `dotenv` dependency.

## 7. Testing

Three layers, each testing something the others cannot.

**Integration (primary).** Testcontainers starts a real PostgreSQL, migrations
run against it, and requests go through the full route stack via `app.inject()`.
Covers session CRUD, message history, pagination boundaries, 404s, and cascade
deletion. `FakeProvider` is injected, so no network and no API key.

A real database rather than a mock: most of what can go wrong here is SQL —
cascade behaviour, index-backed ordering, keyset boundaries. Mocking the database
would mock away exactly the thing under test.

**LLM adapter unit tests.** The one place where the HTTP conversation itself is
the subject. With a stubbed fetch: a successful completion, a timeout, and an
upstream 5xx, each asserted to map onto the right domain error.

**Service unit tests.** `ChatService` with both collaborators faked: the user
message survives a provider failure, and context assembly truncates to the
configured limit in the right order.

Testcontainers costs 5–10 seconds of container startup, in exchange for `pnpm
test` working from a clean checkout with no manual database setup. Docker is
already required by requirement 5, so it adds no new prerequisite.

## 8. Docker

Three compose services:

- **`db`** — `postgres:16-alpine`, named volume, healthcheck.
- **`migrate`** — one-shot; waits for `db` to be healthy, applies migrations,
  exits. Keeps schema changes out of application startup, so a failed migration
  fails loudly instead of leaving the API half-working.
- **`api`** — multi-stage build on `node:22-alpine`, runs as a non-root user,
  starts after `migrate` completes successfully.

The multi-stage build keeps devDependencies and the TypeScript toolchain out of
the runtime image.

Note for anyone running this: inside the compose network `DATABASE_URL` must
address the database as `db`, not `localhost`.

## 9. Build vs. reuse

**Reuse — TypeBox + `@fastify/swagger` instead of hand-written OpenAPI.** One
schema per payload acts as runtime validator, TypeScript type, and OpenAPI source
simultaneously. A separately maintained `openapi.yaml` starts drifting from the
implementation on the first field change, and nothing catches it. The trade is
being tied to Fastify's schema conventions, which is acceptable given Fastify is
already the chosen framework.

**Reuse — the official `openai` SDK pointed at NVIDIA's compatible endpoint.**
Hand-rolling the HTTP calls would be maybe fifty lines, but the SDK also brings
retry handling, typed errors, and correct SSE parsing for when streaming is added.
More importantly it makes "which provider" a configuration question: the same
adapter reaches NVIDIA, OpenAI, or a local Ollama by changing two environment
variables. The trade is a dependency whose surface far exceeds what is used.

**Build — the `LlmProvider` port and context assembly, rather than LangChain or
the Vercel AI SDK.** The actual logic needed is small: take the last N messages,
prepend the system prompt, map to the provider's message format. An orchestration
framework would supply that plus a large dependency tree and its own opinions
about memory, chains, and agents — abstractions this service does not need and
would have to work around. The port is also precisely what makes the LLM boundary
testable; a framework in that position is harder to substitute in tests, not
easier.

## 10. Known limitations

Deliberate omissions, given the time budget:

- **No streaming.** The `LlmProvider` port is shaped so a `stream()` method can be
  added alongside `complete()` and surfaced over SSE without touching the data
  model or routes' structure.
- **No failed-assistant-message state.** As discussed in §4, a client cannot
  currently distinguish "the reply failed" from "no reply yet" beyond the 502.
- **No authentication or per-user ownership.** The brief excludes it. Adding it
  would mean a `user_id` on `sessions` and a predicate on every query.
- **No token accounting or context-window management beyond a message count.**
  Truncating by message count rather than token count can overflow the model's
  context on long messages.
- **No rate limiting** on the LLM-backed endpoint.
