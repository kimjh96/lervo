import { withProcessCostScope, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { runBackLinkStep, type BackLinkStepResult } from "./back-link-step.js";
import {
  runDecisionComparisonStep,
  type DecisionComparisonStepResult,
} from "./decision-comparison-step.js";
import { documentFreshnessMayRun } from "./freshness-convergence-gate.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { runDocumentFreshnessCycleByWriteRoute } from "./freshness-write-route.js";
import { isUpgradePreemption } from "./upgrade-preemption.js";

/**
 * The steps after convergence that keep documents current; no failure here blocks the cycle.
 * Merged decisions nobody asked about are compared first (ADR-0928), because back links write the
 * lines those answers ask for. Back links (ADR-0852) run whenever no stage is in flight, before
 * freshness, whose view sync harvests them. Freshness runs after intake and convergence (ADR-0463)
 * and only while convergence is parked, so its commit never lands inside an ADR-0465 batch
 * boundary. `null`: an upgrade is waiting.
 */
export async function runDocumentUpkeep(
  context: Parameters<typeof runDocumentFreshnessCycleByWriteRoute>[0]["context"],
  convergence: KnowledgeConvergenceStatus,
  upgradeWaiting: () => Promise<boolean>,
): Promise<{
  comparedBacklog: DecisionComparisonStepResult;
  backLinks: BackLinkStepResult;
  freshness: DocumentFreshnessCycleResult;
} | null> {
  if (await upgradeWaiting()) return null;
  const comparedBacklog = await runDecisionComparisonStep({
    context,
    lane: "backlog",
    upgradeWaiting,
  });
  if (await upgradeWaiting()) return null;
  const backLinks = await withProcessCostScope("back_links", () =>
    runBackLinkStep({ storage: context.storage, now: context.now, convergence }),
  ).catch((error: unknown): BackLinkStepResult => ({ status: "failed", message: String(error) }));
  if (await upgradeWaiting()) return null;
  const freshness: DocumentFreshnessCycleResult = documentFreshnessMayRun(convergence)
    ? await withProcessCostScope("freshness", () =>
        runDocumentFreshnessCycleByWriteRoute({ context }),
      ).catch((error: unknown): DocumentFreshnessCycleResult => {
        // ADR-0832: an abandoned scan yields the cycle; any other failure defers freshness.
        if (isUpgradePreemption(error)) throw error;
        return { status: "unavailable" };
      })
    : { status: "yielded" };
  return { comparedBacklog, backLinks, freshness };
}
