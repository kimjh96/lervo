const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LONGEST_DELAY_MS = 24 * HOUR_MS;
/**
 * How many tries agents' answers bring forward in one pause (ADR-1082). They are few, so answers
 * of another account cannot spend the admission-probe budget that the hourly tries live on.
 */
const ANSWERED_TRIES = 3;
/** The hourly count stops here; the longest delay is reached long before it. */
const MOST_COUNTED_ATTEMPTS = 32;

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
export interface ProviderPauseTries {
  attempts: number;
  lastReprobeAt: number | null;
  answeredTries: number;
  lastAnsweredTryAt: number | null;
}

const time = (value: unknown) => (typeof value === "number" ? value : null);

/** The tries a kept pause counts, with an older row's missing fields read as none made. */
export function providerPauseTries(pause: ProviderPauseTimes): ProviderPauseTries {
  return {
    attempts: Math.max(0, Number(pause.reprobe_attempts ?? 0)),
    lastReprobeAt: time(pause.last_reprobe_at),
    answeredTries: Number(pause.answered_tries ?? 0),
    lastAnsweredTryAt: time(pause.last_answered_try_at),
  };
}

/** The last time the provider was seen refusing: the failure itself, or a later try. */
function refusedAt(pause: ProviderPauseTimes): number {
  const { lastReprobeAt, lastAnsweredTryAt } = providerPauseTries(pause);
  return Math.max(Number(pause.observed_at), lastReprobeAt ?? 0, lastAnsweredTryAt ?? 0);
}

/** Whether an answer at `answeredAt` is the first after the last refusal and can still bring a try. */
export function providerPauseTakesAnswer(pause: ProviderPauseTimes, answeredAt: number): boolean {
  const refused = refusedAt(pause);
  return (
    providerPauseTries(pause).answeredTries < ANSWERED_TRIES &&
    answeredAt > refused &&
    Number(pause.answered_at ?? 0) <= refused
  );
}

/** An hour after the native failure, then twice as long after each hourly try, up to a day. */
function hourlyTryAt(pause: ProviderPauseTimes): number {
  const { attempts, lastReprobeAt } = providerPauseTries(pause);
  const anchor = lastReprobeAt ?? Number(pause.observed_at);
  return anchor + Math.min(LONGEST_DELAY_MS, HOUR_MS * 2 ** attempts);
}

/** A minute after the last refusal an agent answered after, then two and four; then never. */
function answeredTryAt(pause: ProviderPauseTimes): number {
  const { answeredTries } = providerPauseTries(pause);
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

/** The tries after a due one at `now`, counted on the schedule that brought it. */
export function providerPauseTriesAfter(
  pause: ProviderPauseTimes,
  now: number,
): ProviderPauseTries {
  const before = providerPauseTries(pause);
  return hourlyTryAt(pause) <= now
    ? {
        ...before,
        attempts: Math.min(MOST_COUNTED_ATTEMPTS, before.attempts + 1),
        lastReprobeAt: now,
      }
    : { ...before, answeredTries: before.answeredTries + 1, lastAnsweredTryAt: now };
}
