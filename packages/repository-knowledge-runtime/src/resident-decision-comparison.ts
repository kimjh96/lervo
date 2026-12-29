// ADR-1065: when the resident compares decision records. It runs beside full cycles like the check of
// agents' memory (ADR-0973), and a request a checkout makes at a commit brings the next pass forward,
// because its author reads the answer only while the work is still in their hands.
import { openDecisionComparisonStore } from "@lervo/repository-knowledge";

import type { DecisionComparisonPassResult } from "./decision-comparison-pass.js";
import { seenDecisionRequests } from "./decision-comparison-requests.js";
import { foregroundWorkPending } from "./foreground-admission.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import { residentPasses, type NextPass, type ResidentPasses } from "./resident-passes.js";

/** A pause, a missing delegation, or a relation web that could not be rebuilt lasts minutes. */
const DEFERRED_RETRY_MILLISECONDS = 5 * 60_000;
/** The next pass only reads again what is due; the pace of calls belongs to the pass. */
const NEXT_PASS_MILLISECONDS = 1_000;

/** When the pass after `result` is due; null leaves it to a cycle's end or a request. */
export function nextDecisionComparisonPass(
  { ended, resumeAt }: DecisionComparisonPassResult,
  now: number,
): NextPass | null {
  if (ended === "time_spent" || ended === "request_arrived")
    return { inMilliseconds: NEXT_PASS_MILLISECONDS, orSooner: false };
  if (ended === "deferred") return { inMilliseconds: DEFERRED_RETRY_MILLISECONDS, orSooner: false };
  if (ended === "relation_web_stale")
    return { inMilliseconds: DEFERRED_RETRY_MILLISECONDS, orSooner: true };
  return resumeAt === null ? null : { inMilliseconds: Date.parse(resumeAt) - now, orSooner: true };
}

/** A pass that did nothing because nothing was due is not told; one that could not work is. */
function tellsSomething({ calls, noGap, ended }: DecisionComparisonPassResult): boolean {
  return calls + noGap > 0 || ended === "deferred" || ended === "relation_web_stale";
}

/** The resident's composition: the checkout's own store, provider, and failure record. */
export function startResidentDecisionComparison(
  worker: AutonomousKnowledgeWorkerInput,
  wiring: {
    signal: AbortSignal;
    held: () => Promise<boolean>;
    setDeadline: (at: number) => void;
  },
): ResidentPasses {
  const { signal } = wiring;
  const root = worker.storage.paths.repositoryRoot;
  const seen = seenDecisionRequests();
  return residentPasses({
    ...wiring,
    onFailure: (error) => worker.onFailure(error, "decision_comparison"),
    stopped: () => signal.aborted,
    newWork() {
      const store = openDecisionComparisonStore(root, "existing", { now: new Date() });
      try {
        return store !== null && seen.arrived(store.requests());
      } finally {
        store?.close();
      }
    },
    async pass() {
      // Loaded only here, so the hook bundle never carries the comparison (ADR-0542).
      const { runDecisionComparisonPass } = await import("./decision-comparison-pass.js");
      const result = await runDecisionComparisonPass(
        {
          storage: worker.storage,
          provider: worker.provider,
          ...(worker.executable === undefined ? {} : { executable: worker.executable }),
          ...(worker.admissionDirectory === undefined
            ? {}
            : { admissionDirectory: worker.admissionDirectory }),
          signal,
          liveWorkPending: foregroundWorkPending(root),
          now: () => new Date(),
        },
        seen,
      );
      if (tellsSomething(result)) worker.onDecisionComparison?.(result);
      return nextDecisionComparisonPass(result, Date.now());
    },
  });
}
