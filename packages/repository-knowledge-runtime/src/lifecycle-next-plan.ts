import {
  canonicalJson,
  createKnowledgeMigrationPlan,
  planInstructionBridgeAfterMigration,
  sha256,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";
import {
  carriedParkedSources,
  mergeParkedSources,
  obligationParkedSources,
} from "./convergence-parking.js";
import { lifecyclePlanParked } from "./lifecycle-plan-parking.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/**
 * The lifecycle plan this stage applies next: a non-current bridge that is not parked, otherwise a
 * migration with changed operations. The bridge waits while the migration creates its canonical
 * entrypoint (ADR-0872); a parked exact bridge plan yields to the remaining work (ADR-0485).
 */
export async function nextLifecyclePlan(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
) {
  const root = context.storage.paths.repositoryRoot;
  const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  const bridge = await planInstructionBridgeAfterMigration(migration, {
    repositoryRoot: root,
    provider: "claude",
  });
  const parkedPlans = mergeParkedSources(
    await carriedParkedSources(context.storage, state),
    obligationParkedSources(state),
  );
  const bridgePending =
    bridge !== null &&
    bridge.status !== "current" &&
    !lifecyclePlanParked(parkedPlans, "instruction_bridge", sha256(canonicalJson(bridge)));
  if (bridgePending) return bridge;
  return migration.operations.some((operation) => operation.action !== "unchanged")
    ? migration
    : null;
}
