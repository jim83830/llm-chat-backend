import type { Config } from "../config.js";
import { NotFoundError } from "../domain/errors.js";
import type { Page, Session } from "../domain/types.js";
import type { SessionRepository } from "../repositories/session.repository.js";

export interface CreateSessionInput {
  title?: string;
  systemPrompt?: string;
  model?: string;
}

export function sessionNotFound(id: string): NotFoundError {
  return new NotFoundError("SESSION_NOT_FOUND", `No session with id ${id}.`);
}

/**
 * Session lifecycle. Knows the workflow; knows nothing about SQL or HTTP.
 */
export class SessionService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly config: Config,
  ) {}

  /**
   * The model default is resolved here, at creation time, and stored on the
   * row. Resolving it per-request instead would silently change an existing
   * conversation's model whenever the server's configuration changed — so a
   * session's history would span two models with no record of it.
   */
  async create(input: CreateSessionInput): Promise<Session> {
    return this.sessions.create({
      title: input.title,
      systemPrompt: input.systemPrompt,
      model: input.model ?? this.config.LLM_MODEL,
    });
  }

  async get(id: string): Promise<Session> {
    const session = await this.sessions.findById(id);
    if (session === null) {
      throw sessionNotFound(id);
    }
    return session;
  }

  async list(limit: number, cursor: string | null): Promise<Page<Session>> {
    return this.sessions.list(limit, cursor);
  }

  /** Messages are removed by the foreign key cascade, not by this method. */
  async delete(id: string): Promise<void> {
    const deleted = await this.sessions.delete(id);
    if (!deleted) {
      throw sessionNotFound(id);
    }
  }
}
