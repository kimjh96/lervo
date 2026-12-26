import type {
  KnowledgeConvergenceBaseline,
  KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { convergenceAssessmentSources } from "./assessment-scope.js";
import { boundParkedSources, obligationParkedSources } from "./convergence-parking.js";
import {
  carriedCanonicalApproval,
  carriedCanonicalAssessment,
} from "./canonical-assessment-carry.js";
import { carriedNormalization } from "./normalization-batch-carry.js";
import { boundNormalizationRejections } from "./normalization-rejection.js";

/** The exact bytes a canonical review span judged, recorded with the span. */
export interface JudgedSource {
  path: string;
  contentHash: string;
}

export function judgedSources(
  sources: readonly { path: string; contentHash: string }[],
): JudgedSource[] {
  return sources.map(({ path, contentHash }) => ({ path, contentHash }));
}

/** A rejected canonical workset's one feedback retry (ADR-0479), with the bytes it judged. */
export interface CanonicalReviewRetry {
  offset: number;
  count: number;
  rationale: string;
  sources?: JudgedSource[];
}

/**
 * ADR-0847: the retry recorded in `stageData` that the workset at `offset` holding `workset` may
 * use. A retry that names the bytes it judged belongs to a workset holding exactly those bytes in
 * that order, so a carried retry never reaches a source it did not judge. One recorded before
 * retries named their bytes applies by offset alone, as it did inside its own obligation; carrying
 * starts it over.
 */
export function canonicalReviewRetryFor(
  stageData: Readonly<Record<string, unknown>>,
  offset: number,
  workset: readonly { path: string; contentHash: string }[],
): CanonicalReviewRetry | null {
  const value = stageData.canonicalReviewRetry;
  if (value === null || typeof value !== "object") return null;
  const retry = value as CanonicalReviewRetry;
  if (retry.offset !== offset) return null;
  if (retry.sources === undefined) return retry;
  const judged = retry.sources;
  return judged.length === workset.length &&
    judged.every(
      (source, index) =>
        source.path === workset[index]!.path && source.contentHash === workset[index]!.contentHash,
    )
    ? retry
    : null;
}

/**
 * ADR-0847: a canonical review span carries to a successor only over the bytes it judged. Sources
 * that left the assessment scope (settled or removed) drop out; the rest must keep their bytes and
 * stay adjacent in the successor's scope, and the span moves to where they now stand. Anything
 * else, including a span written before spans named their sources, starts over.
 */
function rebasedSpan(
  value: unknown,
  scope: readonly { path: string; contentHash: string }[],
): Record<string, unknown> | null {
  if (value === null || typeof value !== "object") return null;
  const span = value as { sources?: unknown; end?: unknown };
  if (!Array.isArray(span.sources)) return null;
  const positions = new Map(scope.map((source, index) => [source.path, index]));
  const kept: JudgedSource[] = [];
  const indexes: number[] = [];
  for (const item of span.sources as Partial<JudgedSource>[]) {
    const index = positions.get(String(item?.path));
    if (index === undefined) continue;
    if (scope[index]!.contentHash !== item.contentHash) return null;
    kept.push({ path: scope[index]!.path, contentHash: scope[index]!.contentHash });
    indexes.push(index);
  }
  if (indexes.length === 0 || indexes.some((index, at) => index !== indexes[0]! + at)) return null;
  return {
    ...(value as Record<string, unknown>),
    offset: indexes[0],
    ...("end" in span ? { end: indexes[0]! + indexes.length } : {}),
    sources: kept,
  };
}

/** ADR-0858: sources held back from an approved batch that still bind the given bytes. */
export function boundHeldSources(
  value: unknown,
  scope: readonly { path: string; contentHash: string }[],
): JudgedSource[] {
  if (!Array.isArray(value)) return [];
  const hashes = new Map(scope.map((source) => [source.path, source.contentHash]));
  return (value as Partial<JudgedSource>[])
    .filter((item) => hashes.get(String(item?.path)) === item?.contentHash)
    .map((item) => ({ path: String(item.path), contentHash: String(item.contentHash) }));
}

/**
 * ADR-0847: what a superseded obligation proved about bytes the successor still has. A rejected
 * canonical workset keeps its one feedback retry, a halved span keeps its limit, and parked sources
 * stay parked, so a repository that changes faster than a review round still reaches isolation.
 * The canonical cursor is not carried: settled sources already left the successor's scope. The
 * normalization cursor is, because it only says where the next batch starts among documents that are
 * still pending, and so are the rejections of unchanged bytes: without them every new commit began
 * again at the first documents and forgot why they failed (pli_e9fd6a48). A finished
 * assessment that was not used yet goes along over unchanged bytes, with its review approval
 * when it has one (ADR-0852 §6). A source held back from an approved batch stays held, so the
 * successor still judges it alone (ADR-0858). The documents of a finished batch without a review go
 * along too, so that the successor has them reviewed first (ADR-0992).
 */
export async function carriedConvergenceProgress(
  repositoryRoot: string,
  predecessor: KnowledgeConvergenceInput,
  baseline: KnowledgeConvergenceBaseline,
): Promise<Record<string, unknown>> {
  const scope = convergenceAssessmentSources({ ...predecessor, baseline, stageData: {} });
  const retry = rebasedSpan(predecessor.stageData.canonicalReviewRetry, scope);
  const isolation = rebasedSpan(predecessor.stageData.canonicalIsolation, scope);
  const held = boundHeldSources(predecessor.stageData.canonicalHeldSources, scope);
  const parked = await boundParkedSources(
    repositoryRoot,
    obligationParkedSources(predecessor),
    baseline.sources,
  );
  const assessment = carriedCanonicalAssessment(predecessor, baseline, scope);
  const approval = assessment === null ? null : carriedCanonicalApproval(predecessor);
  const cursor = predecessor.stageData.normalizationCursor;
  const normalization = carriedNormalization(predecessor, baseline);
  const rejections = boundNormalizationRejections(predecessor, baseline.sources);
  return {
    ...(retry === null ? {} : { canonicalReviewRetry: retry }),
    ...(assessment === null ? {} : { carriedAssessment: assessment }),
    ...(approval === null ? {} : { carriedApproval: approval }),
    ...(isolation === null ? {} : { canonicalIsolation: isolation }),
    ...(parked.length === 0 ? {} : { parkedSources: parked }),
    ...(held.length === 0 ? {} : { canonicalHeldSources: held }),
    ...(typeof cursor === "string" && cursor !== "" ? { normalizationCursor: cursor } : {}),
    ...(normalization === null ? {} : { carriedNormalization: normalization }),
    ...(Object.keys(rejections).length === 0 ? {} : { normalizationRejections: rejections }),
  };
}
