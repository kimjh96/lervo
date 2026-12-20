// ADR-0773: one knowledge resident cycle judges the turns `Stop` left `unchecked` until none is
// due, instead of one per cycle. A turn the host holds back because another call has the slot
// is asked again after a short wait; a paused provider, a missing delegation, or a spent budget
// ends the cycle's turn judgment. The cycle's time bounds it all. A turn whose words cannot be
// read is that turn's outcome, and the drain goes on to the next one and leaves that turn for a
// later cycle, so its two attempts are never spent back to back (ADR-0852).
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import {
  runOwnerRuleTurnRejudgeCycle,
  type OwnerRuleTurnHold,
  type OwnerRuleTurnRejudgeResult,
} from "./owner-rule-turn-rejudge-cycle.js";

/** How long one resident cycle keeps judging unchecked turns: about one cycle's interval. */
export const TURN_REJUDGE_DRAIN_MILLISECONDS = 5 * 60_000;
/** The wait before a turn the host held back for another call is asked again. */
export const TURN_REJUDGE_RETRY_MILLISECONDS = 20_000;
/**
 * Runs of one turn key in a cycle that the host did not hold back: the turn and its held
 * correction, each within its two attempts. More would spend calls on an entry that never changes.
 */
const RUNS_PER_TURN = 4;

/** Holds that end when the call holding the slot ends, so the drain asks again. */
const PASSING_HOLDS: ReadonlySet<OwnerRuleTurnHold> = new Set([
  "knowledge_capacity_unavailable",
  "knowledge_foreground_yield",
]);

/**
 * The last run's result, with how many turns the cycle judged, how often it was held back, and
 * how many runs found a target whose words could not be read.
 */
export type OwnerRuleTurnRejudgeDrainResult = OwnerRuleTurnRejudgeResult & {
  judgedTurns: number;
  heldBack: number;
  unreadable: number;
};

type DrainOptions = NonNullable<Parameters<typeof runOwnerRuleTurnRejudgeCycle>[1]> & {
  /** Test seam: the wait before a held-back turn is asked again. */
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
};

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Judges unchecked turns and corrections, oldest first, until none is due, the rules or open work
 * records cannot be read, the host holds a call back for a reason that does not pass, the cycle
 * is aborted, or its time is spent. Each run is
 * one `runOwnerRuleTurnRejudgeCycle`, so every guard of a single judgment still holds.
 */
export async function drainOwnerRuleTurnRejudges(
  context: InstructionCaptureContext,
  options: DrainOptions = {},
): Promise<OwnerRuleTurnRejudgeDrainResult> {
  const { wait: pause = wait, ...cycle } = options;
  const skip = new Set(cycle.skip);
  const deadline = context.now().getTime() + TURN_REJUDGE_DRAIN_MILLISECONDS;
  const runs = new Map<string, number>();
  let judgedTurns = 0;
  let heldBack = 0;
  let unreadable = 0;
  for (;;) {
    const result = await runOwnerRuleTurnRejudgeCycle(context, { ...cycle, skip });
    const ended = () => ({ ...result, judgedTurns, heldBack, unreadable });
    if (
      result.status !== "judged" &&
      result.status !== "deferred" &&
      result.status !== "unreadable"
    )
      return ended();
    const held = result.status === "deferred" && result.hold !== undefined;
    if (result.status === "judged") judgedTurns += 1;
    if (result.status === "unreadable") {
      unreadable += 1;
      skip.add(result.turnKey);
    }
    if (held) {
      heldBack += 1;
      if (!PASSING_HOLDS.has(result.hold!)) return ended();
    } else {
      const times = (runs.get(result.turnKey) ?? 0) + 1;
      runs.set(result.turnKey, times);
      if (times >= RUNS_PER_TURN) return ended();
    }
    const next = context.now().getTime() + (held ? TURN_REJUDGE_RETRY_MILLISECONDS : 0);
    if (next >= deadline) return ended();
    if (held) await pause(TURN_REJUDGE_RETRY_MILLISECONDS, context.signal);
    // After the wait, so a cycle aborted while it waited asks nothing more.
    if (context.signal.aborted) return ended();
  }
}
