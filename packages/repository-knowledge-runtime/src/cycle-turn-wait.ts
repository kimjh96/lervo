import type { FullCycleHoldBound } from "./full-cycle-hold-bound.js";
import type { KnowledgeWorkerCycleOutcome } from "./worker-cycle-contract.js";
import { withUpgradeSignal } from "./upgrade-preemption.js";

/**
 * ADR-1115: how long a cycle that has the host's one slot waits for its own resident's continuity
 * turn. Every other repository waits meanwhile and the slot does no work, so past this the cycle
 * gives it back. Its next cycle waits for the turn before it asks for the slot.
 */
export const TURN_IN_FLIGHT_MILLISECONDS = 60_000;

/** Whether `turn` settles before `until` aborts. */
function settlesBefore(turn: Promise<void>, until: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const giveUp = () => resolve(false);
    if (until.aborted) return giveUp();
    until.addEventListener("abort", giveUp, { once: true });
    const ended = () => {
      until.removeEventListener("abort", giveUp);
      resolve(true);
    };
    void turn.then(ended, ended);
  });
}

/**
 * Whether the turn in flight ended while the cycle could still wait for it: not once the cycle is
 * abandoned, an upgrade waits for the slot, or {@link TURN_IN_FLIGHT_MILLISECONDS} have passed.
 */
export async function turnEndsInTime(
  turn: Promise<void>,
  hold: Pick<FullCycleHoldBound, "mustAbandonCall">,
  signal: AbortSignal,
): Promise<boolean> {
  const bound = new AbortController();
  const timer = setTimeout(() => bound.abort(), TURN_IN_FLIGHT_MILLISECONDS);
  try {
    return await withUpgradeSignal({ yieldToUpgrade: hold.mustAbandonCall }, (upgrade) =>
      settlesBefore(turn, AbortSignal.any([signal, upgrade, bound.signal])),
    );
  } finally {
    clearTimeout(timer);
  }
}

/** How a cycle ended that gave its slot back because the turn in flight had not. */
export async function heldOffByOwnTurn(
  hold: Pick<FullCycleHoldBound, "mustAbandonCall" | "yieldReason">,
): Promise<KnowledgeWorkerCycleOutcome> {
  return (await hold.mustAbandonCall())
    ? { status: "busy", reason: hold.yieldReason() }
    : {
        status: "busy",
        reason: "knowledge_worker_lock_held",
        heldBy: { pid: process.pid, work: "continuity" },
      };
}
