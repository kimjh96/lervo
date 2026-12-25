import type { PlannedWrites } from "@lervo/repository-knowledge";
import type { KnowledgeEffectNotice } from "@lervo/repository-knowledge-runtime";

import { CommandFailure } from "./command-error-output.js";
import type { BackedUpLayoutMove } from "./effect-backup.js";
import type { CrossCheckPlan, PlanCrossCheckVerdict } from "./plan-cross-check.js";
import {
  applyWorkingTreeEffect,
  assertNoOwnerHold,
  workingTreeEffectLine,
  type WorkingTreeEffect,
} from "./working-tree-effect.js";

export interface CrossCheckedEffectReport {
  crossCheck: PlanCrossCheckVerdict;
  /** Where the change stays: the working tree with its backup, or a knowledge store view. */
  effect: WorkingTreeEffect;
  /** The one command that undoes the effect, or null in a store view. */
  undo: string | null;
}

/**
 * ADR-0561 for a foreground plan that changes user-owned bytes: an independent cross-check, then
 * the effect, backed up first. A disagreement changes nothing and is reported to the caller; it
 * never becomes an owner decision. A deterministic plan regenerates identically, so the caller
 * does not retry it. Lervo commits nothing (ADR-0708): the change stays in the working tree for
 * whoever ran the command, and the backup is its undo.
 */
export async function applyCrossCheckedEffect<T>(input: {
  crossCheckPlan: CrossCheckPlan;
  repositoryRoot: string;
  provider?: "codex" | "claude";
  plan: unknown;
  /** What the plan leaves at every path it changes, which the cross-check reads. */
  writes: PlannedWrites;
  /** Unchanged files the plan derives its content from, which the cross-check also reads. */
  evidencePaths?: readonly string[];
  notice: Omit<KnowledgeEffectNotice, "crossCheck">;
  /** The document moves of a layout effect, which a restore of its backup records as reverted. */
  layoutMoves?: readonly BackedUpLayoutMove[];
  apply(crossCheck: PlanCrossCheckVerdict): Promise<T>;
}): Promise<{ receipt: T; report: CrossCheckedEffectReport }> {
  await assertNoOwnerHold(input.repositoryRoot, input.notice.planId);
  const crossCheck = await input.crossCheckPlan({
    repositoryRoot: input.repositoryRoot,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    plan: input.plan,
    paths: [...input.writes.keys()],
    ...(input.evidencePaths === undefined ? {} : { evidencePaths: input.evidencePaths }),
  });
  if (crossCheck.verdict !== "agree")
    throw new CommandFailure(
      "knowledge_cross_check_disagreed",
      `An independent cross-check (${crossCheck.reviewer}) disagreed with plan ${input.notice.planId}, so nothing was changed: ${crossCheck.rationale}`,
      { planId: input.notice.planId, reviewer: crossCheck.reviewer },
    );
  const { receipt, effect, undo } = await applyWorkingTreeEffect({
    repositoryRoot: input.repositoryRoot,
    writes: input.writes,
    ...(input.layoutMoves === undefined ? {} : { layoutMoves: input.layoutMoves }),
    notice: { ...input.notice, crossCheck: `${crossCheck.reviewer} agreed` },
    apply: () => input.apply(crossCheck),
  });
  return { receipt, report: { crossCheck, effect, undo } };
}

/** The after-the-fact notice lines a foreground effect prints: what agreed and how to undo it. */
export function crossCheckedEffectLines(report: CrossCheckedEffectReport): string[] {
  return [
    `Cross-check: ${report.crossCheck.reviewer} agreed.`,
    workingTreeEffectLine(report.effect, report.undo),
  ];
}
