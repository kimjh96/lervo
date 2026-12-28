import { withProcessCostScope, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { runBackLinkStep, type BackLinkStepResult } from "./back-link-step.js";
import { runDecisionComparisonStep } from "./decision-comparison-step.js";
import { documentFreshnessMayRun } from "./freshness-convergence-gate.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { runDocumentFreshnessCycleByWriteRoute } from "./freshness-write-route.js";
import { isUpgradePreemption } from "./upgrade-preemption.js";
import type { KeptFindings } from "./worker-cycle-contract.js";

/**
 * The steps after convergence that keep documents current; no failure here blocks the cycle.
 * Merged decisions nobody asked about are compared first (ADR-0930), because back links write the
 * lines those answers ask for. Back links (ADR-0852) run whenever no stage is in flight, before
 * freshness, whose view sync harvests them. Freshness takes its full turn after intake and
 * convergence (ADR-0463), while convergence has no stage to run. The first two are written to `kept`
 * as each ends; the answer is what freshness did, or `null` when the cycle gives way.
 */
export async function runDocumentUpkeep(
  context: Parameters<typeof runDocumentFreshnessCycleByWriteRoute>[0]["context"],
  convergence: KnowledgeConvergenceStatus,
  mustYield: () => Promise<boolean>,
  kept: Pick<KeptFindings, "comparedBacklog" | "backLinks">,
): Promise<DocumentFreshnessCycleResult | null> {
  if (await mustYield()) return null;
  kept.comparedBacklog = await runDecisionComparisonStep({
    context,
    lane: "backlog",
    mustYield,
  });
  if (await mustYield()) return null;
  kept.backLinks = await withProcessCostScope("back_links", () =>
    runBackLinkStep({ storage: context.storage, now: context.now, convergence }),
  ).catch((error: unknown): BackLinkStepResult => ({ status: "failed", message: String(error) }));
  if (await mustYield()) return null;
  if (!documentFreshnessMayRun(convergence)) return { status: "yielded" };
  return withProcessCostScope("freshness", () =>
    runDocumentFreshnessCycleByWriteRoute({ context }),
  ).catch((error: unknown): DocumentFreshnessCycleResult => {
    // ADR-0832: an abandoned scan yields the cycle; any other failure defers freshness.
    if (isUpgradePreemption(error)) throw error;
    return { status: "unavailable" };
  });
}
