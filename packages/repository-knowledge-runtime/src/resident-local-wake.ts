// The local, time-based part of the resident's fence: what falls due on this host by the clock
// rather than by a change (ADR-0595, ADR-0597, ADR-0727). The fingerprint reads it before a cycle;
// ADR-0727 reads it again after a cycle, so a due time the cycle itself wrote is not lost.
import { lstatSync } from "node:fs";
import { resolve } from "node:path";

import { freshnessUsagePauseEndsAt } from "./freshness-usage-pause.js";
import {
  readCaptureExchangeWait,
  type CaptureExchangeWait,
} from "./instruction-capture-exchange-wait.js";
import { nextUtcDayAt, observePracticeSchedule } from "./practice-schedule.js";
import { PRACTICE_ROOT } from "./practice-store.js";
import { terminalSkillQueueDueAt } from "./terminal-skill-queue.js";

/** The earlier of two optional moments. */
export function earliestMoment(left: number | null, right: number | null): number | null {
  return left === null ? right : right === null ? left : Math.min(left, right);
}

function stateIdentity(path: string): string[] | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    return [stat.size.toString(), stat.mtimeNs.toString(), stat.ctimeNs.toString()];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface ResidentLocalWake {
  /** What in the practice state is due now, or the unreadable state's identity (ADR-0602). */
  practiceDue: unknown;
  /** The earliest local moment a time-based stage falls due; may already have passed. */
  localWakeAt: number | null;
  exchange: CaptureExchangeWait;
}

export function residentLocalWake(root: string, now: number, offset: number): ResidentLocalWake {
  // ADR-0595: practice enters the fence by what is due, not by a 30-minute clock window.
  // ADR-0602: an unreadable schedule enters by the state file's identity, so the full cycle,
  // whose practice stage reports the invalid state, runs once for it and again when it is
  // rewritten, with no clock window to wake for.
  let practiceDue: unknown;
  let practiceWakeAt: number | null;
  try {
    const schedule = observePracticeSchedule(root, now, offset);
    practiceDue = schedule.dueDigest;
    practiceWakeAt = schedule.nextDueAt;
  } catch {
    practiceDue = ["unreadable", stateIdentity(resolve(root, PRACTICE_ROOT, "state.json"))];
    practiceWakeAt = null;
  }
  // ADR-0727: queued terminal skill turns and a record's quiet time fall due by time, not by arrival.
  const exchange = readCaptureExchangeWait(root);
  const localWakeAt = [
    nextUtcDayAt(now, offset),
    freshnessUsagePauseEndsAt(root, now),
    terminalSkillQueueDueAt(root),
    exchange.releaseAt,
  ].reduce(earliestMoment, practiceWakeAt);
  return { practiceDue, localWakeAt, exchange };
}

/** The local due moment alone, as the loop reads it after a cycle (ADR-0727). */
export function residentLocalWakeAt(root: string, offset: number): number | null {
  return residentLocalWake(root, Date.now(), offset).localWakeAt;
}
