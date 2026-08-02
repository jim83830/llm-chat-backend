# LLM Chat Backend

A chat backend supporting multiple independent conversation sessions, backed by
an LLM. TypeScript on Node 22, Fastify, PostgreSQL, and Docker.

`docs/design.md` records the reasoning behind the decisions summarised here.

---

## Quick start

```bash
cp .env.example .env       # then set LLM_API_KEY
docker compose up --build
```

Then open <http://localhost:3000/docs>.

An API key is the only thing you must supply. Get a free one at
[build.nvidia.com](https://build.nvidia.com/models) — the default configuration
points at NVIDIA's OpenAI-compatible endpoint. Any other OpenAI-compatible
provider works by changing `LLM_BASE_URL` and `LLM_MODEL`; nothing else changes.

Compose starts three services. `db` is PostgreSQL 16 with a healthcheck.
`migrate` waits for it, applies migrations, and exits. `api` starts only once
the migration has exited successfully, so a failed migration stops the deploy
rather than leaving a server running against a schema it does not match.

> **If the database port fails to bind**, set `POSTGRES_PORT` to something else
> in `.env`. On Windows, Hyper-V reserves blocks of ports and 5432 sometimes
> falls inside one; the error mentions socket access permissions even though
> nothing is listening.

---

## Architecture

```mermaid
flowchart LR
    C[Client] -->|HTTP| R[Fastify routes]
    R --> S[Services]
    S --> Repo[Repositories]
    S --> P[LlmProvider port]
    Repo --> D[(PostgreSQL 16)]
    P --> Real[OpenAiCompatibleProvider]
    P -.tests.-> Fake[FakeProvider]
    Real -->|OpenAI-compatible HTTP| N[NVIDIA NIM / OpenAI / Ollama]
```

Three layers with dependencies pointing inward. **Routes** parse, delegate, and
serialise — no business logic, no SQL. **Services** own workflow — no SQL, no
HTTP types. **Repositories** hold every SQL statement in the codebase and return
domain types, not ORM rows.

`buildApp()` returns a configured Fastify instance but never calls `listen()`.
Only `index.ts` binds a port, which is what lets the integration tests drive the
full route stack through `app.inject()` with no network involved.

### The one decision everything else follows from

`LlmProvider` is a port — an interface with a real implementation and a fake:

```ts
interface LlmProvider {
  complete(messages: LlmMessage[], options: CompleteOptions): Promise<LlmCompletion>;
}
```

That single abstraction covers three requirements at once. It is the cloud LLM
integration. It is how the test suite runs offline and deterministically with no
API key. And because Ollama speaks the same protocol, running a local model is a
change to two environment variables rather than to any code.

The adapter's contract is that no SDK error escapes it: a timeout becomes
`LlmTimeoutError` (504), anything else becomes `LlmUpstreamError` (502) carrying
the upstream status.

---

## API

Base path `/v1`. No authentication, per the brief.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/v1/sessions` | Create. Optional `title`, `systemPrompt`, `model` |
| `GET` | `/v1/sessions` | List, most recently active first |
| `GET` | `/v1/sessions/:id` | Fetch one |
| `DELETE` | `/v1/sessions/:id` | Delete; messages cascade |
| `GET` | `/v1/sessions/:id/messages` | History, oldest first, paged backwards |
| `POST` | `/v1/sessions/:id/messages` | Send a message, get the model's reply |
| `GET` | `/healthz` `/readyz` | Liveness / readiness |
| `GET` | `/docs` | Swagger UI |

**Documentation lives at `/docs`** while the service is running, with the raw
OpenAPI 3.1 document at `/docs/json`. It is generated from the same TypeBox
schemas that validate requests and produce the handler types, so it cannot drift
from the implementation — a test asserts every path and the documented failure
modes are present.

### A full session, by hand

```bash
# Create a session
curl -X POST localhost:3000/v1/sessions \
     -H 'content-type: application/json' \
     -d '{"systemPrompt":"You are terse."}'
# → {"id":"019fb236-...","title":null,"model":"meta/llama-3.1-8b-instruct",...}

# Send a message and get a reply
curl -X POST localhost:3000/v1/sessions/<id>/messages \
     -H 'content-type: application/json' \
     -d '{"content":"What is a keyset cursor?"}'
# → 201 {"userMessage":{...},"assistantMessage":{"role":"assistant","content":"..."}}

# Read the history
curl "localhost:3000/v1/sessions/<id>/messages?limit=50"

# List sessions, most recently active first
curl "localhost:3000/v1/sessions?limit=20"

# Delete it, messages included
curl -X DELETE localhost:3000/v1/sessions/<id>     # 204
```

### Errors

Every error shares one envelope, so a client writes one error path instead of
one per endpoint:

```json
{
  "error": {
    "code": "SESSION_NOT_FOUND",
    "message": "No session with id 019fb236-….",
    "requestId": "5afb2d79-…"
  }
}
```

`requestId` is also returned as the `x-request-id` header on every response, and
an inbound `x-request-id` is honoured so a trace survives across services.

**When the model fails**, the response is 502 (or 504 on timeout) and
`error.details.userMessageId` names the message that was kept:

```json
{
  "error": {
    "code": "LLM_UPSTREAM_ERROR",
    "message": "The model provider returned an error.",
    "requestId": "5afb2d79-…",
    "details": { "providerStatus": 503, "userMessageId": "019fb236-…" }
  }
}
```

That message is still in the history. The client can offer a retry rather than
silently losing what the user typed. Why, in the next section.

---

## Data model

```
sessions
  id              uuid         PK                    -- UUIDv7
  title           text         NULL                  -- from the first user message
  system_prompt   text         NULL
  model           text         NOT NULL
  created_at      timestamptz  NOT NULL  DEFAULT now()
  updated_at      timestamptz  NOT NULL  DEFAULT now()
  last_message_at timestamptz  NOT NULL  DEFAULT now()

messages
  id          uuid          PK                       -- UUIDv7
  session_id  uuid          NOT NULL  FK -> sessions(id) ON DELETE CASCADE
  role        message_role  NOT NULL                 -- system | user | assistant
  content     text          NOT NULL
  model       text          NULL                     -- assistant messages only
  created_at  timestamptz   NOT NULL  DEFAULT now()

INDEX messages_session_id_id_idx ON messages (session_id, id)
INDEX sessions_activity_idx      ON sessions (last_message_at DESC, id DESC)
```

### Field notes

**`sessions.model` is resolved at creation time**, not per request. Resolving it
later would silently change an existing conversation's model whenever the server
was reconfigured, so its history would span two models with no record of it.

**`system_prompt` lives on the session, not as a message row.** The `system`
enum value exists so a future mid-conversation system turn has somewhere to go.

**`updated_at` and `last_message_at` are separate.** The first tracks edits to
the record, the second tracks conversation activity. The list sorts on the
second, so renaming a session must not reorder it.

**`title` is set from the first user message, truncated to 80 characters, and
never recomputed.** A title the user chose always wins — the write is a
`COALESCE`, making the derived title a suggestion rather than an overwrite.

### How the model supports the required queries

| Query | Plan |
| --- | --- |
| List sessions, recent first | Index scan on `sessions_activity_idx`, no join to `messages` |
| A session's message history | Index scan on `messages_session_id_id_idx`, already ordered |
| Paginate history | Keyset on the same index: `session_id = $1 AND id < $2` |
| Last N messages for model context | Same index, `ORDER BY id DESC LIMIT N`, reversed in memory |
| Delete a session | One `DELETE`; messages removed by the FK cascade |

Three choices do the work here.

**Primary keys are UUIDv7, not v4.** A v7 UUID embeds a millisecond timestamp in
its high bits, so keys sort chronologically. One `(session_id, id)` index
therefore serves ordered history reads *and* keyset pagination with no separate
sequence column. It also makes ordering total and stable: two messages in one
exchange can land in the same millisecond, which leaves `ORDER BY created_at`
undefined. A test inserts rows whose timestamps run backwards relative to their
ids to pin this down. The cost is one dependency and ids that leak an
approximate creation time — acceptable with no auth and nothing to enumerate.

**`last_message_at` is deliberately denormalised.** The session list sorts on
recent activity; computing that from `messages` would mean an aggregate over the
largest table in the schema on every request. It is `NOT NULL`, defaulting to
creation time, for two reasons: a nullable sort key cannot participate in a
correct keyset cursor — row comparison against `NULL` disagrees with `NULLS
LAST`, so pages silently drop rows — and a session you just created belongs at
the top of your list, not buried at the bottom.

**Pagination is keyset, never `OFFSET`.** `OFFSET` degrades linearly with depth
and skips or repeats rows when the underlying data shifts between requests,
which a message log being appended to does constantly. Because
`last_message_at` is not unique, the session cursor carries the id as a
tiebreaker; without it, sessions sharing a timestamp are dropped at the page
boundary. A test seeds four sessions on one instant and walks them two at a
time — removing the tiebreaker makes it fail.

### Why the user's message is committed before the model is called

`POST /v1/sessions/:id/messages` inserts and commits the user turn, *then* calls
the provider. Wrapping both in one transaction is the obvious alternative and is
wrong twice over.

A rollback would erase what the user just typed. And a transaction must not stay
open across a network call: an LLM completion takes seconds to tens of seconds,
and holding a pooled connection and its locks for that long means a handful of
concurrent requests exhausts the pool and stalls the service.

The accepted consequence is that history can contain a user message with no
reply. That reads correctly — it is an ordinary user turn, and it is included in
context on the next attempt.

---

## Testing

```bash
pnpm install
pnpm test          # needs a running Docker daemon
```

122 tests across 10 files. No test makes a network call or needs an API key.

Three layers, each testing something the others cannot:

**Integration tests** are the primary layer. Testcontainers starts a real
PostgreSQL 16, migrations run against it, and requests go through the full route
stack via `app.inject()`. A real database rather than a mock, because most of
what can go wrong below the routes *is* SQL — cascade behaviour, index-backed
ordering, keyset boundaries. Mocking the database would mock away the thing
under test. One container is shared across the run, so files execute
sequentially and each truncates between tests.

**The LLM adapter's unit tests** stub `fetch`, not the SDK. Stubbing the SDK
would leave its error taxonomy — the very thing the adapter exists to translate
— untested. They cover a success, an upstream 500, a timeout, an unreachable
host, and a 200 carrying no usable content.

**Service tests** run the real repositories against a fake provider. That split
is the point of the port: orchestration and SQL are worth exercising for real,
while the model call is an external dependency this layer only needs to have
*made* correctly.

### What is worth testing, and how it was checked

Coverage is not the goal; a handful of tests carry most of the weight, and each
was verified to fail against a deliberately broken implementation:

- **The user's message survives an upstream failure**, with no assistant row and
  a 502 naming it. This is what the transaction-boundary decision exists to
  produce. Also confirmed manually against the live NVIDIA endpoint.
- **Ordering is by `id`, not `created_at`.** The first version of this test gave
  every row the same timestamp and passed against both implementations; it was
  rewritten so the two orderings cannot both be correct.
- **Keyset pagination is exact when sort keys tie.**
- **The generated OpenAPI document lists every path** and its failure modes,
  which is what keeps the documentation requirement satisfied by generation
  rather than by hope.
- **An unexpected exception never leaks internals.** A thrown connection string
  containing a password must not reach the response body.

---

## Build vs. reuse

**Reused: TypeBox + `@fastify/swagger` instead of a hand-written OpenAPI file.**
One schema per payload acts as runtime validator, TypeScript type, and OpenAPI
source simultaneously. A separately maintained `openapi.yaml` starts drifting
from the implementation on the first field change and nothing catches it. The
trade is being tied to Fastify's schema conventions — acceptable, since Fastify
is already the framework, and the payoff is that requirement 4 is satisfied by
generation rather than by discipline.

**Reused: the official `openai` SDK, pointed at NVIDIA's compatible endpoint.**
Hand-rolling the HTTP call would be perhaps fifty lines, but the SDK also brings
retry handling, a typed error taxonomy, and correct SSE parsing for when
streaming is added. The larger point is that it reduces "which provider" to
configuration. The trade is a dependency whose surface far exceeds what is used.

**Built: the `LlmProvider` port and context assembly, rather than LangChain or
the Vercel AI SDK.** The logic actually needed is small — take the last N
messages, prepend the system prompt, map to the provider's format. An
orchestration framework supplies that plus a large dependency tree and its own
opinions about memory, chains, and agents: abstractions this service does not
need and would have to work around. The port is also precisely what makes the
LLM boundary testable. A framework sitting there would be harder to substitute
in tests, not easier.

---

## Local development

Run the database in Docker and the server on the host:

```bash
docker compose up -d db
cp .env.example .env               # DATABASE_URL already points at localhost
pnpm install
pnpm --filter server db:migrate
pnpm dev
```

| Command | |
| --- | --- |
| `pnpm dev` | Watch-mode server |
| `pnpm test` | Full suite (needs Docker) |
| `pnpm lint` | ESLint, autofixing |
| `pnpm --filter server typecheck` | `tsc --noEmit` |
| `pnpm --filter server db:generate` | New migration from schema changes |

`.env.example` is the source of truth for configuration and documents every
variable. `apps/server/src/config.ts` validates them against a TypeBox schema at
startup and fails with a message naming whatever is missing or malformed, so a
misconfigured deploy stops at boot instead of surfacing as `undefined` inside a
request handler. Nothing else in the codebase reads `process.env`.

### Layout

```
apps/server/src/
  app.ts          composition root; buildApp() never listens
  config.ts       the only reader of process.env
  domain/         Session, Message, Page<T>; the AppError hierarchy
  db/             Drizzle schema, client, migrator
  repositories/   all SQL
  services/       orchestration
  llm/            the port, the real adapter, the fake
  routes/         thin HTTP layer
  schemas/        TypeBox definitions — validation, types, and OpenAPI
  plugins/        error handler, swagger
```

---

## Known limitations, and what I would do next

Deliberate omissions given the time budget, in the order I would address them.

**Streaming (bonus 2.2).** The port is shaped so a `stream()` method can sit
alongside `complete()` and be surfaced over SSE without touching the data model
or the structure of the routes. This is the first thing I would add — it is the
largest difference to how the product feels.

**A `failed` state for assistant messages.** Today a client can distinguish "the
reply failed" from "no reply yet" only from the 502 it received; a page reload
loses that. A `status` column and a small state machine would let the history
itself carry it. Left out as over-engineering at this scope, but it is the
honest completion of the retry story.

**Token-aware context truncation.** Context is trimmed by message count, which
can still overflow a model's window on long messages. Counting tokens is the
correct fix.

**Local model (bonus 2.1).** Roughly an Ollama service in the compose file and
two environment variables, by design. Not done only because it was not the best
use of the remaining time.

**Authentication and per-user ownership.** Excluded by the brief. It would mean
a `user_id` on `sessions` and a predicate on every query — the reason
repositories are the only place with SQL.

**Rate limiting** on the LLM-backed endpoint, and **retry with backoff** beyond
what the SDK does by default.

Not deployed publicly (bonus 8).
