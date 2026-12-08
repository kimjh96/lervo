// pli_4f7ad103: the host follower held every knowledge plan for a foreground upgrade, because a
// change it left in the working tree would wait for someone to commit it (ADR-0708). A plan that
// rebuilds only what Git ignores, such as `.lervo/state/knowledge/current/` and `docs/knowledge/`,
// leaves nothing to commit, yet it was held all the same: on 2026-12-08 the follower held lervo and
// digimon at `upgrade_lervo_debt` on every pass for plans that changed only ignored paths.
import { unignoredClaimPaths } from "./claim-targets.js";

/**
 * Whether applying the plan changes a path Git does not ignore, asked of Git in one
 * `git check-ignore`. A tracked path counts even under an ignored directory, since Git ignores no
 * tracked file. A check that fails keeps every path, so an unanswered plan still waits.
 */
async function knowledgePlanWritesRepository(
  root: string,
  operations: ReadonlyArray<{ readonly path?: unknown; readonly action?: unknown }>,
): Promise<boolean> {
  const changed = operations.flatMap((operation) =>
    operation.action !== "unchanged" && typeof operation.path === "string"
      ? [{ path: operation.path, kind: "file" as const }]
      : [],
  );
  return (await unignoredClaimPaths(root, changed)).length > 0;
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
  return {
    writesRepository: await knowledgePlanWritesRepository(
      root,
      Array.isArray(operations) ? operations : [],
    ),
  };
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
