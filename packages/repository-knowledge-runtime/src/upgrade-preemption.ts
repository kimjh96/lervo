import { withRepositoryScansAbandonedBy } from "@lervo/repository-knowledge";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { admissionSignalsHeld, onHeldAdmissionSignal } from "./full-cycle-admission.js";

/**
 * ADR-0587: how often an in-flight background provider call asks whether an upgrade waits, when
 * no admission in this process can be woken (a caller without one, or an upgrade of an earlier
 * release that sends no wake). ADR-0602: otherwise it asks once at the start and again only when
 * a waiter, or the hold's own bound (ADR-0982), wakes the held admission.
 */
const UPGRADE_PREEMPTION_POLL_MILLISECONDS = 1_000;

/** A background context that a resident cycle runs; one-shot callers leave it unset. */
export interface UpgradePreemptionSource {
  /**
   * ADR-0574: whether an upgrade waits for the host's full-cycle admission. ADR-0982: a resident
   * also answers true once its hold is past its bound while another repository waits.
   */
  yieldToUpgrade?: () => Promise<boolean>;
  /**
   * ADR-0982: whether a provider call in flight is abandoned; absent, `yieldToUpgrade` answers. An
   * abandoned call stays charged, so a resident answers true for a waiting upgrade only: for a
   * waiting repository it starts no further call and lets the one in flight end.
   */
  abandonCall?: () => Promise<boolean>;
}

/** Only what a cycle was given of these questions, for the contexts its stages run in. */
export function upgradePreemptionOf(source: UpgradePreemptionSource): UpgradePreemptionSource {
  return {
    ...(source.yieldToUpgrade === undefined ? {} : { yieldToUpgrade: source.yieldToUpgrade }),
    ...(source.abandonCall === undefined ? {} : { abandonCall: source.abandonCall }),
  };
}

/**
 * ADR-0587: the host's background capacity belongs to the waiting upgrade. Every background
 * provider path already defers on this code without spending a stage attempt. Its own class lets
 * a stage of several calls stop at once instead of retrying the call in smaller parts.
 */
class UpgradePreemptionError extends KnowledgeConvergenceRuntimeError {
  constructor(options?: ErrorOptions) {
    super("knowledge_capacity_unavailable", options);
    this.name = "UpgradePreemptionError";
  }
}

export function upgradePreemptionError(options?: ErrorOptions): KnowledgeConvergenceRuntimeError {
  return new UpgradePreemptionError(options);
}

export function isUpgradePreemption(error: unknown): boolean {
  return error instanceof UpgradePreemptionError;
}

/** An unreadable answer counts as no upgrade waiting, as `preempted()` itself answers. */
export async function upgradeWaiting(source: UpgradePreemptionSource): Promise<boolean> {
  return answersTrue(source.yieldToUpgrade);
}

async function answersTrue(question: (() => Promise<boolean>) | undefined): Promise<boolean> {
  if (question === undefined) return false;
  return question().catch(() => false);
}

/**
 * ADR-0587: while a provider call runs, aborts it once it is to be abandoned. Only the provider
 * call listens, and its caller discards the answer, so no durable write is interrupted.
 */
export function abandonProviderCallOnUpgrade(
  source: UpgradePreemptionSource,
  abort: (reason: KnowledgeConvergenceRuntimeError) => void,
): () => Promise<void> {
  return abortOnce(source.abandonCall ?? source.yieldToUpgrade, abort);
}

/**
 * Aborts work that spends nothing when it is abandoned: a convergence suite's wait for a host
 * check slot, only while it waits (ADR-0793), a resident stage's read-only repository observation,
 * and its terminal skill observation between turns (ADR-0825, ADR-0832).
 */
export function abandonUnpaidWorkOnUpgrade(
  source: UpgradePreemptionSource,
  abort: (reason: KnowledgeConvergenceRuntimeError) => void,
): () => Promise<void> {
  return abortOnce(source.yieldToUpgrade, abort);
}

/**
 * Aborts with the preemption error once `question` answers true. The returned stop ends polling and
 * waits for a check in flight, so no abort lands after the caller's fence.
 */
function abortOnce(
  question: (() => Promise<boolean>) | undefined,
  abort: (reason: KnowledgeConvergenceRuntimeError) => void,
): () => Promise<void> {
  if (question === undefined) return async () => undefined;
  let checking: Promise<void> | null = null;
  // A check still in flight at stop may answer later; its answer must not abort the call.
  let stopped = false;
  const check = () => {
    if (checking !== null || stopped) return;
    checking = answersTrue(question)
      .then((waiting) => {
        if (waiting && !stopped) abort(upgradePreemptionError());
      })
      .finally(() => {
        checking = null;
      });
  };
  if (admissionSignalsHeld()) {
    const unsubscribe = onHeldAdmissionSignal(check);
    check();
    return async () => {
      stopped = true;
      unsubscribe();
      await checking;
    };
  }
  const timer = setInterval(check, UPGRADE_PREEMPTION_POLL_MILLISECONDS);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await checking;
  };
}

/** ADR-0832: runs `run` with a signal that aborts with the preemption error once an upgrade waits. */
export async function withUpgradeSignal<T>(
  source: UpgradePreemptionSource,
  run: (upgrade: AbortSignal) => Promise<T>,
): Promise<T> {
  const upgrade = new AbortController();
  const stop = abandonUnpaidWorkOnUpgrade(source, (reason) => upgrade.abort(reason));
  try {
    return await run(upgrade.signal);
  } finally {
    await stop();
  }
}

/**
 * ADR-0825, ADR-0832: a resident stage's repository observation only reads, so an upgrade waiting
 * for the host abandons it as it abandons a background provider call (ADR-0587): every repository
 * scan inside `observe` stops at its next read. The abandoned observation is neither kept nor
 * returned; the upgrade preemption error reaches the cycle, which yields to the upgrade. Only an
 * observation that writes nothing before its reads finish may run here, so nothing is left
 * half-written and no failure, attempt, or backoff is recorded for the abandoned work.
 */
export function observeUnlessUpgradeWaits<T>(
  source: UpgradePreemptionSource,
  observe: (upgrade: AbortSignal) => Promise<T>,
): Promise<T> {
  return withUpgradeSignal(source, async (upgrade) => {
    try {
      return await withRepositoryScansAbandonedBy(upgrade, () => observe(upgrade));
    } catch (error) {
      // A read that failed because it was abandoned reports the abandonment, not its own symptom.
      if (upgrade.aborted) throw upgrade.reason;
      throw error;
    }
  });
}
