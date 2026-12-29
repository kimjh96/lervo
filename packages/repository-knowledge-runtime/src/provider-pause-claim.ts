import type { DatabaseSync } from "node:sqlite";

import {
  providerPauseTries,
  providerPauseTriesAfter,
  type ProviderPauseTimes,
  type ProviderPauseTries,
} from "./provider-pause-backoff.js";

/** One claimed try: what the pause held before it, so a try that made no call can go back. */
export interface PauseReprobeClaim {
  provider: "codex" | "claude";
  before: ProviderPauseTries;
  after: ProviderPauseTries;
}

const CHANGE_TRIES = `UPDATE provider_pauses
  SET reprobe_attempts=?, last_reprobe_at=?, answered_tries=?, last_answered_try_at=?
  WHERE provider=? AND reset_at IS NULL AND reprobe_attempts=? AND last_reprobe_at IS ?
    AND answered_tries=? AND last_answered_try_at IS ?`;

/** Changes a pause's tries only while it still holds the ones this change starts from. */
function changeTries(
  db: DatabaseSync,
  provider: "codex" | "claude",
  from: ProviderPauseTries,
  to: ProviderPauseTries,
): void {
  const values = (tries: ProviderPauseTries) =>
    [tries.attempts, tries.lastReprobeAt, tries.answeredTries, tries.lastAnsweredTryAt] as const;
  db.prepare(CHANGE_TRIES).run(...values(to), provider, ...values(from));
}

/** Stores one due try of a pause, and keeps what an unused release returns. */
export function claimPauseReprobe(
  db: DatabaseSync,
  input: { provider: "codex" | "claude"; pause: ProviderPauseTimes; now: number },
): PauseReprobeClaim {
  const before = providerPauseTries(input.pause);
  const after = providerPauseTriesAfter(input.pause, input.now);
  changeTries(db, input.provider, before, after);
  return { provider: input.provider, before, after };
}

/** Gives a claimed try that made no call back, unless the pause has changed since. */
export function returnPauseReprobe(db: DatabaseSync, claim: PauseReprobeClaim): void {
  changeTries(db, claim.provider, claim.after, claim.before);
}
