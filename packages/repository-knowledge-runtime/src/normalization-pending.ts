// Which pending documents normalization may work on now, asked the same way by generation and apply.
import type { AssignmentPathRefusal } from "@lervo/agent-workforce";
import {
  inspectConfiguredDocumentNormalization,
  type DocumentNormalizationReviewFeedback,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { pathsAwaitingAssessment } from "./assessment-normalization-turns.js";
import {
  carriedParkedSources,
  mergeParkedSources,
  obligationParkedSources,
} from "./convergence-parking.js";
import { convergenceHeldPaths } from "./convergence-path-hold.js";
import { pathWithinConvergenceRoots } from "./delegation.js";
import { currentSourceHashes, documentsReadyForTurn } from "./normalization-failed-turn.js";
import { normalizationMayRewrite } from "./normalization-protected-paths.js";
import { admitNormalizationDocuments, normalizationRejections } from "./normalization-rejection.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/**
 * The pending documents, split into fresh, regenerating, and parked ones for the exact bytes.
 * `unassessed` counts those left out because their own assessment is still to come, and `putOff`
 * those whose earlier turn failed while assessments remain (ADR-0958).
 */
export async function admitPendingNormalization(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
) {
  const inspection = await inspectConfiguredDocumentNormalization({
    repositoryRoot: context.storage.paths.repositoryRoot,
  });
  const parked = mergeParkedSources(
    await carriedParkedSources(context.storage, state),
    obligationParkedSources(state),
  );
  const pending = admitNormalizationDocuments(
    // ADR-0594: a protected rule or skill path never holds the pipeline, like a parked document.
    inspection.pendingDocuments.filter(normalizationMayRewrite),
    currentSourceHashes(state),
    normalizationRejections(state),
    parked,
  );
  const awaiting = pathsAwaitingAssessment(state, parked);
  const assessed = [...pending.fresh, ...pending.regenerate.keys()].filter(
    (path) => !awaiting.has(path),
  );
  const ready = documentsReadyForTurn(state, assessed);
  return {
    inspection,
    admission: {
      fresh: pending.fresh.filter((path) => ready.has(path)),
      regenerate: new Map([...pending.regenerate].filter(([path]) => ready.has(path))),
      parked: pending.parked,
    },
    unassessed: pending.fresh.length + pending.regenerate.size - assessed.length,
    putOff: assessed.length - ready.size,
  };
}

export interface NormalizationWork {
  /** Whether the paths are rejected documents that regenerate one at a time. */
  regenerating: boolean;
  /** Every admitted path of the chosen group, sorted, whether or not the delegation covers it. */
  admitted: string[];
  /**
   * The paths to pack from, those changed most of late first, then in rotation order. Held ones
   * appear only when nothing is free.
   */
  paths: string[];
  /** Whether at least one of `paths` is free of another writer's hold. */
  free: boolean;
  /** Who holds the documents that were left out or, when nothing is free, that are waited for. */
  held: AssignmentPathRefusal[];
  /** Whether Git told which documents changed of late; without it only the rotation decided. */
  recentChangesRead: boolean;
}

/**
 * Chooses the documents the next batch packs from. Fresh documents come before regenerating ones,
 * and a document another writer holds is left out while any other is free, so one held document
 * never stops the ones behind it. When every document is held, the choice is what it would be
 * without holds, and the apply stage waits for the holder.
 */
export async function chooseNormalizationWork(input: {
  repositoryRoot: string;
  state: KnowledgeConvergenceInput;
  normalizationRoots: readonly string[];
  fresh: readonly string[];
  regenerate: ReadonlyMap<string, DocumentNormalizationReviewFeedback>;
  /** ADR-1161: the commits that changed each document of late; absent or `null` is not known. */
  recentChanges?: ReadonlyMap<string, number> | null;
}): Promise<NormalizationWork> {
  // Rotate lexicographically after the last family, so rejected families cannot monopolize a cycle.
  const cursor =
    typeof input.state.stageData.normalizationCursor === "string"
      ? input.state.stageData.normalizationCursor
      : "";
  const changes = (path: string) =>
    // The last batch's end had its turn, however often it changes; the others go first.
    path === cursor ? -1 : (input.recentChanges?.get(path) ?? 0);
  const recentChangesRead = input.recentChanges != null;
  const group = (paths: readonly string[], regenerating: boolean) => {
    const admitted = paths.toSorted();
    const scoped = [
      ...admitted.filter((path) => path > cursor),
      ...admitted.filter((path) => path <= cursor),
    ]
      .filter((path) => pathWithinConvergenceRoots(path, [...input.normalizationRoots]))
      .toSorted((left, right) => changes(right) - changes(left));
    return { regenerating, admitted, scoped, recentChangesRead };
  };
  const groups = [group(input.fresh, false), group([...input.regenerate.keys()], true)].filter(
    ({ admitted }) => admitted.length > 0,
  );
  const first = groups[0];
  if (first === undefined)
    return {
      regenerating: false,
      admitted: [],
      paths: [],
      free: false,
      held: [],
      recentChangesRead,
    };
  const waiting = { ...first, paths: first.scoped, free: false };
  // Documents outside the delegation are reported before any other group is tried.
  if (first.scoped.length === 0) return work(waiting, []);
  const held = await convergenceHeldPaths({
    repositoryRoot: input.repositoryRoot,
    obligationId: input.state.obligationId,
    paths: groups.flatMap(({ scoped }) => scoped),
  });
  const heldPaths = new Set(held.map(({ path }) => path));
  for (const candidate of groups) {
    const paths = candidate.scoped.filter((path) => !heldPaths.has(path));
    if (paths.length > 0) return work({ ...candidate, paths, free: true }, held);
  }
  return work(waiting, held);
}

function work(
  chosen: Omit<NormalizationWork, "held">,
  held: AssignmentPathRefusal[],
): NormalizationWork {
  const { regenerating, admitted, paths, free, recentChangesRead } = chosen;
  return { regenerating, admitted, paths, free, held, recentChangesRead };
}
