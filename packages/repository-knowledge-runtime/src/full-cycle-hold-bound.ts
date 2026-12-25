import { signalHeldAdmissions, type FullCycleAdmission } from "./full-cycle-admission.js";
import type { KnowledgeCycleYieldReason } from "./worker-cycle-contract.js";

/**
 * ADR-0982: while another repository waits, a cycle that has held the host's slot this long starts
 * no further step. What is left stays due for its next turn.
 */
const SHARE_MILLISECONDS = 10 * 60_000;

/**
 * ADR-0982: while another repository waits, a cycle that has held the slot this long also gives up
 * the work in flight that a waiting upgrade may abandon: a scan or a provider call. It is longer
 * than the share, so a step that started just within the share has time to end.
 */
export const FULL_CYCLE_HOLD_BOUND_MILLISECONDS = 20 * 60_000;

/** How often work in flight is asked again past the bound, for a repository that comes later. */
const RECHECK_MILLISECONDS = 30_000;

/** What a cycle under a held admission is asked, between its steps and while its work runs. */
export interface FullCycleHoldBound {
  /** Whether the cycle ends before its next step. */
  mustYield(): Promise<boolean>;
  /** Whether work in flight that may be abandoned is abandoned. */
  mustAbandon(): Promise<boolean>;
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
 * (ADR-0602), so the bound sends that signal itself.
 */
export function boundFullCycleHold(
  admission: Pick<FullCycleAdmission, "contended" | "preempted">,
  now: () => number,
): FullCycleHoldBound {
  const contended = () => admission.contended();
  const shareSpent = spentWhileOthersWait(SHARE_MILLISECONDS, contended, now);
  const boundReached = spentWhileOthersWait(FULL_CYCLE_HOLD_BOUND_MILLISECONDS, contended, now);
  let reason: KnowledgeCycleYieldReason = "knowledge_cycle_yielded_to_upgrade";
  const givesWay = async (spent: () => Promise<boolean>) => {
    if (await admission.preempted()) {
      reason = "knowledge_cycle_yielded_to_upgrade";
      return true;
    }
    if (!(await spent())) return false;
    reason = "knowledge_cycle_yielded_to_waiting_repository";
    return true;
  };
  let timer: NodeJS.Timeout;
  const askAfter = (milliseconds: number) => {
    timer = setTimeout(() => {
      signalHeldAdmissions();
      askAfter(RECHECK_MILLISECONDS);
    }, milliseconds);
    timer.unref();
  };
  askAfter(FULL_CYCLE_HOLD_BOUND_MILLISECONDS);
  return {
    mustYield: () => givesWay(shareSpent),
    mustAbandon: () => givesWay(boundReached),
    yieldReason: () => reason,
    end: () => clearTimeout(timer),
  };
}
