import { setTimeout as sleep } from "node:timers/promises";

import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { update, wakeWaiters } from "./full-cycle-admission-queue.js";
import { identifiedFailure } from "./full-cycle-admission-store.js";

/** A holder renews this often, or ten times per lease when its lease is shorter. */
const RENEW_MILLISECONDS = 60_000;
/**
 * ADR-0577: how long `confirm()` retries lock contention before it answers `unconfirmed`. One
 * attempt can wait out the 5-second busy timeout, and ADR-0576 saw convoys outlast it, so the
 * budget allows several attempts. It is measured on the monotonic clock, because the answer must
 * not depend on a wall clock that can step back.
 */
const CONFIRM_CONTENTION_WAIT_MILLISECONDS = 30_000;

/**
 * - `held`: this holder still holds the admission.
 * - `lost`: another holder was admitted after this lease lapsed. A loss is final.
 * - `unconfirmed`: lock contention outlasted the retry budget, so neither is proven.
 */
export type FullCycleAdmissionConfirmation = "held" | "lost" | "unconfirmed";

/**
 * The holder row of one admission from the moment it was admitted: it renews the lease on a timer
 * until the admission is lost or released, records the holder's step, and gives the slot back.
 */
export function holdFullCycleAdmission(input: {
  directory: string;
  nonce: string;
  admittedAt: number;
  leaseMilliseconds: number;
  pollMilliseconds: number;
  /** `confirm()` retries lock contention this long; 30 seconds when unset. */
  confirmContentionWaitMilliseconds: number | undefined;
  /** `release()` retries lock contention this long; until the lease lapses when unset. */
  releaseContentionWaitMilliseconds: number | undefined;
  /** Runs once the release ended, before any waiter is woken; also when the release failed. */
  onEnd: () => void;
}): {
  recordStep(step: string, since: number): Promise<void>;
  confirm(): Promise<FullCycleAdmissionConfirmation>;
  release(): Promise<void>;
} {
  const { directory, nonce, admittedAt, leaseMilliseconds } = input;
  /** The latest expiry this holder wrote and saw applied; the row never holds an earlier one. */
  let expiresAt = admittedAt + leaseMilliseconds;
  let lost = false;
  let released = false;
  // ADR-0577: renewal matches this holder's nonce. Zero changed rows mean another holder was
  // admitted after this lease lapsed, so the admission is lost for good. `max` keeps a slower
  // renewal from shortening a later one. Lock contention leaves the answer open.
  const renew = async (): Promise<"held" | "lost" | "contended"> => {
    if (lost || released) return "lost";
    const renewed = Date.now() + leaseMilliseconds;
    let changes: number;
    try {
      changes = await update(
        directory,
        "UPDATE holder SET expires_at=max(expires_at,?) WHERE slot=1 AND nonce=?",
        renewed,
        nonce,
      );
    } catch (error) {
      if (isSqliteLockContention(error)) return "contended";
      throw identifiedFailure(error);
    }
    if (changes !== 1) {
      lost = true;
      clearInterval(renewal);
      return "lost";
    }
    expiresAt = Math.max(expiresAt, renewed);
    return "held";
  };
  // The timer only renews; a contended renewal waits for the next tick.
  const renewal = setInterval(
    () => void renew().catch(() => undefined),
    Math.min(RENEW_MILLISECONDS, Math.max(1, Math.floor(leaseMilliseconds / 10))),
  );
  renewal.unref();
  const recordStep = async (step: string, stepSince: number) => {
    await update(
      directory,
      "INSERT OR REPLACE INTO holder_step SELECT 1,nonce,?,? FROM holder WHERE slot=1 AND nonce=?",
      step,
      stepSince,
      nonce,
    );
  };
  return {
    recordStep,
    confirm: async () => {
      const giveUpAt =
        performance.now() +
        (input.confirmContentionWaitMilliseconds ?? CONFIRM_CONTENTION_WAIT_MILLISECONDS);
      for (;;) {
        const answer = await renew();
        if (answer !== "contended") return answer;
        if (performance.now() >= giveUpAt) return "unconfirmed";
        await sleep(input.pollMilliseconds);
      }
    },
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(renewal);
      // ADR-0576: contention delays the release instead of failing it. Once the lease has
      // lapsed, no reader treats the row as held, so the release is complete either way.
      const giveUpAt =
        input.releaseContentionWaitMilliseconds === undefined
          ? expiresAt
          : Math.min(expiresAt, Date.now() + input.releaseContentionWaitMilliseconds);
      for (;;) {
        try {
          await update(directory, "DELETE FROM holder WHERE slot=1 AND nonce=?", nonce);
          input.onEnd();
          // ADR-0602: the next waiter learns of the release at once, not on a poll.
          await wakeWaiters(directory, nonce).catch(() => undefined);
          return;
        } catch (error) {
          if (!isSqliteLockContention(error)) {
            input.onEnd();
            throw identifiedFailure(error);
          }
          if (Date.now() >= giveUpAt) {
            // The lease lapses with the presence: the holder's exit is the waiters' signal.
            input.onEnd();
            return;
          }
        }
        await sleep(input.pollMilliseconds);
      }
    },
  };
}
