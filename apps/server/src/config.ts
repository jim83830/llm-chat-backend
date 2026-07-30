import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

/**
 * The complete set of environment variables this service reads.
 *
 * This module is the only place in the codebase that touches `process.env`.
 * Everything else receives a validated `Config` object, so a missing or
 * malformed variable fails at startup with a readable message rather than
 * surfacing as `undefined` deep inside a request handler.
 */
const EnvSchema = Type.Object({
  PORT: Type.Number({ default: 3000, minimum: 1, maximum: 65_535 }),

  NODE_ENV: Type.Union(
    [Type.Literal("development"), Type.Literal("test"), Type.Literal("production")],
    { default: "development" },
  ),

  DATABASE_URL: Type.String({
    minLength: 1,
    description: "PostgreSQL connection string. Inside Docker the host is `db`, not `localhost`.",
  }),

  LLM_BASE_URL: Type.String({
    minLength: 1,
    description: "Base URL of an OpenAI-compatible API.",
  }),
  LLM_API_KEY: Type.String({ minLength: 1 }),
  LLM_MODEL: Type.String({
    minLength: 1,
    description: "Default model for sessions that do not name one.",
  }),
  LLM_TIMEOUT_MS: Type.Number({ default: 30_000, minimum: 1_000 }),

  CHAT_HISTORY_LIMIT: Type.Number({
    default: 20,
    minimum: 1,
    maximum: 200,
    description: "How many recent messages are replayed to the model as context.",
  }),
});

export type Config = Static<typeof EnvSchema>;

/**
 * Validate an environment and return typed configuration.
 *
 * Environment variables arrive as strings, so the order matters: drop unknown
 * keys, fill in defaults, coerce strings to their declared types, then check.
 *
 * @throws Error naming every variable that is missing or malformed.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cleaned = Value.Clean(EnvSchema, { ...env });
  const withDefaults = Value.Default(EnvSchema, cleaned);
  const candidate = Value.Convert(EnvSchema, withDefaults);

  if (!Value.Check(EnvSchema, candidate)) {
    const problems = [...Value.Errors(EnvSchema, candidate)]
      .map((error) => `  - ${error.path.replace(/^\//, "")}: ${error.message}`)
      .join("\n");

    throw new Error(
      `Invalid environment configuration:\n${problems}\n` +
        "See .env.example for the full list of variables.",
    );
  }

  return candidate;
}
