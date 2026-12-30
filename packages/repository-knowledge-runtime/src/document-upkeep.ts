import { withProcessCostScope, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { runBackLinkStep, type BackLinkStepResult } from "./back-link-step.js";
import { documentFreshnessMayRun } from "./freshness-convergence-gate.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { runDocumentFreshnessCycleByWriteRoute } from "./freshness-write-route.js";
import { isUpgradePreemption } from "./upgrade-preemption.js";

// The two steps that keep documents current. No failure here blocks the cycle. Both ask where
// convergence stands: what this turn found, or the last observation when they run before it.

type FreshnessContext = Parameters<typeof runDocumentFreshnessCycleByWriteRoute>[0]["context"];

/**
 * Back links (ADR-0852) are written whenever no convergence stage is in flight, usually before
 * freshness, whose view sync harvests them.
 */
export function runBackLinks(
  context: Pick<FreshnessContext, "storage" | "now">,
  convergence: KnowledgeConvergenceStatus,
): Promise<BackLinkStepResult> {
  return withProcessCostScope("back_links", () =>
    runBackLinkStep({ storage: context.storage, now: context.now, convergence }),
  ).catch((error: unknown): BackLinkStepResult => ({ status: "failed", message: String(error) }));
}

/** Freshness takes its full turn (ADR-0463) while convergence has no stage to run. */
export async function runFullFreshness(
  context: FreshnessContext,
  convergence: KnowledgeConvergenceStatus,
): Promise<DocumentFreshnessCycleResult> {
  if (!documentFreshnessMayRun(convergence)) return { status: "yielded" };
  return withProcessCostScope("freshness", () =>
    runDocumentFreshnessCycleByWriteRoute({ context }),
  ).catch((error: unknown): DocumentFreshnessCycleResult => {
    // ADR-0832: an abandoned scan yields the cycle; any other failure defers freshness.
    if (isUpgradePreemption(error)) throw error;
    return { status: "unavailable" };
  });
}
