const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LONGEST_DELAY_MS = 24 * HOUR_MS;

/** What a kept pause says about when to try its provider again. */
export interface ProviderPauseTimes {
  observed_at?: unknown;
  last_reprobe_at?: unknown;
  reprobe_attempts?: unknown;
  answered_at?: unknown;
}

/** The last time the provider was seen refusing: the failure itself, or a later attempt. */
export function providerPauseRefusedAt(pause: ProviderPauseTimes): number {
  return Math.max(Number(pause.observed_at), Number(pause.last_reprobe_at ?? 0));
}

/**
 * When a pause with no known end is tried again: an hour after the native failure, then twice as
 * long after each attempt, up to a day. Once an agent's turn on the provider ended as it should
 * after the last refusal, the delay counts from a minute instead (ADR-1082). It still doubles, so
 * answers of another account cannot make the host try every minute.
 */
export function providerPauseReprobeAt(pause: ProviderPauseTimes): number {
  const attempts = Math.min(32, Math.max(0, Number(pause.reprobe_attempts ?? 0)));
  const anchor = Number(pause.last_reprobe_at ?? pause.observed_at);
  const answered = Number(pause.answered_at ?? 0) > providerPauseRefusedAt(pause);
  return anchor + Math.min(LONGEST_DELAY_MS, (answered ? MINUTE_MS : HOUR_MS) * 2 ** attempts);
}
