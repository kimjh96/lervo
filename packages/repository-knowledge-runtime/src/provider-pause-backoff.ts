import type { DatabaseSync } from "node:sqlite";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LONGEST_DELAY_MS = 24 * HOUR_MS;
/**
 * How many tries agents' answers bring forward in one pause (ADR-1082). They are few, so answers
 * of another account cannot spend the admission-probe budget that the hourly tries live on.
 */
const ANSWERED_TRIES = 3;

/** What a kept pause says about when to try its provider again. */
export interface ProviderPauseTimes {
  observed_at?: unknown;
  /** The hourly schedule: how many tries it made, and when it made the last one. */
  last_reprobe_at?: unknown;
  reprobe_attempts?: unknown;
  /** The first normal end of an agent's turn after the last refusal, and the tries it brought. */
  answered_at?: unknown;
  answered_tries?: unknown;
  last_answered_try_at?: unknown;
}

/** The part of a pause that one try changes. */
interface ProviderPauseTries {
  attempts: number;
  lastReprobeAt: number | null;
  answeredTries: number;
  lastAnsweredTryAt: number | null;
}

/** One claimed try: what the pause held before it, so a try that made no call can go back. */
export interface PauseReprobeClaim {
  provider: "codex" | "claude";
  before: ProviderPauseTries;
  after: ProviderPauseTries;
}

const time = (value: unknown) => (typeof value === "number" ? value : null);

function triesOf(pause: ProviderPauseTimes): ProviderPauseTries {
  return {
    attempts: Math.min(32, Math.max(0, Number(pause.reprobe_attempts ?? 0))),
    lastReprobeAt: time(pause.last_reprobe_at),
    answeredTries: Number(pause.answered_tries ?? 0),
    lastAnsweredTryAt: time(pause.last_answered_try_at),
  };
}

/** The last time the provider was seen refusing: the failure itself, or a later try. */
function refusedAt(pause: ProviderPauseTimes): number {
  const { lastReprobeAt, lastAnsweredTryAt } = triesOf(pause);
  return Math.max(Number(pause.observed_at), lastReprobeAt ?? 0, lastAnsweredTryAt ?? 0);
}

/** Whether an answer at `answeredAt` is the first after the last refusal and can still bring a try. */
export function providerPauseTakesAnswer(pause: ProviderPauseTimes, answeredAt: number): boolean {
  const refused = refusedAt(pause);
  return (
    triesOf(pause).answeredTries < ANSWERED_TRIES &&
    answeredAt > refused &&
    Number(pause.answered_at ?? 0) <= refused
  );
}

/** An hour after the native failure, then twice as long after each hourly try, up to a day. */
function hourlyTryAt(pause: ProviderPauseTimes): number {
  const { attempts, lastReprobeAt } = triesOf(pause);
  const anchor = lastReprobeAt ?? Number(pause.observed_at);
  return anchor + Math.min(LONGEST_DELAY_MS, HOUR_MS * 2 ** attempts);
}

/** A minute after the last refusal an agent answered after, then two and four; then never. */
function answeredTryAt(pause: ProviderPauseTimes): number {
  const { answeredTries } = triesOf(pause);
  const refused = refusedAt(pause);
  if (answeredTries >= ANSWERED_TRIES || Number(pause.answered_at ?? 0) <= refused) return Infinity;
  return refused + MINUTE_MS * 2 ** answeredTries;
}

/**
 * When a pause with no known end is tried again: at the hourly schedule, or earlier when an agent's
 * turn on the provider ended as it should after the last refusal. The two schedules are counted
 * apart, so a try an answer brought never puts an hourly one off (ADR-1082).
 */
export function providerPauseReprobeAt(pause: ProviderPauseTimes): number {
  return Math.min(hourlyTryAt(pause), answeredTryAt(pause));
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

/** Counts one due try on the schedule that brought it, and keeps what an unused release returns. */
export function claimPauseReprobe(
  db: DatabaseSync,
  input: { provider: "codex" | "claude"; pause: ProviderPauseTimes; now: number },
): PauseReprobeClaim {
  const before = triesOf(input.pause);
  const after =
    hourlyTryAt(input.pause) <= input.now
      ? { ...before, attempts: Math.min(32, before.attempts + 1), lastReprobeAt: input.now }
      : { ...before, answeredTries: before.answeredTries + 1, lastAnsweredTryAt: input.now };
  changeTries(db, input.provider, before, after);
  return { provider: input.provider, before, after };
}

/** Gives a claimed try that made no call back, unless the pause has changed since. */
export function returnPauseReprobe(db: DatabaseSync, claim: PauseReprobeClaim): void {
  changeTries(db, claim.provider, claim.after, claim.before);
}
