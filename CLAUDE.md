# llm-chat-backend

A chat backend service supporting multiple conversation sessions, backed by an LLM.
`docs/design.md` holds the rationale behind the decisions summarised here.

## Stack

- Node.js 22 (ESM only), TypeScript strict
- pnpm 9 workspace (`apps/*`) + Turborepo
- Fastify + TypeBox (`@fastify/type-provider-typebox`) + `@fastify/swagger`
- PostgreSQL 16 + Drizzle ORM + drizzle-kit migrations
- Vitest + Testcontainers
- Docker Compose: `db`, `migrate`, `api`

Python mapping: Fastify≈FastAPI, TypeBox≈pydantic, Drizzle≈SQLAlchemy,
drizzle-kit≈alembic, Vitest≈pytest. There is no venv — `node_modules` is already
project-local.

## Commands

Run from the repo root.

| Task            | Command                             |
| --------------- | ----------------------------------- |
| Install         | `pnpm install`                      |
| Dev server      | `pnpm dev`                          |
| Build           | `pnpm build`                        |
| Lint (autofix)  | `pnpm lint`                         |
| Format          | `pnpm format`                       |
| Tests           | `pnpm test` (needs a Docker daemon) |
| Full stack      | `docker compose up --build`         |
| Generate migration | `pnpm --filter server db:generate` |

## Layout

```
apps/server/src/
  index.ts        entrypoint: load config, build app, listen
  app.ts          buildApp(deps) -> FastifyInstance, does NOT listen
  config.ts       validates process.env at boot, throws on missing vars
  db/             drizzle schema, client, migration runner
  domain/         shared types and the AppError hierarchy
  repositories/   all SQL lives here
  services/       orchestration; no SQL, no HTTP
  llm/            LlmProvider port + implementations
  routes/         thin: parse, delegate, serialise
  schemas/        TypeBox request/response schemas (also feed OpenAPI)
  plugins/        error handler, swagger
apps/server/test/ unit/ and integration/
```

## Architecture rules

- **Dependencies point inward:** routes → services → repositories. Never skip a
  layer, never reverse. SQL only in `repositories/`, HTTP only in `routes/`.
- **`buildApp()` never calls `listen()`.** Tests use `app.inject()`; only
  `index.ts` binds a port.
- **External services sit behind a port.** `LlmProvider` has two implementations:
  `OpenAiCompatibleProvider` (real) and `FakeProvider` (tests). Adding a provider
  must not require touching services or routes.
- **One TypeBox schema per payload**, reused as runtime validator, TS type, and
  OpenAPI definition. Never hand-write OpenAPI.

## Invariants

Do not change these without updating `docs/design.md`.

- **Never hold a DB transaction open across an LLM call.** In
  `POST /v1/sessions/:id/messages` the user message is inserted and committed
  _before_ the provider is invoked. If the LLM fails, the user message survives and
  the endpoint returns 502 carrying its id.
- **Primary keys are UUIDv7**, not v4. They are time-sortable, which is what lets
  `(session_id, id)` serve both ordered history reads and keyset pagination.
- **Order messages by `id`, never by `created_at`.** Two messages in one exchange
  can land in the same millisecond.
- **`sessions.last_message_at` is deliberately denormalised** so listing sessions
  never aggregates over `messages`. Every path that appends a message updates it.
  It is `NOT NULL` (default `now()`): a nullable sort key cannot participate in a
  correct keyset cursor, and a brand-new session belongs at the top of the list.
- **Pagination is keyset, never OFFSET.** A cursor over a non-unique sort key
  must carry the id as a tiebreaker, or rows sharing a value are dropped at the
  page boundary. See `repositories/cursor.ts`.

## Code conventions

Several ESLint rules are errors and bite constantly:

- `@typescript-eslint/strict-boolean-expressions` — no truthiness shortcuts. Write
  `if (s !== "")`, `if (o !== null)`, `if (xs.length > 0)`, not `if (s)`.
- `@typescript-eslint/no-explicit-any` — use `unknown` and narrow.
- `eqeqeq: always` — `===` / `!==` only; even `== null` is rejected, so compare
  against `null` and `undefined` explicitly.
- `no-console` — use the Fastify logger (`app.log`, `request.log`).
- `eslint-plugin-import-esm` — relative imports need the `.js` extension even in
  TypeScript sources: `import { x } from "./foo.js"`.

Also:

- Throw typed errors from `domain/errors.ts`; the error-handler plugin maps them to
  status codes. Routes never build error responses by hand.
- Error responses are always `{ error: { code, message, requestId } }`.
- Repository methods take and return domain types, not raw Drizzle row shapes.

## Environment

`.env.example` is committed and is the source of truth for the variable list;
`.env` and `.env.test` are gitignored. Node 22 loads them natively via
`--env-file` — do not add `dotenv`.

Inside Docker, `DATABASE_URL` must use host `db` (the compose service name), not
`localhost`.

`config.ts` validates every variable at startup and fails loudly. Read config
through it; never touch `process.env` elsewhere.

## Testing

- Integration tests are the primary layer: real Postgres via Testcontainers, routes
  driven through `app.inject()`, `FakeProvider` injected for the LLM.
- Unit tests cover the LLM adapter (stubbed fetch: success, timeout, upstream 5xx)
  and `ChatService` (the LLM-failure path, history truncation).
- **Tests never make network calls and never need an API key.**
- Each test gets a clean database; never rely on ordering between tests.

## Scope

Requirements 1–7 of the brief. Bonuses (streaming, local LLM, public deployment)
are out of scope for now, but the `LlmProvider` port is designed so they can be
added without restructuring.

Repo artifacts — README, `docs/`, this file, code comments — are written in English.
