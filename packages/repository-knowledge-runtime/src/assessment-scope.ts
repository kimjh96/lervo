import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { convergenceSourcePath } from "./source-capture.js";

/** One source of the assessment list and the exact bytes its assessment binds. */
interface BoundSource {
  path: string;
  contentHash: string;
}

/**
 * The sources this obligation's own integrations rewrote before their assessment, with the bytes
 * those integrations wrote. The list the cursor walks keeps its order and length; only the bytes
 * an unsettled source is assessed by move.
 */
function reboundSources(state: KnowledgeConvergenceInput): BoundSource[] {
  return (state.stageData.assessmentRebound as BoundSource[] | null | undefined) ?? [];
}

/** The capture this obligation last settled: the baseline plus its own approved writes. */
export function obligationCapturedSources(
  state: KnowledgeConvergenceInput,
): KnowledgeConvergenceInput["baseline"]["sources"] {
  const capture = state.stageData.sourceCapture as
    { sources: KnowledgeConvergenceInput["baseline"]["sources"] } | undefined;
  return capture?.sources ?? state.baseline.sources;
}

/** The stage data of a canonical pass that starts over a new list, which no integration rewrote. */
export function newAssessmentPass(
  assessmentSources: KnowledgeConvergenceInput["baseline"]["sources"],
) {
  return { canonicalOffset: 0, assessmentRebound: null, assessmentSources };
}

/**
 * What an integration that wrote `written` leaves for the assessments still to come. A source at
 * or after the new cursor that nothing settled is assessed by the approved bytes written over it,
 * and one held for its own assessment (ADR-0858) stays held by those bytes. A settled source, and
 * one behind the cursor, keeps the bytes it was judged by, so its recorded decision still proves
 * what it proved.
 */
export function rebindAssessmentSources(
  state: KnowledgeConvergenceInput,
  input: {
    offset: number;
    settled: ReadonlySet<string>;
    held: readonly BoundSource[];
    written: readonly BoundSource[];
  },
): { assessmentRebound: BoundSource[]; canonicalHeldSources: BoundSource[] } {
  const ahead = new Set(
    convergenceAssessmentSources(state)
      .slice(input.offset)
      .map((source) => source.path)
      .filter((path) => !input.settled.has(path)),
  );
  const written = new Map(
    input.written
      .filter((source) => ahead.has(source.path))
      .map((source) => [source.path, source] as const),
  );
  return {
    assessmentRebound: [
      ...reboundSources(state).filter((source) => !written.has(source.path)),
      ...written.values(),
    ],
    canonicalHeldSources: input.held.map((source) => written.get(source.path) ?? source),
  };
}

/** How many sources of the assessment list this obligation has passed. */
export function canonicalCursor(state: KnowledgeConvergenceInput): number {
  return Number(state.stageData.canonicalOffset ?? 0);
}

/** Sensitive sources stay local, explicit policy exclusions stay visible, and opaque assets retain obligations. */
export function convergenceAssessmentSources(state: KnowledgeConvergenceInput) {
  const sources = (state.stageData.assessmentSources ??
    state.baseline.sources) as typeof state.baseline.sources;
  const dispositions = new Map(state.baseline.sourceDispositions?.map((item) => [item.path, item]));
  const obligations =
    state.baseline.assessmentPaths === undefined ? null : new Set(state.baseline.assessmentPaths);
  const rebound = new Map(reboundSources(state).map((item) => [item.path, item.contentHash]));
  const inScope = sources.filter(
    (source) =>
      source.kind === "text" &&
      convergenceSourcePath(source.path) &&
      (obligations === null || obligations.has(source.path)) &&
      !["sensitive_local", "policy_excluded"].includes(
        dispositions.get(source.path)?.kind ?? "semantic_source",
      ),
  );
  return rebound.size === 0
    ? inScope
    : inScope.map((source) => ({
        ...source,
        contentHash: rebound.get(source.path) ?? source.contentHash,
      }));
}
