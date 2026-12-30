import type { EffectApply } from "@lervo/repository-knowledge";
import {
  changesOnlyRebuildableBytes,
  GENERATED_EFFECT_CROSS_CHECK,
  lifecycleChangedPaths,
  lifecyclePlannedWrites,
  type KnowledgeEffectNotice,
  type LifecycleOperations,
} from "@lervo/repository-knowledge-runtime";

import { unignoredClaimPaths } from "./claim-targets.js";
import type { BackedUpLayoutMove } from "./effect-backup.js";
import {
  applyWorkingTreeEffect,
  workingTreeEffectLine,
  type EffectBackupStay,
  type WorkingTreeEffect,
} from "./working-tree-effect.js";

/**
 * Whether a plan changes only generated files that Git ignores and whose bytes it knows as Lervo's
 * own (ADR-0933), so that it leaves nothing to commit and nothing to undo. Git that cannot answer
 * counts as a path it does not ignore.
 */
export async function leavesOnlyRebuildableFiles(
  repositoryRoot: string,
  plan: LifecycleOperations,
): Promise<boolean> {
  if (!changesOnlyRebuildableBytes(plan)) return false;
  const files = lifecycleChangedPaths(plan).map((path) => ({ path, kind: "file" as const }));
  return (await unignoredClaimPaths(repositoryRoot, files)).length === 0;
}

/**
 * A backup outlives its effect only when an undo could bring back something Lervo cannot rebuild.
 * A document move is announced, because its restore is recorded as reverted.
 */
async function backupStay(input: {
  repositoryRoot: string;
  plan: LifecycleOperations;
  layoutMoves?: readonly BackedUpLayoutMove[];
}): Promise<EffectBackupStay> {
  if ((input.layoutMoves ?? []).length > 0) return "announced";
  return (await leavesOnlyRebuildableFiles(input.repositoryRoot, input.plan))
    ? "until_applied"
    : "announced";
}

/**
 * A generated-only plan needs no cross-check. Like every command-run effect it is backed up first
 * and stays in the working tree for whoever ran the command to commit; Lervo commits nothing
 * (ADR-0708). The caller prints the undo of a backup that stays.
 */
export async function applyGeneratedEffect<T>(input: {
  repositoryRoot: string;
  plan: LifecycleOperations;
  notice: Omit<KnowledgeEffectNotice, "crossCheck">;
  /** The document moves of a layout effect, which a restore of its backup records as reverted. */
  layoutMoves?: readonly BackedUpLayoutMove[];
  apply: EffectApply<T>;
}): Promise<{ receipt: T; effect: WorkingTreeEffect; undo: string | null }> {
  return applyWorkingTreeEffect({
    repositoryRoot: input.repositoryRoot,
    writes: lifecyclePlannedWrites(input.plan),
    ...(input.layoutMoves === undefined ? {} : { layoutMoves: input.layoutMoves }),
    backupStay: await backupStay(input),
    notice: { ...input.notice, crossCheck: GENERATED_EFFECT_CROSS_CHECK },
    apply: input.apply,
  });
}

/** The notice line a generated effect prints after it applied. */
export function generatedEffectLine(result: { effect: WorkingTreeEffect; undo: string | null }) {
  return workingTreeEffectLine(result.effect, result.undo);
}
