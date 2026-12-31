import { homedir } from "node:os";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { holdProcessPresence } from "@lervo/project-storage";

import { sha256 } from "@lervo/repository-knowledge";

import {
  holdFullCycleAdmission,
  type FullCycleAdmissionConfirmation,
} from "./full-cycle-admission-hold.js";
import { othersWaiting } from "./full-cycle-admission-queue.js";
import type { WaiterAhead } from "./full-cycle-admission-silence.js";
import { POLL_MILLISECONDS, type FullCycleStep } from "./full-cycle-admission-store.js";
import { issueAttention } from "./repository-watch-state.js";
import {
  PRIORITY_ADVANCE_MILLISECONDS,
  waitForAdmission,
  wakeSequence,
} from "./full-cycle-admission-wait.js";

const LEASE_MILLISECONDS = 10 * 60_000;

/**
 * - `resident`: a background full cycle; it takes its turn in arrival order.
 * - `upgrade`: `lervo upgrade --apply`; it goes ahead of waiting residents, and a running cycle
 *   stops at its next stage boundary.
 * - `retention`: ADR-0660's retention-only slice; admitted at once when nothing holds or waits,
 *   otherwise refused with `knowledge_admission_occupied`. It never queues, so no running cycle
 *   is asked to yield for it.
 */
export type FullCycleAdmissionPriority = "resident" | "upgrade" | "retention";

export type { FullCycleAdmissionConfirmation };

export interface FullCycleAdmission {
  release(): Promise<void>;
  /**
   * ADR-0485: whether another repository is waiting for its turn. The holder yields at its next
   * stage boundary, so one long cycle cannot starve every other resident on the host.
   */
  contended(): Promise<boolean>;
  /**
   * ADR-0574: whether an upgrade is waiting. The holder stops at its next stage boundary, before
   * starting any further stage, instead of after its next convergence stage.
   */
  preempted(): Promise<boolean>;
  /**
   * ADR-0577: whether this holder still holds the admission, confirmed against the database and
   * renewed in the same statement. Admission replaces the holder row, and its nonce never comes
   * back, so `held` also proves that no other holder was admitted since this one. Only `held`
   * lets a holder act: contention past the retry budget answers `unconfirmed`, and other
   * database failures throw.
   */
  confirm(): Promise<FullCycleAdmissionConfirmation>;
  /**
   * ADR-0960: records what this holder does and since when, for `readFullCycleSlot`; null when it
   * is in no step it names. It changes nothing once another holder was admitted, and throws when
   * the database does not take it, at once when another process holds its lock.
   */
  recordStep(step: FullCycleStep | null): Promise<void>;
}

/**
 * ADR-0602: listeners for a wake of a held admission's presence in this process, which every
 * waiter sends when it starts waiting behind it; `abandonProviderCallOnUpgrade` checks then instead of
 * polling. `admissionSignalsHeld` counts the held admissions that can be woken.
 */
const admissionSignals = new Set<() => void>();
let signalCapableHolders = 0;

export function onHeldAdmissionSignal(listener: () => void): () => void {
  admissionSignals.add(listener);
  return () => admissionSignals.delete(listener);
}

/** ADR-0982: asks the work in flight again; a hold at its bound does, as a waiter's wake does. */
export function signalHeldAdmissions(): void {
  for (const listener of [...admissionSignals]) listener();
}

export function admissionSignalsHeld(): boolean {
  return signalCapableHolders > 0;
}

/** The host admission directory a resident shares with every other resident on its host. */
export function fullCycleAdmissionDirectory(directory?: string): string {
  return directory ?? resolve(homedir(), ".lervo", "state", "knowledge-provider-admission");
}

/** How the admission names a repository; a holder and a reader must agree on it. */
export function fullCycleRepositoryHash(repositoryRoot: string): string {
  return sha256(resolve(repositoryRoot));
}

/**
 * One full knowledge cycle per host at a time, so co-hosted residents serialise their bursts.
 * Upgrades are admitted first, then residents, each in arrival order. Waiting ends on abort with
 * `knowledge_cancelled`, which withdraws the waiter; a dead or expired holder never blocks.
 */
export async function acquireFullCycleAdmission(input: {
  repositoryRoot: string;
  signal: AbortSignal;
  directory?: string;
  pollMilliseconds?: number;
  /** ADR-1179: how long the waiters ahead have to take a free slot, and then to answer a wake. */
  answerMilliseconds?: number;
  priority?: FullCycleAdmissionPriority;
  /**
   * ADR-0576: how long `release()` retries lock contention. By default it retries until the
   * lease lapses, which a long-lived resident needs because its live process keeps the row held.
   * A short-lived command gives up sooner: its holder row stops counting when its process exits.
   */
  releaseContentionWaitMilliseconds?: number;
  /** ADR-0577: how long `confirm()` retries lock contention; 30 seconds by default. */
  confirmContentionWaitMilliseconds?: number;
  /**
   * ADR-0577: how long the lease lasts without renewal; ten minutes by default. A holder whose
   * event loop can stall longer, such as an upgrade under host load, asks for more. A dead
   * holder still frees the slot at once.
   */
  leaseMilliseconds?: number;
  onWait?: () => void;
}): Promise<FullCycleAdmission> {
  const directory = fullCycleAdmissionDirectory(input.directory);
  const repositoryHash = fullCycleRepositoryHash(input.repositoryRoot);
  const nonce = randomUUID();
  const since = Date.now() - (input.priority === "upgrade" ? PRIORITY_ADVANCE_MILLISECONDS : 0);
  const leaseMilliseconds = input.leaseMilliseconds ?? LEASE_MILLISECONDS;
  const pollMilliseconds = input.pollMilliseconds ?? POLL_MILLISECONDS;
  // ADR-0602: this acquisition's presence: its liveness for every other process, and the channel
  // a release, a departure or an upgrade wakes it through.
  const wakes = wakeSequence();
  let holding = false;
  const presence = holdProcessPresence({
    onWake: () => {
      wakes.wake();
      if (holding) signalHeldAdmissions();
    },
  });
  await presence.ready;
  const presenceToken = presence.issue() === null ? presence.token : null;
  // A holder or waiter ahead whose exit cannot be seen is attention while this waiter waits.
  const exitWaitIssues = issueAttention(input.repositoryRoot, "process_exit_wait_unavailable");
  let admission: { admittedAt: number; passed: readonly WaiterAhead[] };
  try {
    admission = await waitForAdmission({
      directory,
      repositoryHash,
      nonce,
      since,
      leaseMilliseconds,
      immediate: input.priority === "retention",
      // A holder that is no resident's cycle does one thing: its priority names it.
      ...(input.priority === undefined || input.priority === "resident"
        ? {}
        : { step: input.priority }),
      signal: input.signal,
      pollMilliseconds,
      ...(input.answerMilliseconds === undefined
        ? {}
        : { answerMilliseconds: input.answerMilliseconds }),
      presence: presenceToken,
      wakes: presenceToken === null ? null : wakes,
      ...(input.onWait === undefined ? {} : { onWait: input.onWait }),
      onIssue: exitWaitIssues.report,
    });
  } catch (error) {
    presence.release();
    throw error;
  } finally {
    await exitWaitIssues.clear();
  }
  const { admittedAt, passed } = admission;
  holding = true;
  if (presenceToken !== null) signalCapableHolders += 1;
  let counted = presenceToken !== null;
  const uncount = () => {
    if (counted) signalCapableHolders -= 1;
    counted = false;
  };
  const hold = holdFullCycleAdmission({
    directory,
    nonce,
    admittedAt,
    leaseMilliseconds,
    pollMilliseconds,
    confirmContentionWaitMilliseconds: input.confirmContentionWaitMilliseconds,
    releaseContentionWaitMilliseconds: input.releaseContentionWaitMilliseconds,
    onEnd: () => {
      holding = false;
      uncount();
      presence.release();
    },
  });
  return {
    ...hold,
    contended: () => othersWaiting(directory, nonce, Date.now(), passed).catch(() => false),
    preempted: () => {
      const now = Date.now();
      const upgrades = now - PRIORITY_ADVANCE_MILLISECONDS / 2;
      return othersWaiting(directory, nonce, now, passed, upgrades).catch(() => false);
    },
  };
}
