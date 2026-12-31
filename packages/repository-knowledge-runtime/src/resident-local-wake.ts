// The local, time-based part of the resident's fence: what falls due on this host by the clock
// rather than by a change (ADR-0595, ADR-0597, ADR-0727). The fingerprint reads it before a cycle;
// ADR-0727 reads it again after a cycle, so a due time the cycle itself wrote is not lost.
import { freshnessUsagePauseEndsAt } from "./freshness-usage-pause.js";
import {
  readCaptureExchangeWait,
  type CaptureExchangeWait,
} from "./instruction-capture-exchange-wait.js";
import { terminalSkillQueueDueAt } from "./terminal-skill-queue.js";

/** The earlier of two optional moments. */
export function earliestMoment(left: number | null, right: number | null): number | null {
  return left === null ? right : right === null ? left : Math.min(left, right);
}

const DAY = 86_400_000;

/**
 * The next UTC day boundary, when the daily terminal skill usage window rolls over, delayed by
 * the resident's wake offset (ADR-0597).
 */
export function nextUtcDayAt(now: number, offsetMilliseconds = 0): number {
  return (Math.floor((now - offsetMilliseconds) / DAY) + 1) * DAY + offsetMilliseconds;
}

export interface ResidentLocalWake {
  /** The earliest local moment a time-based stage falls due; may already have passed. */
  localWakeAt: number | null;
  exchange: CaptureExchangeWait;
}

export function residentLocalWake(root: string, now: number, offset: number): ResidentLocalWake {
  // ADR-0727: queued terminal skill turns and a record's quiet time fall due by time, not by arrival.
  const exchange = readCaptureExchangeWait(root);
  const localWakeAt = [
    nextUtcDayAt(now, offset),
    freshnessUsagePauseEndsAt(root, now),
    terminalSkillQueueDueAt(root),
    exchange.releaseAt,
  ].reduce(earliestMoment, null);
  return { localWakeAt, exchange };
}

/** The local due moment alone, as the loop reads it after a cycle (ADR-0727). */
export function residentLocalWakeAt(root: string, offset: number): number | null {
  return residentLocalWake(root, Date.now(), offset).localWakeAt;
}
