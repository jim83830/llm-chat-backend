# Chat Backend Implementation Plan

**Goal:** Ship a chat backend supporting multiple conversation sessions, backed by
an LLM, covering requirements 1–7 of the brief.

**Architecture:** Three layers with dependencies pointing inward — Fastify routes →
services → repositories → PostgreSQL. Every external service sits behind a port;
`LlmProvider` has a real OpenAI-compatible implementation and a fake used by the
whole test suite.

**Tech Stack:** Node 22 (ESM), TypeScript strict, Fastify, TypeBox, Drizzle ORM,
PostgreSQL 16, Vitest, Testcontainers, Docker Compose.

Full rationale in `docs/design.md`. Operational rules in `CLAUDE.md`.

## Global Constraints

- Node `>=22`, pnpm 9, ESM only (`"type": "module"`).
- Relative imports carry the `.js` extension (`eslint-plugin-import-esm`).
- `@typescript-eslint/no-explicit-any` is an **error** — use `unknown` and narrow.
- `@typescript-eslint/strict-boolean-expressions` is an **error** — no truthiness
  shortcuts on strings, numbers, or nullable objects.
- `eqeqeq: always` — `===` / `!==` only, including against `null`.
- `no-console` — use `app.log` / `request.log`.
- SQL only in `repositories/`. HTTP only in `routes/`. No `process.env` outside
  `config.ts`.
- Primary keys are UUIDv7. Messages order by `id`, never `created_at`.
- No transaction may stay open across an LLM call.
- Pagination is keyset, never `OFFSET`.
- Tests never touch the network and never require an API key.
- Every commit leaves `pnpm lint` and `pnpm test` green.

---

## File Structure

```
apps/server/
  Dockerfile
  drizzle.config.ts
  vitest.config.ts
  package.json                        modify: deps + scripts
  drizzle/                            generated migrations
  src/
    index.ts                          modify: entrypoint, binds the port
    app.ts                            buildApp(deps) -> FastifyInstance
    config.ts                         TypeBox validation of process.env
    domain/
      types.ts                        Session, Message, Role, Page<T>
      errors.ts                       AppError hierarchy
    db/
      schema.ts                       Drizzle tables + enum + indexes
      client.ts                       postgres.js pool + drizzle instance
      migrate.ts                      standalone migration runner
    llm/
      provider.ts                     LlmProvider port + DTOs
      openai-compatible.provider.ts   real adapter
      fake.provider.ts                deterministic test double
      index.ts                        factory from config
    repositories/
      session.repository.ts
      message.repository.ts
    services/
      session.service.ts
      chat.service.ts
    schemas/
      common.schema.ts                error envelope, cursor params
      session.schema.ts
      message.schema.ts
    routes/
      health.routes.ts
      session.routes.ts
      message.routes.ts
    plugins/
      error-handler.ts
      swagger.ts
  test/
    helpers/
      db.ts                           Testcontainers lifecycle + truncation
      app.ts                          buildTestApp() with FakeProvider
    unit/
      config.test.ts
      openai-compatible.provider.test.ts
      chat.service.test.ts
    integration/
      health.test.ts
      session.routes.test.ts
      message.routes.test.ts
docker-compose.yml
.env.example
.dockerignore
README.md                             modify: full rewrite
```

Boundaries worth stating explicitly, because they are what keep the files small:
repositories know SQL and nothing else; services know workflow and nothing about
HTTP; routes know HTTP and nothing about SQL. `schemas/` is the only place that
knows the wire format, and it feeds validation, TypeScript types, and OpenAPI from
one definition.

---

## Task 1: Scaffolding, config, health endpoint

**Files:**

- Modify: `apps/server/package.json`
- Create: `apps/server/vitest.config.ts`, `apps/server/src/config.ts`,
  `apps/server/src/app.ts`, `apps/server/src/routes/health.routes.ts`,
  `apps/server/test/unit/config.test.ts`
- Modify: `apps/server/src/index.ts`
- Create: `.env.example`

**Interfaces produced:**

```ts
// config.ts
export interface Config {
  PORT: number;
  NODE_ENV: "development" | "test" | "production";
  DATABASE_URL: string;
  LLM_BASE_URL: string;
  LLM_API_KEY: string;
  LLM_MODEL: string;
  LLM_TIMEOUT_MS: number;
  CHAT_HISTORY_LIMIT: number;
}
export function loadConfig(env?: NodeJS.ProcessEnv): Config; // throws on invalid

// app.ts
export interface AppDeps {
  config: Config;
  db: Database;          // from Task 2; Task 1 uses a narrowed stub type
  llm: LlmProvider;      // from Task 6
}
export function buildApp(deps: AppDeps): FastifyInstance; // never calls listen()
```

- [ ] **Step 1: Install dependencies**

```bash
pnpm --filter server add fastify @fastify/swagger @fastify/swagger-ui \
  @fastify/type-provider-typebox @sinclair/typebox \
  drizzle-orm postgres uuid openai
pnpm --filter server add -D vitest @testcontainers/postgresql drizzle-kit \
  tsx @types/node
```

- [ ] **Step 2: Add scripts to `apps/server/package.json`**

```json
"dev": "tsx watch --env-file=../../.env src/index.ts",
"build": "tsup ./src/index.ts --format esm",
"start": "node dist/index.js",
"test": "vitest run",
"test:watch": "vitest",
"db:generate": "drizzle-kit generate",
"db:migrate": "tsx src/db/migrate.ts"
```

Also add `"test": {}` to the root `turbo.json` tasks so `pnpm test` fans out.

- [ ] **Step 3: Write the failing config test**

`test/unit/config.test.ts` — three cases:

```ts
it("throws naming the missing variable", () => {
  expect(() => loadConfig({ PORT: "3000" })).toThrow(/DATABASE_URL/);
});

it("coerces numeric strings", () => {
  expect(loadConfig(validEnv).PORT).toBe(3000); // not "3000"
});

it("applies defaults for optional variables", () => {
  const { CHAT_HISTORY_LIMIT } = loadConfig(envWithout("CHAT_HISTORY_LIMIT"));
  expect(CHAT_HISTORY_LIMIT).toBe(20);
});
```

- [ ] **Step 4: Run and confirm it fails**

`pnpm --filter server test` → FAIL, `loadConfig` is not defined.

- [ ] **Step 5: Implement `config.ts`**

Env values arrive as strings, so the order is default → convert → check:

```ts
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const EnvSchema = Type.Object({
  PORT: Type.Number({ default: 3000 }),
  NODE_ENV: Type.Union(
    [Type.Literal("development"), Type.Literal("test"), Type.Literal("production")],
    { default: "development" },
  ),
  DATABASE_URL: Type.String({ minLength: 1 }),
  LLM_BASE_URL: Type.String({ minLength: 1 }),
  LLM_API_KEY: Type.String({ minLength: 1 }),
  LLM_MODEL: Type.String({ minLength: 1 }),
  LLM_TIMEOUT_MS: Type.Number({ default: 30_000, minimum: 1_000 }),
  CHAT_HISTORY_LIMIT: Type.Number({ default: 20, minimum: 1, maximum: 200 }),
});

export type Config = Static<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const candidate = Value.Convert(EnvSchema, Value.Default(EnvSchema, { ...env }));
  if (!Value.Check(EnvSchema, candidate)) {
    const detail = [...Value.Errors(EnvSchema, candidate)]
      .map((e) => `${e.path.slice(1)}: ${e.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration — ${detail}`);
  }
  return candidate;
}
```

- [ ] **Step 6: Implement `app.ts` and the health routes**

`buildApp` registers the logger, the health routes, and (later tasks) the error
handler, swagger, and feature routes. `GET /healthz` returns `{ status: "ok" }`
unconditionally. `GET /readyz` runs `SELECT 1` and returns 503 on failure —
stub the database check in this task and wire it in Task 2.

`index.ts` becomes: `loadConfig()`, build deps, `buildApp(deps)`, `listen()`,
plus `SIGTERM`/`SIGINT` handlers that call `app.close()`.

- [ ] **Step 7: Write `.env.example`**

Every variable from `EnvSchema`, with safe placeholder values and
`DATABASE_URL=postgres://postgres:postgres@localhost:5432/chat`.

- [ ] **Step 8: Verify**

`pnpm --filter server test` → PASS. `pnpm lint` → clean.

- [ ] **Step 9: Commit** — `feat: add config validation and health endpoints`

---

## Task 2: Database schema, migrations, client

**Files:**

- Create: `apps/server/src/db/schema.ts`, `src/db/client.ts`, `src/db/migrate.ts`,
  `apps/server/drizzle.config.ts`, `apps/server/test/helpers/db.ts`
- Modify: `apps/server/src/app.ts` (real `/readyz` check)

**Interfaces produced:**

```ts
// db/schema.ts
export const messageRole: PgEnum<["system", "user", "assistant"]>;
export const sessions: PgTable;   // columns per docs/design.md §3
export const messages: PgTable;

// db/client.ts
export type Database = PostgresJsDatabase<typeof schema>;
export function createDatabase(url: string): { db: Database; close: () => Promise<void> };

// test/helpers/db.ts
export async function startTestDatabase(): Promise<{ url: string; stop: () => Promise<void> }>;
export async function truncateAll(db: Database): Promise<void>;
```

- [ ] **Step 1: Write `schema.ts`**

Tables exactly as specified in `docs/design.md` §3. Two details that are easy to
get wrong:

```ts
sessionId: uuid("session_id")
  .notNull()
  .references(() => sessions.id, { onDelete: "cascade" }),
```

and the composite index that carries both the history read and the keyset scan:

```ts
index("messages_session_id_id_idx").on(t.sessionId, t.id);
```

- [ ] **Step 2: Generate the migration**

`pnpm --filter server db:generate`, then read the emitted SQL and confirm it
contains `ON DELETE CASCADE` and both indexes. Commit the generated file.

- [ ] **Step 3: Write the Testcontainers helper**

`startTestDatabase()` boots `postgres:16-alpine`, runs the Drizzle migrator
against it, and returns the connection URL. `truncateAll()` issues
`TRUNCATE sessions, messages RESTART IDENTITY CASCADE`. Vitest gets a
`globalSetup` so one container is shared across the whole run, not one per file.

- [ ] **Step 4: Write the failing schema test**

```ts
it("cascades message deletion when a session is deleted", async () => {
  const s = await insertSession();
  await insertMessage(s.id);
  await db.delete(sessions).where(eq(sessions.id, s.id));
  expect(await db.select().from(messages)).toHaveLength(0);
});
```

- [ ] **Step 5: Run it** — expect PASS once migrations apply. Failure here means
      the cascade or the migration is wrong, which is exactly what this test is for.

- [ ] **Step 6: Wire the real `/readyz`** — `SELECT 1`, 503 on rejection.

- [ ] **Step 7: Commit** — `feat: add database schema and migrations`

---

## Task 3: Domain types, errors, error handler

**Files:**

- Create: `src/domain/types.ts`, `src/domain/errors.ts`,
  `src/plugins/error-handler.ts`, `src/schemas/common.schema.ts`
- Modify: `src/app.ts`
- Create: `test/integration/health.test.ts` (extended to cover the error envelope)

**Interfaces produced:**

```ts
// domain/types.ts
export type Role = "system" | "user" | "assistant";
export interface Session {
  id: string; title: string | null; systemPrompt: string | null; model: string;
  createdAt: Date; updatedAt: Date; lastMessageAt: Date | null;
}
export interface Message {
  id: string; sessionId: string; role: Role; content: string;
  model: string | null; createdAt: Date;
}
export interface Page<T> { data: T[]; nextCursor: string | null }

// domain/errors.ts
export abstract class AppError extends Error {
  abstract readonly status: number;
  abstract readonly code: string;
  constructor(message: string, readonly details?: Record<string, unknown>) { super(message); }
}
export class NotFoundError extends AppError   { status = 404; code: string }
export class ValidationError extends AppError { status = 400; code = "VALIDATION_ERROR" }
export class LlmUpstreamError extends AppError { status = 502; code = "LLM_UPSTREAM_ERROR" }
export class LlmTimeoutError extends AppError  { status = 504; code = "LLM_TIMEOUT" }
```

- [ ] **Step 1: Write the failing error-envelope test**

```ts
it("returns the standard envelope for an unknown route", async () => {
  const res = await app.inject({ method: "GET", url: "/v1/nope" });
  expect(res.statusCode).toBe(404);
  expect(res.json()).toMatchObject({
    error: { code: "NOT_FOUND", message: expect.any(String), requestId: expect.any(String) },
  });
});

it("maps a thrown NotFoundError onto its status and code", async () => {
  // route registered only in this test that throws new NotFoundError(...)
  expect(res.statusCode).toBe(404);
  expect(res.json().error.code).toBe("SESSION_NOT_FOUND");
});
```

- [ ] **Step 2: Run it** — FAIL, envelope is Fastify's default shape.

- [ ] **Step 3: Implement the error handler plugin**

`setErrorHandler` branches three ways: an `AppError` maps to its own
`status`/`code`; a Fastify validation error becomes 400 `VALIDATION_ERROR`;
anything else is logged at `error` and returned as 500 `INTERNAL_ERROR` with a
generic message — never the raw exception text. `setNotFoundHandler` produces the
same envelope. `requestId` comes from `request.id`.

`common.schema.ts` defines the matching TypeBox `ErrorResponse`, referenced by
every route so the OpenAPI document documents failures too.

- [ ] **Step 4: Run tests** — PASS.
- [ ] **Step 5: Commit** — `feat: add domain errors and unified error envelope`

---

## Task 4: Session repository

**Files:**

- Create: `src/repositories/session.repository.ts`
- Create: `test/integration/session.repository.test.ts`

**Interfaces produced:**

```ts
export interface CreateSessionInput {
  title?: string; systemPrompt?: string; model: string;
}
export class SessionRepository {
  constructor(private readonly db: Database) {}
  create(input: CreateSessionInput): Promise<Session>;
  findById(id: string): Promise<Session | null>;
  list(limit: number, cursor: string | null): Promise<Page<Session>>;
  delete(id: string): Promise<boolean>;                  // false when absent
  markActivity(id: string, at: Date, titleIfUnset: string | null): Promise<void>;
}
```

`markActivity` is one statement that sets `last_message_at` and fills `title`
only when it is still `NULL` — collapsing two writes on the hot path into one:

```sql
UPDATE sessions
   SET last_message_at = $2,
       title = COALESCE(title, $3)
 WHERE id = $1
```

- [ ] **Step 1: Write failing tests** — round-trip create/find; `findById` returns
      `null` for an unknown id; `list` orders by `last_message_at` descending with
      `NULL`s last; `list` paginates by cursor without repeating or skipping rows;
      `delete` returns `false` for an unknown id; `markActivity` does not overwrite
      an existing title.
- [ ] **Step 2: Run** — FAIL, module not found.
- [ ] **Step 3: Implement.** Ids via `uuidv7()`. Every method maps Drizzle rows to
      the `Session` domain type through one private `toDomain` function — routes and
      services must never see a raw row.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** — `feat: add session repository`

---

## Task 5: Message repository

**Files:**

- Create: `src/repositories/message.repository.ts`
- Create: `test/integration/message.repository.test.ts`

**Interfaces produced:**

```ts
export interface CreateMessageInput {
  sessionId: string; role: Role; content: string; model?: string | null;
}
export class MessageRepository {
  constructor(private readonly db: Database) {}
  create(input: CreateMessageInput): Promise<Message>;
  listBySession(sessionId: string, limit: number, before: string | null): Promise<Page<Message>>;
  listRecent(sessionId: string, limit: number): Promise<Message[]>;  // chronological
}
```

Both read methods scan `(session_id, id)` descending and reverse in memory, so the
caller always receives chronological order:

```sql
SELECT * FROM messages
 WHERE session_id = $1 AND ($2::uuid IS NULL OR id < $2)
 ORDER BY id DESC
 LIMIT $3
```

- [ ] **Step 1: Write failing tests** — chronological order within a page; `before`
      returns strictly older rows; `nextCursor` is `null` on the final page;
      `listRecent` returns the newest N in chronological order; messages from other
      sessions never leak in.

  One test earns its place specifically: insert two messages with an identical
  `created_at` and assert the order still matches insertion order. That is the
  regression guard for the "order by id, not created_at" invariant.

- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** — `feat: add message repository`

---

## Task 6: LLM provider port and adapters

**Files:**

- Create: `src/llm/provider.ts`, `src/llm/openai-compatible.provider.ts`,
  `src/llm/fake.provider.ts`, `src/llm/index.ts`
- Create: `test/unit/openai-compatible.provider.test.ts`

**Interfaces produced:**

```ts
// llm/provider.ts
export interface LlmMessage { role: Role; content: string }
export interface CompleteOptions { model: string; timeoutMs: number }
export interface LlmCompletion { content: string; model: string }
export interface LlmProvider {
  complete(messages: LlmMessage[], opts: CompleteOptions): Promise<LlmCompletion>;
}

// llm/fake.provider.ts
export class FakeProvider implements LlmProvider {
  constructor(opts?: { reply?: string; failWith?: Error; delayMs?: number });
  readonly calls: Array<{ messages: LlmMessage[]; opts: CompleteOptions }>;
}

// llm/index.ts
export function createLlmProvider(config: Config): LlmProvider;
```

`FakeProvider` records every call, which is what lets the service tests assert on
context assembly without reaching into private state.

- [ ] **Step 1: Write failing adapter tests** with a stubbed `fetch`
      (`vi.stubGlobal`), four cases:

  - a well-formed response resolves to `{ content, model }`
  - upstream 500 rejects with `LlmUpstreamError`
  - a request exceeding `timeoutMs` rejects with `LlmTimeoutError`
  - a 200 with an empty `choices` array rejects with `LlmUpstreamError` rather
    than returning `undefined`

  The last case matters because a malformed-but-successful response is the failure
  mode a naive adapter turns into a confusing downstream crash.

- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement `OpenAiCompatibleProvider`** on the `openai` SDK,
      constructed with `{ baseURL, apiKey, timeout, maxRetries }`. Catch
      `APIConnectionTimeoutError` → `LlmTimeoutError`; every other `APIError` →
      `LlmUpstreamError` carrying the upstream status in `details`. Never let a raw
      SDK error escape the adapter — that boundary is the whole point of the port.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** — `feat: add LLM provider port and OpenAI-compatible adapter`

---

## Task 7: Session service and routes

**Files:**

- Create: `src/services/session.service.ts`, `src/schemas/session.schema.ts`,
  `src/routes/session.routes.ts`, `src/plugins/swagger.ts`,
  `test/helpers/app.ts`, `test/integration/session.routes.test.ts`
- Modify: `src/app.ts`

**Interfaces produced:**

```ts
export class SessionService {
  constructor(sessions: SessionRepository, config: Config) {}
  create(input: { title?: string; systemPrompt?: string; model?: string }): Promise<Session>;
  get(id: string): Promise<Session>;          // throws NotFoundError
  list(limit: number, cursor: string | null): Promise<Page<Session>>;
  delete(id: string): Promise<void>;          // throws NotFoundError
}

// test/helpers/app.ts
export async function buildTestApp(overrides?: { llm?: LlmProvider }):
  Promise<{ app: FastifyInstance; llm: FakeProvider; db: Database }>;
```

`create` resolves the model default from `config.LLM_MODEL` here, at creation
time — see `docs/design.md` §3.

- [ ] **Step 1: Register swagger** — `@fastify/swagger` with OpenAPI 3.1 metadata
      plus `@fastify/swagger-ui` at `/docs`. Because every route declares TypeBox
      schemas, the document generates itself; nothing is hand-written.
- [ ] **Step 2: Write failing route tests** — create with and without optional
      fields; created session carries the configured default model; `GET` list is
      ordered and paginated; `GET` unknown id yields 404 `SESSION_NOT_FOUND` in the
      standard envelope; `DELETE` returns 204 then 404 on repeat; a rejected payload
      (empty title, `limit` above the maximum) yields 400 `VALIDATION_ERROR`.
- [ ] **Step 3: Run** — FAIL.
- [ ] **Step 4: Implement** the TypeBox schemas, the service, and the routes.
      Routes stay thin: validate, delegate, serialise. Register everything under a
      `/v1` prefix.
- [ ] **Step 5: Run** — PASS. Also fetch `/docs/json` and assert all four session
      paths appear, which keeps requirement 4 honest.
- [ ] **Step 6: Commit** — `feat: add session API with generated OpenAPI docs`

---

## Task 8: Chat service and message routes

The core of the brief. Everything before this exists to make this task small.

**Files:**

- Create: `src/services/chat.service.ts`, `src/schemas/message.schema.ts`,
  `src/routes/message.routes.ts`, `test/unit/chat.service.test.ts`,
  `test/integration/message.routes.test.ts`
- Modify: `src/app.ts`

**Interfaces produced:**

```ts
export class ChatService {
  constructor(
    sessions: SessionRepository,
    messages: MessageRepository,
    llm: LlmProvider,
    config: Config,
  ) {}
  history(sessionId: string, limit: number, before: string | null): Promise<Page<Message>>;
  send(sessionId: string, content: string): Promise<{ userMessage: Message; assistantMessage: Message }>;
}
```

`send` implements `docs/design.md` §4 exactly:

```ts
const session = await this.sessions.findById(sessionId);
if (session === null) throw new NotFoundError("SESSION_NOT_FOUND", ...);

// Committed on its own. Never inside a transaction spanning the LLM call:
// a rollback would discard the user's input, and holding a pooled connection
// across a multi-second network call exhausts the pool under concurrency.
const userMessage = await this.messages.create({ sessionId, role: "user", content });
await this.sessions.markActivity(sessionId, userMessage.createdAt, content.slice(0, 80));

const recent = await this.messages.listRecent(sessionId, this.config.CHAT_HISTORY_LIMIT);
const prompt: LlmMessage[] = [
  ...(session.systemPrompt !== null ? [{ role: "system" as const, content: session.systemPrompt }] : []),
  ...recent.map((m) => ({ role: m.role, content: m.content })),
];

const completion = await this.llm.complete(prompt, {
  model: session.model,
  timeoutMs: this.config.LLM_TIMEOUT_MS,
});

const assistantMessage = await this.messages.create({
  sessionId, role: "assistant", content: completion.content, model: completion.model,
});
await this.sessions.markActivity(sessionId, assistantMessage.createdAt, null);
return { userMessage, assistantMessage };
```

- [ ] **Step 1: Write failing unit tests** for `ChatService` with both repositories
      backed by the real test database and a `FakeProvider`:

  - the happy path persists exactly two messages in `user`, `assistant` order
  - **when the provider throws, the user message is still readable afterwards and
    no assistant row exists** — the invariant this whole design turns on
  - the prompt sent to the provider starts with the session's system prompt
  - context is truncated to `CHAT_HISTORY_LIMIT` and remains chronological
  - the session's title is set from the first user message and unchanged by the
    second

- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement `ChatService`.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Write failing route tests** —
      `POST /v1/sessions/:id/messages` returns 201 with both messages;
      posting to an unknown session returns 404;
      empty content returns 400;
      **a provider failure returns 502 `LLM_UPSTREAM_ERROR` whose body carries the
      persisted `userMessage.id`, and a follow-up `GET` on the history shows that
      message present**;
      a provider timeout returns 504;
      `GET /v1/sessions/:id/messages` paginates with `before`.
- [ ] **Step 6: Implement the routes and schemas.**
- [ ] **Step 7: Run the full suite** — `pnpm test` green, `pnpm lint` clean.
- [ ] **Step 8: Commit** — `feat: add chat endpoint with LLM integration`

---

## Task 9: Dockerization

**Files:**

- Create: `apps/server/Dockerfile`, `docker-compose.yml`, `.dockerignore`

- [ ] **Step 1: Write the multi-stage Dockerfile**

Base `node:22-alpine`. `deps` stage installs with a mounted pnpm store; `build`
stage compiles with tsup; `runtime` stage copies `dist/`, `drizzle/`, and
production `node_modules` only, then drops to the built-in `node` user. No
devDependencies and no TypeScript compiler in the final image.

- [ ] **Step 2: Write `docker-compose.yml`**

```yaml
services:
  db:
    image: postgres:16-alpine
    environment: [POSTGRES_PASSWORD, POSTGRES_DB]
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      retries: 10

  migrate:
    build: { context: ., dockerfile: apps/server/Dockerfile }
    command: ["node", "dist/db/migrate.js"]
    depends_on: { db: { condition: service_healthy } }
    env_file: [.env]

  api:
    build: { context: ., dockerfile: apps/server/Dockerfile }
    ports: ["3000:3000"]
    depends_on:
      db: { condition: service_healthy }
      migrate: { condition: service_completed_successfully }
    env_file: [.env]
```

`DATABASE_URL` inside compose addresses the database as `db`, not `localhost`.
Note this in `.env.example` next to the variable, because it is the single most
common way a first run fails.

- [ ] **Step 3: Verify end to end**

`docker compose up --build`, then `curl localhost:3000/readyz`, create a session,
post a message, and confirm a real reply comes back from NVIDIA. This is the only
step in the plan that requires a live API key.

- [ ] **Step 4: Commit** — `feat: dockerize api, database, and migrations`

---

## Task 10: README

**Files:** Modify `README.md`

- [ ] **Step 1: Write every section the brief requires**

  1. Architecture diagram — the Mermaid diagram from `docs/design.md` §2
  2. How to run — Docker path and local path, including obtaining an NVIDIA key
  3. Database schema and field design — the table from `docs/design.md` §3
  4. How the data model supports session and message queries — the query/plan
     table, plus why UUIDv7 and why `last_message_at` is denormalised
  5. API documentation — `/docs` when running, and a `curl` walkthrough of a full
     session so it can be read without booting anything
  6. How to run tests and the testing approach — the three layers and why the
     database is real while the LLM is faked
  7. Build vs. reuse — the three decisions from `docs/design.md` §9
  8. Known limitations — `docs/design.md` §10, stated plainly

- [ ] **Step 2: Verify the instructions from a clean checkout** — `git clean -xdn`
      to confirm nothing untracked is load-bearing, then follow the README's own
      steps.
- [ ] **Step 3: Commit** — `docs: write README covering setup, schema, and decisions`

---

## Self-review

**Spec coverage.** Requirement 1 → Tasks 4, 5, 7, 8. Requirement 2 → Task 6.
Requirement 3 → Task 2. Requirement 4 → Task 7 Step 1 and Task 10. Requirement 5 →
Task 9. Requirement 6 → present in every task, summarised in Task 10.
Requirement 7 → Task 10, sourced from `docs/design.md` §9. No gaps.

**Type consistency.** `Page<T>` is defined in Task 3 and used by Tasks 4, 5, 7, 8
with the same `{ data, nextCursor }` shape. `Session` and `Message` are defined
once in Task 3 and are the only types crossing the repository boundary.
`LlmProvider.complete` has one signature across Tasks 6 and 8. `markActivity` is
named identically in Tasks 4, 7, and 8.

**Ordering.** Every task depends only on tasks before it. Task 1 references
`Database` and `LlmProvider` before they exist; it stubs both and Tasks 2 and 6
substitute the real types.

**Risks.** Testcontainers startup dominates suite runtime — mitigated by a shared
container via `globalSetup`. Drizzle's index-builder API has moved between minor
versions, so Task 2 Step 2 reads the generated SQL rather than trusting the
builder. Task 9 Step 3 is the only step needing a live API key; the entire test
suite stays offline.
