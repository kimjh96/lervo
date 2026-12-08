// pli_4f7ad103: the host follower held every knowledge plan for a foreground upgrade, because a
// change it left in the working tree would wait for someone to commit it (ADR-0708). A plan that
// rebuilds only what Git ignores, such as `.lervo/state/knowledge/current/` and `docs/knowledge/`,
// leaves nothing to commit, yet it was held all the same: on 2026-12-08 the follower held lervo and
// digimon at `upgrade_lervo_debt` on every pass for plans that changed only ignored paths.
import { lifecycleChangedPaths } from "@lervo/repository-knowledge-runtime";

import { unignoredClaimPaths } from "./claim-targets.js";

/**
 * Whether applying the plan changes a path Git does not ignore, asked of Git in one
 * `git check-ignore`. The paths are the ones every other plan check counts, a move's destination
 * included (Orin, #1512: a move from an ignored flat manifest to an unignored shard left an
 * untracked file). A tracked path counts even under an ignored directory, since Git ignores no
 * tracked file. A plan this cannot read, or a check that fails, counts as writing, so an
 * unanswered plan still waits.
 */
async function knowledgePlanWritesRepository(root: string, operations: unknown): Promise<boolean> {
  const read = Array.isArray(operations) ? operations.map(lifecycleOperation) : [null];
  if (read.includes(null)) return true;
  const changed = lifecycleChangedPaths({ operations: read.filter((item) => item !== null) });
  const claims = changed.map((path) => ({ path, kind: "file" as const }));
  return (await unignoredClaimPaths(root, claims)).length > 0;
}

/** One plan operation as the path count reads it; null when it is not one. */
function lifecycleOperation(
  operation: unknown,
): { path: string; action: string; destinationPath?: string } | null {
  if (typeof operation !== "object" || operation === null) return null;
  const { path, action, destinationPath } = operation as Record<string, unknown>;
  if (typeof path !== "string" || typeof action !== "string") return null;
  if (destinationPath === undefined) return { path, action };
  return typeof destinationPath === "string" ? { path, action, destinationPath } : null;
}

/**
 * The `writesRepository` field of an inspected knowledge stage: present only with a `safe_apply`
 * plan, the one disposition the host follower could apply. The host follower applies a plan that
 * changes no path Git does not ignore, since it leaves nothing to commit.
 */
export async function repositoryWritesOf(
  root: string,
  disposition: string,
  operations: unknown,
): Promise<{ writesRepository?: boolean }> {
  if (disposition !== "safe_apply") return {};
  return { writesRepository: await knowledgePlanWritesRepository(root, operations) };
}

/**
 * Whether the host follower leaves a `safe_apply` knowledge stage for a foreground upgrade: the
 * plan and every stage of the apply loop ask the same question, since applying one stage can
 * expose a next one that writes the repository.
 */
export function followerLeavesKnowledgeStage(stage: {
  readonly writesRepository?: boolean;
}): boolean {
  return stage.writesRepository !== false;
}
