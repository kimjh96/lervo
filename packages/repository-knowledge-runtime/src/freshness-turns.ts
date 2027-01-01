import { inOneOrder } from "@lervo/name-order-contract";
import type {
  DocumentFreshnessCandidateV1,
  DocumentFreshnessPolicy,
  DocumentFreshnessTurns,
} from "@lervo/repository-knowledge";

import { freshnessRegenerationEvidence } from "./freshness-regeneration.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";

/** Documents whose last turn is kept; the ones served longest ago leave first and count as new. */
const MAXIMUM_FRESHNESS_TURNS = 512;

/** Requests of one day that a document asked over several pages leaves to the documents waiting. */
const REQUESTS_KEPT_FOR_WAITING_DOCUMENTS = 2;

/** Daily turns one question over several parts may take: a longer one is asked in smaller ones. */
const TURNS_FOR_JOINED_PARTS = 2;
/** The same for a question of one part, in whose place no smaller one can be asked. */
const TURNS_FOR_ONE_PART = 7;

/** How long one cycle keeps giving the slot of a finding that asked nothing to the next one. */
const FRESHNESS_STANDBY_MILLISECONDS = 20_000;

/** ADR-1070: the document had its turn at `at`, so documents without one go before it. */
export function recordFreshnessTurn(
  state: Pick<FreshnessCycleState, "turns">,
  documentPath: string,
  at: Date,
): void {
  const { [documentPath]: _earlier, ...others } = state.turns ?? {};
  const newestFirst = [
    [documentPath, at.toISOString()] as const,
    ...Object.entries(others).sort(([, left], [, right]) => inOneOrder(right, left)),
  ];
  state.turns = Object.fromEntries(newestFirst.slice(0, MAXIMUM_FRESHNESS_TURNS));
}

/**
 * ADR-1070: findings whose work began and is not finished: pages wait for their rest (ADR-0791),
 * or a rejected answer is asked once more (ADR-0561).
 */
function continuingFreshnessFindings(
  state: Pick<FreshnessCycleState, "pageAnswers">,
  candidates: readonly DocumentFreshnessCandidateV1[],
): ReadonlySet<string> {
  const rejected = candidates.filter((candidate) => candidate.state === "rejected");
  return new Set([
    ...Object.keys(state.pageAnswers ?? {}),
    ...rejected
      .map((candidate) => candidate.findingDigest)
      .filter((digest) => freshnessRegenerationEvidence(candidates, digest) !== undefined),
  ]);
}

/**
 * ADR-1070: what one finding may spend now. While other documents wait, the pages after its first
 * request leave them a share of the day; the first request itself is never held back for them.
 */
export function freshnessTurnTokens(input: {
  available: number;
  maximumTokensPerCandidate: number;
  othersWait: boolean;
}): number {
  const { available, maximumTokensPerCandidate } = input;
  if (!input.othersWait) return available;
  return Math.max(
    Math.min(available, maximumTokensPerCandidate),
    available - REQUESTS_KEPT_FOR_WAITING_DOCUMENTS * maximumTokensPerCandidate,
  );
}

/**
 * ADR-1218: the most requests that carry every change of a question whole. Past it a large change is
 * told by a list. It is no share of the day's budget: that one bounds the spend, not what is asked.
 */
export const FRESHNESS_WHOLE_CHANGE_REQUESTS = 5;

/**
 * ADR-1164: the most requests a question of `parts` parts may take: what its document's turns
 * pay while other documents wait. A longer one would hold the first turn of each day until
 * its last page, and lose every answer when one of its files changes before that.
 */
export function freshnessQuestionRequests(
  {
    maximumTokensPerCandidate,
    maximumTokensPerDay,
  }: Pick<DocumentFreshnessPolicy, "maximumTokensPerCandidate" | "maximumTokensPerDay">,
  parts: number,
): number {
  const turn = freshnessTurnTokens({
    available: maximumTokensPerDay,
    maximumTokensPerCandidate,
    othersWait: true,
  });
  // A day that pays less than one request pays none, and admission says so by itself.
  const requests = Math.max(1, Math.floor(turn / maximumTokensPerCandidate));
  return (parts > 1 ? TURNS_FOR_JOINED_PARTS : TURNS_FOR_ONE_PART) * requests;
}

/** ADR-1070: what the order of the findings reads about earlier turns. */
export function freshnessTurnsSoFar(
  state: Pick<FreshnessCycleState, "turns" | "pageAnswers">,
  candidates: readonly DocumentFreshnessCandidateV1[],
  day: string,
): DocumentFreshnessTurns {
  return {
    lastTurn: state.turns ?? {},
    continuing: continuingFreshnessFindings(state, candidates),
    day,
  };
}

/**
 * ADR-1070: the slots of one cycle, in order. A finding that asked nothing passes its slot to the
 * next finding that only the per-cycle count left out.
 */
export function freshnessSlots<Finding>(input: {
  admitted: readonly Finding[];
  standby: readonly Finding[];
  now(): Date;
  signal: AbortSignal;
}) {
  const queue = [...input.admitted];
  const standby = [...input.standby];
  const startedAt = input.now().getTime();
  let standbyTaken = 0;
  const taken: Finding[] = [];
  return {
    next(): Finding | undefined {
      const finding = queue.shift();
      if (finding !== undefined) taken.push(finding);
      return finding;
    },
    /** The findings that had a slot, asked or not. */
    taken: () => taken,
    /** Findings that still have a slot in this cycle. */
    remaining: () => queue.length,
    othersWait: () => standby.length > 0,
    standbyTaken: () => standbyTaken,
    /** The same slot goes on with a smaller question about the same document (ADR-1134). */
    goOnWith: (finding: Finding): void => void queue.unshift(finding),
    passOn(): void {
      const elapsed = input.now().getTime() - startedAt;
      if (input.signal.aborted || elapsed >= FRESHNESS_STANDBY_MILLISECONDS) return;
      const next = standby.shift();
      if (next === undefined) return;
      queue.unshift(next);
      standbyTaken += 1;
    },
  };
}
