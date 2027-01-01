import { signalHeldAdmissions, type FullCycleAdmission } from "./full-cycle-admission.js";
import type { KnowledgeCycleYieldReason } from "./worker-cycle-contract.js";

/**
 * ADR-0982: while another repository waits, a cycle that has held the host's slot this long starts
 * no further step. What is left stays due for its next turn. A round of convergence stages is one
 * step here, so one that began in the share finishes within the bound (ADR-1028).
 */
const SHARE_MILLISECONDS = 10 * 60_000;

/**
 * ADR-0982: while another repository waits, a cycle that has held the slot this long also gives up
 * a repository scan or a wait in flight, and starts no further provider call. It is longer than the
 * share, so a step that started just within the share has time to end.
 */
export const FULL_CYCLE_HOLD_BOUND_MILLISECONDS = 20 * 60_000;

/**
 * ADR-1205: how long a document check may ask about what it found, counted from the end of its
 * reading. On a busy Mac the reading alone outlasts the share and the bound, and a check that may
 * then ask nothing settles nothing however often it runs.
 */
const ASKING_MILLISECONDS = 10 * 60_000;

/** What a cycle under a held admission is asked, between its steps and while its work runs. */
export interface FullCycleHoldBound {
  /** Whether the cycle ends before its next step. */
  mustYield(): Promise<boolean>;
  /** Whether a scan or a wait in flight is abandoned, and no further provider call starts. */
  mustAbandon(): Promise<boolean>;
  /**
   * Whether a provider call in flight is abandoned. It stays charged to its batch, so only a
   * waiting upgrade, which is rare, is worth one; for a repository the call ends by its own limit.
   */
  mustAbandonCall(): Promise<boolean>;
  /**
   * A document check has read the repository and asks about what it found: for its own time from
   * now, or until the returned function is called, only an upgrade is given way to (ADR-1205).
   */
  beginAsking(): () => void;
  /** Whom the cycle last gave way to. */
  yieldReason(): KnowledgeCycleYieldReason;
  /** Stops asking work in flight; the admission is about to be released. */
  end(): void;
}

/**
 * Whether `milliseconds` have passed since this call while another repository waits. Time alone
 * never answers true: a cycle nobody waits for runs to its end.
 */
export function spentWhileOthersWait(
  milliseconds: number,
  contended: () => Promise<boolean>,
  now: () => number,
): () => Promise<boolean> {
  const startedAt = now();
  return async () => now() - startedAt >= milliseconds && (await contended());
}

/**
 * ADR-0982: bounds one hold of the host's slot, from its admission on. A waiting upgrade is given
 * way to at once, as before (ADR-0574). Work in flight listens for a signal instead of polling
 * (ADR-0602): the bound sends that signal once, and a repository that starts to wait later sends
 * its own.
 */
export function boundFullCycleHold(
  admission: Pick<FullCycleAdmission, "contended" | "preempted">,
  now: () => number,
): FullCycleHoldBound {
  const contended = () => admission.contended();
  const shareSpent = spentWhileOthersWait(SHARE_MILLISECONDS, contended, now);
  const boundReached = spentWhileOthersWait(FULL_CYCLE_HOLD_BOUND_MILLISECONDS, contended, now);
  let askingUntil: number | null = null;
  const asks = () => askingUntil !== null && now() < askingUntil;
  let reason: KnowledgeCycleYieldReason = "knowledge_cycle_yielded_to_upgrade";
  const givesWay = async (spent: () => Promise<boolean>) => {
    if (await admission.preempted()) {
      reason = "knowledge_cycle_yielded_to_upgrade";
      return true;
    }
    if (asks() || !(await spent())) return false;
    reason = "knowledge_cycle_yielded_to_waiting_repository";
    return true;
  };
  const deadline = setTimeout(signalHeldAdmissions, FULL_CYCLE_HOLD_BOUND_MILLISECONDS);
  deadline.unref();
  return {
    mustYield: () => givesWay(shareSpent),
    mustAbandon: () => givesWay(boundReached),
    mustAbandonCall: () => givesWay(async () => false),
    beginAsking: () => {
      askingUntil = now() + ASKING_MILLISECONDS;
      return () => {
        askingUntil = null;
      };
    },
    yieldReason: () => reason,
    end: () => clearTimeout(deadline),
  };
}
