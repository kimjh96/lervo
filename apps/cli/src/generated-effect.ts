import {
  GENERATED_EFFECT_CROSS_CHECK,
  type KnowledgeEffectNotice,
} from "@lervo/repository-knowledge-runtime";

import type { BackedUpLayoutMove } from "./effect-backup.js";
import {
  applyWorkingTreeEffect,
  workingTreeEffectLine,
  type WorkingTreeEffect,
} from "./working-tree-effect.js";

/**
 * A generated-only plan needs no cross-check. Like every command-run effect it is backed up first
 * and stays in the working tree for whoever ran the command to commit; Lervo commits nothing
 * (ADR-0708).
 */
export async function applyGeneratedEffect<T>(input: {
  repositoryRoot: string;
  paths: readonly string[];
  notice: Omit<KnowledgeEffectNotice, "crossCheck">;
  /** The document moves of a layout effect, which a restore of its backup records as reverted. */
  layoutMoves?: readonly BackedUpLayoutMove[];
  apply(): Promise<T>;
}): Promise<{ receipt: T; effect: WorkingTreeEffect; undo: string | null }> {
  return applyWorkingTreeEffect({
    repositoryRoot: input.repositoryRoot,
    paths: input.paths,
    ...(input.layoutMoves === undefined ? {} : { layoutMoves: input.layoutMoves }),
    notice: { ...input.notice, crossCheck: GENERATED_EFFECT_CROSS_CHECK },
    apply: input.apply,
  });
}

/** The notice line a generated effect prints after it applied. */
export function generatedEffectLine(result: { effect: WorkingTreeEffect; undo: string | null }) {
  return workingTreeEffectLine(result.effect, result.undo);
}
