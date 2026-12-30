import { AsyncLocalStorage } from "node:async_hooks";

/**
 * How long one Git process may run when nobody named a limit: a command that a person or an agent
 * waits for. On a busy machine Git answers late, and a late answer is better than a refusal.
 */
const COMMAND_GIT_ANSWER_LIMIT_MS = 15_000;

const limits = new AsyncLocalStorage<number>();

/**
 * Runs `run` with `limitMs` for every question it asks Git about where a checkout belongs, however
 * deep the question is asked. A terminal hook asks for several checkouts, some more than once, and
 * must end within its own deadline, which the readers below it do not know.
 */
export function withGitAnswersWithin<T>(limitMs: number, run: () => Promise<T>): Promise<T> {
  return limits.run(limitMs, run);
}

/** The limit of the surrounding run, or the one of a command. */
export function gitAnswerLimitMs(): number {
  return limits.getStore() ?? COMMAND_GIT_ANSWER_LIMIT_MS;
}
