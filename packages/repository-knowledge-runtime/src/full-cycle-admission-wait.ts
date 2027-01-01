import type { DatabaseSync } from "node:sqlite";

import { waitForProcessExit, wakeProcessPresence } from "@lervo/project-storage";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import {
  admitImmediately,
  tryAcquireOrWait,
  update,
  wakeWaiters,
  type AdmissionAttempt,
} from "./full-cycle-admission-queue.js";
import {
  ANSWER_MILLISECONDS,
  watchFreeSlot,
  type WaiterAhead,
} from "./full-cycle-admission-silence.js";
import { nextAdmissionPoll } from "./full-cycle-admission-store.js";

/**
 * ADR-0574: an upgrade registers its turn this far in the past. Every reader orders waiters by
 * `since`, including residents of earlier releases, so the upgrade is admitted before every
 * waiting resident without a schema change, and upgrades keep arrival order among themselves.
 */
export const PRIORITY_ADVANCE_MILLISECONDS = 365 * 24 * 60 * 60_000;

/** The longest delay a Node timer takes; a turn that holds its process attempts again by then. */
const LONGEST_TIMER_MILLISECONDS = 2 ** 31 - 1;

/**
 * ADR-0602: waits for the first signal that can change an attempt's answer: a wake of this
 * waiter's presence (a release or a departure), the holder's or the waiter ahead's exit, the
 * holder's exact lease expiry, or abort. Only when an earlier release or a process whose signals do
 * not get here (ADR-1179) is in the way, the attempt met lock contention, or no presence is held
 * does it fall back to a bounded retry delay, and a known holder's lease expiry still bounds that
 * wait. A free slot that the waiters ahead have yet to take is looked at again when their
 * time to take it is over. Resolves whether it used the retry delay.
 */
function nextSignal(input: {
  attempt: AdmissionAttempt | null;
  woken: Promise<void> | null;
  retryMilliseconds: number;
  freeSlotMilliseconds: number;
  signal: AbortSignal;
  onIssue: (issue: string | null) => void;
}): Promise<"retry" | "signal"> {
  return new Promise((resolveSignal) => {
    const cancels: (() => void)[] = [];
    let done = false;
    let fellBack = false;
    const finish = () => {
      if (done) return;
      done = true;
      for (const cancel of cancels) cancel();
      input.signal.removeEventListener("abort", finish);
      resolveSignal(fellBack ? "retry" : "signal");
    };
    input.signal.addEventListener("abort", finish, { once: true });
    if (input.signal.aborted) return finish();
    // ADR-0865: the wakes, exit waits and abort deadline a turn listens to never keep the process
    // alive, so the turn holds it until a signal ends the turn; a process whose only work is this
    // wait, such as `lervo upgrade --apply`, would otherwise end with the wait unsettled.
    const hold = setTimeout(finish, LONGEST_TIMER_MILLISECONDS);
    cancels.push(() => clearTimeout(hold));
    void input.woken?.then(finish);
    const { attempt } = input;
    const again = (milliseconds: number) => {
      const timer = setTimeout(finish, milliseconds);
      cancels.push(() => clearTimeout(timer));
    };
    if (attempt === null || attempt.legacy || attempt.outOfReach || input.woken === null) {
      fellBack = true;
      const delay = input.retryMilliseconds * (0.75 + Math.random() / 2);
      // A known holder's lease ends the wait at its expiry even on this path.
      const expiry =
        attempt?.holder === null || attempt?.holder === undefined
          ? Infinity
          : Math.max(0, attempt.holder.expiresAt - Date.now()) + 1;
      const free = attempt?.holder === null ? input.freeSlotMilliseconds : Infinity;
      again(Math.min(delay, expiry, free));
      return;
    }
    if (attempt.holder !== null) {
      if (attempt.holder.presence !== null)
        cancels.push(
          waitForProcessExit(attempt.holder.presence, finish, { onIssue: input.onIssue }),
        );
      // The exact lease expiry: a holder that lives but stopped renewing is replaced then.
      again(Math.max(0, attempt.holder.expiresAt - Date.now()) + 1);
    } else again(input.freeSlotMilliseconds);
    const ahead = attempt.ahead.at(-1);
    if (ahead !== undefined)
      cancels.push(waitForProcessExit(ahead, finish, { onIssue: input.onIssue }));
  });
}

/** A presence's wakes as promises: each settles at the first wake after it was taken. */
export function wakeSequence(): { wake(): void; next(): Promise<void> } {
  let waiting: (() => void)[] = [];
  return {
    wake: () => {
      const current = waiting;
      waiting = [];
      for (const resolveWake of current) resolveWake();
    },
    next: () => new Promise<void>((resolveWake) => waiting.push(resolveWake)),
  };
}

/**
 * The holder an attempt saw: its nonce, null when the slot is free, or the previous one when the
 * attempt met lock contention, which says nothing about the holder.
 */
export function observedHolder(
  attempt: AdmissionAttempt | null,
  previous: string | null,
): string | null {
  return attempt === null ? previous : (attempt.holder?.nonce ?? null);
}

/** Waits until this waiter is admitted; answers when, and past which waiters ahead (ADR-1179). */
export async function waitForAdmission(input: {
  directory: string;
  repositoryHash: string;
  nonce: string;
  since: number;
  leaseMilliseconds: number;
  /** ADR-0960: what the holder does from its admission on, when that is one thing. */
  step?: string;
  /** ADR-0660: admit now or refuse; never insert a waiter row. */
  immediate?: boolean;
  signal: AbortSignal;
  pollMilliseconds: number;
  /** ADR-1179: how long the waiters ahead have for each step of a free slot. */
  answerMilliseconds?: number;
  presence: string | null;
  wakes: { next(): Promise<void> } | null;
  onWait?: () => void;
  /** An exit wait that cannot see its process, then null once it can again. */
  onIssue?: (issue: string | null) => void;
}): Promise<{ admittedAt: number; passed: readonly WaiterAhead[] }> {
  if (input.immediate === true) {
    const admittedAt = await admitImmediately({ ...input, now: Date.now() });
    if (admittedAt === null)
      throw new KnowledgeConvergenceRuntimeError("knowledge_admission_occupied");
    return { admittedAt, passed: [] };
  }
  const connection: { db: DatabaseSync | null } = { db: null };
  let retry = input.pollMilliseconds;
  const freeSlot = watchFreeSlot(input.answerMilliseconds ?? ANSWER_MILLISECONDS);
  let holderNonce: string | null = null;
  let wokenHolder: string | null = null;
  try {
    for (let waited = false; ; waited = true) {
      if (input.signal.aborted) {
        await update(input.directory, "DELETE FROM waiters WHERE nonce=?", input.nonce).catch(
          () => undefined,
        );
        // The waiter behind may now be first.
        await wakeWaiters(input.directory, input.nonce).catch(() => undefined);
        throw new KnowledgeConvergenceRuntimeError("knowledge_cancelled");
      }
      const now = Date.now();
      // Taken before the attempt, so a wake that lands while it runs is never lost.
      const woken = input.wakes?.next() ?? null;
      const attempt = await tryAcquireOrWait(connection, {
        ...input,
        now,
        mayTake: freeSlot.mayTake,
      });
      if (attempt?.admitted === true) return { admittedAt: now, passed: attempt.passed };
      if (!waited) input.onWait?.();
      // Every waiter tells each holder it waits behind, once per holder, also when lock contention
      // hid the holder at first. The holder decides: it stops for an upgrade at its next stage
      // boundary (ADR-0574), and for a repository once its hold is past its bound (ADR-0982).
      const holder = attempt?.holder?.presence ?? null;
      if (holder !== null && holder !== wokenHolder) {
        wokenHolder = holder;
        await wakeProcessPresence(holder);
      }
      // A waiter ahead that missed the wake of a release is sent another one, once for a free slot.
      if (attempt !== null && freeSlot.toWake())
        await Promise.all(attempt.ahead.map((token) => wakeProcessPresence(token)));
      // A new holder starts the retry over; only a wait that fell back to it grows it.
      const nonce = observedHolder(attempt, holderNonce);
      if (nonce !== holderNonce) {
        holderNonce = nonce;
        retry = input.pollMilliseconds;
      }
      const signalled = await nextSignal({
        attempt,
        woken,
        retryMilliseconds: retry,
        freeSlotMilliseconds: freeSlot.lookAgainIn(),
        signal: input.signal,
        onIssue: input.onIssue ?? (() => undefined),
      });
      if (signalled === "retry") retry = nextAdmissionPoll(retry, input.pollMilliseconds);
    }
  } finally {
    connection.db?.close();
  }
}
