// The stages a receipt reports as pending: Lervo debt Lervo holds itself, and blocked stages.
import type { UpgradeReceipt } from "./upgrade-format.js";
import type { RepositoryUpgradePlan } from "./upgrade-plan.js";
import type { UpgradeStageBlocker } from "./upgrade-stage-inspection.js";
import type { StageDisposition, UpgradeStageName } from "./upgrade-stage-policy.js";

export function pendingStages(plan: RepositoryUpgradePlan): UpgradeReceipt["pending"] {
  const stages: Array<{
    stage: UpgradeStageName;
    disposition: StageDisposition;
    reason: string;
    blockers?: UpgradeStageBlocker[];
  }> = [
    {
      stage: "capabilities",
      disposition: plan.stages.capabilities.disposition,
      reason: "capability_migration_pending",
    },
    { stage: "workforce", ...plan.stages.workforce },
    { stage: "terminal_integration", ...plan.stages.terminalIntegration },
    { stage: "knowledge", ...plan.stages.knowledge },
    { stage: "node", ...plan.stages.node },
    { stage: "event_writer", ...plan.stages.eventWriter },
    { stage: "knowledge_store", ...plan.stages.knowledgeStore },
    { stage: "event_writer_backup_retention", ...plan.stages.eventWriterBackupRetention },
    { stage: "knowledge_upkeep", ...plan.stages.knowledgeUpkeep },
    { stage: "host_service", ...plan.stages.hostService },
    { stage: "replica_service", ...plan.stages.replicaService },
  ];
  return stages
    .filter((stage) => stage.disposition === "lervo_debt" || stage.disposition === "blocked")
    .map((stage) => ({
      stage: stage.stage,
      disposition: stage.disposition,
      reason: stage.reason,
      blockers: stage.blockers ?? [],
    }));
}
