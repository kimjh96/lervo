// ADR-0959: when the resident reads the day's workflow runs for the daily owner rule report. It
// runs beside full cycles and takes no admission: it only asks GitHub and keeps what it answered,
// so no other repository waits for it. The end of a reading wakes the cycle whose report waits.
import {
  ownerRuleCiReadingDueAt,
  runOwnerRuleCiReading,
  type OwnerRuleCiReadingOutcome,
} from "./owner-rule-ci-reading.js";
import { ownerRuleCiUnread } from "./owner-rule-ci-unread.js";
import { retentionFailureBackoff, retentionStartDelay } from "./resident-retention.js";

export interface ResidentCiReading {
  /** One reading at a time; a call while one runs joins it. */
  run(): Promise<void>;
  /** Arms the next reading: at once when a report waits for one, else when the next day is due. */
  arm(): Promise<void>;
  settled(): Promise<void>;
}

export function residentCiReading(input: {
  read: () => Promise<OwnerRuleCiReadingOutcome>;
  dueAt: (now: number) => Promise<number>;
  /** ADR-0561: a held repository takes no effect; its release runs a cycle, which arms again. */
  held: () => Promise<boolean>;
  setDeadline: (at: number) => void;
  /** Starts the cycle that writes the report the reading was for. */
  onSettled: () => void;
  onFailure: (error: unknown) => void;
  stopped: () => boolean;
  now?: () => number;
  startDelay?: () => number;
}): ResidentCiReading {
  const now = input.now ?? Date.now;
  const startDelay = input.startDelay ?? (() => retentionStartDelay());
  let running: Promise<void> | null = null;
  let retryAt = 0;
  let failures = 0;
  const failed = (error: unknown, by = Infinity) => {
    failures = Math.min(failures + 1, 64);
    // The last try falls on the moment the report stops waiting: it ends the reading either way.
    retryAt = Math.min(now() + retentionFailureBackoff(failures), by);
    input.onFailure(error);
    input.setDeadline(retryAt);
  };
  const reading = async () => {
    try {
      if (await input.held()) return;
      const outcome = await input.read();
      if (input.stopped() || outcome.status === "stopped") return;
      if (outcome.status === "failed")
        return failed(
          new Error(`The day's CI runs were not read. ${ownerRuleCiUnread(outcome.code).reason}`),
          outcome.by,
        );
      failures = 0;
      if (outcome.status === "settled") input.onSettled();
      else input.setDeadline(outcome.at);
    } catch (error) {
      if (!input.stopped()) failed(error);
    }
  };
  return {
    run() {
      running ??= reading().finally(() => {
        running = null;
      });
      return running;
    },
    async arm() {
      if (running !== null) return;
      const at = await input.dueAt(now());
      // A reading that started meanwhile arms what follows it.
      if (input.stopped() || running !== null) return;
      input.setDeadline(Math.max(at, at <= now() ? now() + startDelay() : at, retryAt));
    },
    settled: () => running ?? Promise.resolve(),
  };
}

/** The resident's composition: the checkout's own rules, workflows, and forge. */
export function startResidentCiReading(input: {
  root: string;
  signal: AbortSignal;
  held: () => Promise<boolean>;
  setDeadline: (at: number) => void;
  onSettled: () => void;
  onFailure: (error: unknown) => void;
}): ResidentCiReading {
  const stopped = () => input.signal.aborted;
  return residentCiReading({
    ...input,
    stopped,
    read: () => runOwnerRuleCiReading({ root: input.root, now: Date.now, stopped }),
    dueAt: (now) => ownerRuleCiReadingDueAt(input.root, now),
  });
}
