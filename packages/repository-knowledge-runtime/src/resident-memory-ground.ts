// ADR-1071: when the resident judges again the memory whose ground moved. It runs beside full cycles
// like the check against the owner rules (ADR-0973), because it only waits for the provider's answers.
import type { AgentMemoryGroundResult } from "./agent-memory-ground.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import { runResidentMemoryPass } from "./resident-memory-pass.js";
import { residentPasses, type NextPass, type ResidentPasses } from "./resident-passes.js";

/** A pause, a missing delegation, or a spent ceiling lasts minutes at least. */
const DEFERRED_RETRY_MILLISECONDS = 5 * 60_000;
/** The next pass only reads again what is due; the pace of calls belongs to the pass. */
const NEXT_PASS_MILLISECONDS = 1_000;

/** When the pass after `result` is due; null leaves it to a cycle's end, after which files moved. */
function nextGroundPass({ ended }: AgentMemoryGroundResult): NextPass | null {
  if (ended === "time_spent") return { inMilliseconds: NEXT_PASS_MILLISECONDS, orSooner: false };
  if (ended === "deferred") return { inMilliseconds: DEFERRED_RETRY_MILLISECONDS, orSooner: false };
  return null;
}

/** A pass that did nothing because nothing was due is not told; one that could not work is. */
function tellsSomething({ calls, noGap, ended }: AgentMemoryGroundResult): boolean {
  return calls + noGap > 0 || ended === "deferred";
}

export function startResidentMemoryGround(
  worker: AutonomousKnowledgeWorkerInput,
  wiring: {
    signal: AbortSignal;
    held: () => Promise<boolean>;
    setDeadline: (at: number) => void;
  },
): ResidentPasses {
  const { signal } = wiring;
  return residentPasses({
    ...wiring,
    onFailure: (error) => worker.onFailure(error, "memory_ground"),
    stopped: () => signal.aborted,
    async pass() {
      const result = await runResidentMemoryPass(
        worker,
        signal,
        "ground",
        async (context, store) => {
          // Loaded only here, so the hook bundle never carries the judgment (ADR-0542).
          const { judgeMemoryGround } = await import("./agent-memory-ground.js");
          return await judgeMemoryGround(context, store);
        },
      );
      if (result === null) return null;
      if (tellsSomething(result)) worker.onMemoryGround?.(result);
      return nextGroundPass(result);
    },
  });
}
