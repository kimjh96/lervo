import type {
  DocumentFreshnessCandidateV1,
  DocumentFreshnessObservation,
  PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";

/** The states of a candidate that leave its finding nothing to ask. */
const SETTLED: ReadonlySet<DocumentFreshnessCandidateV1["state"]> = new Set([
  "verified",
  "applied",
]);

/**
 * ADR-1184: what the cycles of one reserved turn share. Reading the repository is the longest part
 * of a turn, so its cycles work from one observation, and each asks about documents that no
 * earlier cycle of the turn took.
 */
export interface ReservedFreshnessTurn {
  /** The observation of the turn, without the findings that settled since it was made. */
  observation(
    observe: () => Promise<DocumentFreshnessObservation | undefined>,
    candidates: readonly DocumentFreshnessCandidateV1[],
  ): Promise<DocumentFreshnessObservation | undefined>;
  /** The findings whose documents had no question in this turn. */
  untaken(
    ordered: readonly PrioritizedDocumentFreshnessFinding[],
  ): PrioritizedDocumentFreshnessFinding[];
  /** A cycle ended: the findings it took, and whether today still pays for one it did not. */
  ended(entries: readonly PrioritizedDocumentFreshnessFinding[], othersWait: boolean): void;
  /** How many documents the turn took so far. */
  taken(): number;
  /** Whether a finding may wait that the turn did not take; true until a cycle has looked. */
  othersWait(): boolean;
}

export function reservedFreshnessTurn(
  /** Called once the turn has its observation: what follows asks about it. */
  observed: () => void = () => undefined,
): ReservedFreshnessTurn {
  let kept: DocumentFreshnessObservation | undefined;
  const taken = new Set<string>();
  // Until a cycle of the turn has looked, a review left by an earlier turn may stand before others.
  let othersWait = true;
  return {
    async observation(observe, candidates) {
      if (kept === undefined) {
        kept = await observe();
        if (kept !== undefined) observed();
        return kept;
      }
      const settled = new Set(
        candidates
          .filter(({ state, documentPath }) => SETTLED.has(state) && taken.has(documentPath))
          .map(({ findingDigest }) => findingDigest),
      );
      return {
        ...kept,
        findings: kept.findings.filter(({ findingDigest }) => !settled.has(findingDigest)),
      };
    },
    untaken: (ordered) => ordered.filter(({ finding }) => !taken.has(finding.documentPath)),
    ended(entries, waiting) {
      for (const { finding } of entries) taken.add(finding.documentPath);
      othersWait = waiting;
    },
    taken: () => taken.size,
    othersWait: () => othersWait,
  };
}
