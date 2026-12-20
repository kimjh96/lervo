import { convergenceStopShownEventSchemaVersion } from "@lervo/event-contract";

import {
  HEALTH_ACTIVITY_WINDOW_MS,
  recordedConvergenceStops,
  type HealthEventHistory,
  type RecordedStop,
} from "./repository-health-events.js";

/** ADR-0852 decision 7: the longest stop is counted over the last seven days. */
export const LONGEST_STOP_WINDOW_MS = 7 * 86_400_000;

export interface StopReporting {
  /** The first turn prepared during the stop that carried a convergence stop line. */
  reportedAt: string | null;
  unreportedMilliseconds: number;
}

export interface LongestRecentStop {
  stop: RecordedStop;
  durationMilliseconds: number;
  /** Null when the event stream cannot say whether the stop was shown. */
  reporting: StopReporting | null;
}

/** The longest stop that ended in the last seven days or is still open, or null when none did. */
export function longestRecentStop(
  history: HealthEventHistory,
  now: Date,
): LongestRecentStop | null {
  const end = (stop: RecordedStop) => Date.parse(stop.until ?? now.toISOString());
  const recent = recordedConvergenceStops(history, now).filter(
    (stop) => end(stop) >= now.getTime() - LONGEST_STOP_WINDOW_MS,
  );
  const duration = (stop: RecordedStop) => Math.max(0, end(stop) - Date.parse(stop.since));
  const longest = recent.sort((left, right) => duration(right) - duration(left))[0];
  if (longest === undefined) return null;
  return {
    stop: longest,
    durationMilliseconds: duration(longest),
    reporting: stopReporting(history, longest, end(longest), now),
  };
}

/**
 * A stop counts as shown from the first turn prepared during it whose context carried a
 * convergence stop line. The line names knowledge as stopped, so it is about every stop open then.
 * The stream cannot say, so the result is null, when the stop began before the retained turns or
 * a turn before the first shown one was written below schema 27, which records no line.
 */
export function stopReporting(
  history: HealthEventHistory,
  stop: RecordedStop,
  endMilliseconds: number,
  now: Date,
): StopReporting | null {
  const since = Date.parse(stop.since);
  if (since < now.getTime() - HEALTH_ACTIVITY_WINDOW_MS) return null;
  const turns = history.events
    .filter((event) => event.type === "terminal.context.prepared")
    .map((event) => ({ event, at: Date.parse(event.occurredAt) }))
    .filter(({ at }) => at >= since && at <= endMilliseconds)
    .sort((left, right) => left.at - right.at);
  for (const { event, at } of turns) {
    if (event.schemaVersion < convergenceStopShownEventSchemaVersion) return null;
    if ((event.payload as { convergenceStopShown?: unknown }).convergenceStopShown !== undefined)
      return { reportedAt: event.occurredAt, unreportedMilliseconds: at - since };
  }
  return { reportedAt: null, unreportedMilliseconds: endMilliseconds - since };
}
