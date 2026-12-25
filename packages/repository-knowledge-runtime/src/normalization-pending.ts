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
import { normalizationMayRewrite } from "./normalization-protected-paths.js";
import { admitNormalizationDocuments, normalizationRejections } from "./normalization-rejection.js";
import type { captureConvergenceSources } from "./source-capture.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/**
 * The pending documents, split into fresh, regenerating, and parked ones for the exact bytes.
 * `unassessed` counts those left out because their own assessment is still to come (ADR-0958).
 */
export async function admitPendingNormalization(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
) {
  const inspection = await inspectConfiguredDocumentNormalization({
    repositoryRoot: context.storage.paths.repositoryRoot,
  });
  const sources = new Map(
    (
      (state.stageData.sourceCapture as ReturnType<typeof captureConvergenceSources> | undefined)
        ?.sources ?? state.baseline.sources
    ).map((source) => [source.path, source.contentHash]),
  );
  const parked = mergeParkedSources(
    await carriedParkedSources(context.storage, state),
    obligationParkedSources(state),
  );
  const pending = admitNormalizationDocuments(
    // ADR-0594: a protected skill path never holds the pipeline, like a parked document.
    inspection.pendingDocuments.filter(normalizationMayRewrite),
    sources,
    normalizationRejections(state),
    parked,
  );
  const awaiting = pathsAwaitingAssessment(state, parked);
  const fresh = pending.fresh.filter((path) => !awaiting.has(path));
  const regenerate = new Map([...pending.regenerate].filter(([path]) => !awaiting.has(path)));
  return {
    inspection,
    admission: { fresh, regenerate, parked: pending.parked },
    unassessed: pending.fresh.length + pending.regenerate.size - fresh.length - regenerate.size,
  };
}

export interface NormalizationWork {
  /** Whether the paths are rejected documents that regenerate one at a time. */
  regenerating: boolean;
  /** Every admitted path of the chosen group, sorted, whether or not the delegation covers it. */
  admitted: string[];
  /** The paths to pack from, in rotation order. Held ones appear only when nothing is free. */
  paths: string[];
  /** Whether at least one of `paths` is free of another writer's hold. */
  free: boolean;
  /** Who holds the documents that were left out or, when nothing is free, that are waited for. */
  held: AssignmentPathRefusal[];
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
}): Promise<NormalizationWork> {
  // Rotate lexicographically after the last family, so rejected families cannot monopolize a cycle.
  const cursor =
    typeof input.state.stageData.normalizationCursor === "string"
      ? input.state.stageData.normalizationCursor
      : "";
  const group = (paths: readonly string[], regenerating: boolean) => {
    const admitted = paths.toSorted();
    const scoped = [
      ...admitted.filter((path) => path > cursor),
      ...admitted.filter((path) => path <= cursor),
    ].filter((path) => pathWithinConvergenceRoots(path, [...input.normalizationRoots]));
    return { regenerating, admitted, scoped };
  };
  const groups = [group(input.fresh, false), group([...input.regenerate.keys()], true)].filter(
    ({ admitted }) => admitted.length > 0,
  );
  const first = groups[0];
  if (first === undefined)
    return { regenerating: false, admitted: [], paths: [], free: false, held: [] };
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
  const { regenerating, admitted, paths, free } = chosen;
  return { regenerating, admitted, paths, free, held };
}
