import {
  canonicalJson,
  freshnessQuestionParts,
  sha256,
  DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessPolicy,
  type DocumentFreshnessOwnership,
  type PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";
import {
  evidenceGivenUpSince,
  evidenceRecoveryExhausted,
  type EvidenceRecovery,
} from "./freshness-evidence-recovery.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { generateFreshnessCandidate } from "./freshness-candidate-generation.js";
import { isFreshnessRequestDeferral } from "./freshness-candidate-request.js";
import { freshnessRegenerationEvidence } from "./freshness-regeneration.js";
import { DocumentFreshnessOperationError } from "./freshness-document-io.js";
import { appendFreshnessMaintenanceEvent } from "./freshness-maintenance-events.js";
import type { narrowerFreshnessQuestions } from "./freshness-narrower-question.js";
import { freshnessSpendRecord } from "./freshness-spend-record.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";
import { freshnessSlots, freshnessTurnTokens, recordFreshnessTurn } from "./freshness-turns.js";

/**
 * ADR-0754: a request split by changed path is sent where ADR-0751 deferred it, so a recovery
 * exhausted before paging opens again once.
 */
const FRESHNESS_REQUEST_PAGING = "lervo.document-freshness.request-pages.v1";
/**
 * ADR-0780: a request the document keeps over its bound is split by the document's sections where
 * ADR-0751 deferred it, so a recovery exhausted before section pages opens again once.
 */
const FRESHNESS_DOCUMENT_PAGING = "lervo.document-freshness.document-pages.v1";
/**
 * ADR-0790: a path whose diff fits no page alone is cut into pieces of its hunks where ADR-0751
 * deferred it, so a recovery exhausted before diff pieces opens again once.
 */
const FRESHNESS_DIFF_PIECES = "lervo.document-freshness.diff-pieces.v1";
/**
 * ADR-0791: pages a day's budget cannot pay are asked on later days where ADR-0754 deferred them,
 * so a recovery exhausted before pages across days opens again once.
 */
const FRESHNESS_PAGES_ACROSS_DAYS = "lervo.document-freshness.pages-across-days.v1";
/**
 * ADR-1070: many changes, a reviewed Lervo file, and a link that is not read no longer withhold a
 * request, so a recovery exhausted by one of them opens again once.
 */
const FRESHNESS_EVIDENCE_GAPS = "lervo.document-freshness.evidence-gaps.v1";
/** ADR-1119: a finding whose diff was over the old bound of one path is admitted once more. */
const FRESHNESS_WHOLE_DIFFS = "lervo.document-freshness.whole-diffs.v1";
/** ADR-1134: a folder with too many changed files is told by a list, so its finding opens again. */
const FRESHNESS_LISTED_FOLDERS = "lervo.document-freshness.listed-folders.v1";
/** ADR-1218: a file with too large a change is told by a list, so its finding opens again. */
const FRESHNESS_LISTED_FILES = "lervo.document-freshness.listed-files.v1";
/** Gaps one recovery record keeps; the receipt's artifact holds the same ones. */
const MAXIMUM_RECORDED_GAPS = 16;

export function freshnessRecoveryKey(
  entry: Pick<PrioritizedDocumentFreshnessFinding, "finding">,
  policy: DocumentFreshnessPolicy,
): string {
  const parts = freshnessQuestionParts(entry.finding);
  return sha256(
    canonicalJson([
      entry.finding.documentPath,
      entry.finding.documentHash,
      entry.finding.connectedPathChanges,
      entry.finding.references,
      policy,
      DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
      FRESHNESS_REQUEST_PAGING,
      FRESHNESS_DOCUMENT_PAGING,
      FRESHNESS_DIFF_PIECES,
      FRESHNESS_PAGES_ACROSS_DAYS,
      FRESHNESS_EVIDENCE_GAPS,
      FRESHNESS_WHOLE_DIFFS,
      FRESHNESS_LISTED_FOLDERS,
      FRESHNESS_LISTED_FILES,
      ...(entry.finding.removedNames === undefined ? [] : [entry.finding.removedNames]),
      // What a reason names without a path change is evidence too (ADR-1117).
      ...(entry.finding.namedObjects === undefined
        ? []
        : [{ namedObjects: entry.finding.namedObjects }]),
      // Without the amendments that only inform, a question has the same changes and fewer parts,
      // and its requests carry fewer documents: that is a smaller question (ADR-1164).
      ...(parts > 1 ? [{ parts }] : []),
    ]),
  );
}

/** ADR-0721: how long one cycle keeps paging a finding's evidence before the next cycle resumes it. */
export const EVIDENCE_PAGING_MILLISECONDS = 20_000;

/** Records one deferred evidence page as the finding's recovery state and its maintenance event. */
async function recordEvidenceDeferral(input: {
  storage: FreshnessGenerationContext["storage"];
  workKey: string;
  entry: PrioritizedDocumentFreshnessFinding;
  prior: EvidenceRecovery | undefined;
  outcome: Extract<
    Awaited<ReturnType<typeof generateFreshnessCandidate>>,
    { status: "evidence_deferred" }
  >;
  predecessorCandidateId: string | null;
  now: Date;
}): Promise<EvidenceRecovery> {
  const { outcome, entry } = input;
  const attempts = Math.min(16, (input.prior?.attempts ?? 0) + 1);
  // A request not sent (ADR-0751) keeps its reason once exhausted, so status still says why.
  const unsent = isFreshnessRequestDeferral(outcome.reason);
  const exhausted = evidenceRecoveryExhausted({ attempts, nextCursor: outcome.nextCursor });
  const record: EvidenceRecovery = {
    attempts,
    receiptHash: outcome.receiptHash,
    nextCursor: attempts >= 8 ? null : outcome.nextCursor,
    reason: exhausted && !unsent ? "freshness_evidence_recovery_exhausted" : outcome.reason,
    ...(outcome.gaps === undefined || outcome.gaps.length === 0
      ? {}
      : { gaps: outcome.gaps.slice(0, MAXIMUM_RECORDED_GAPS) }),
  };
  appendFreshnessMaintenanceEvent({
    storage: input.storage,
    type: "document.freshness.evidence.recovered",
    receiptHash: (
      await input.storage.artifacts.put(canonicalJson({ workKey: input.workKey, ...record }))
    ).contentHash,
    occurredAt: input.now.toISOString(),
    payload: {
      findingDigest: entry.finding.findingDigest,
      documentHash: entry.finding.documentHash,
      evidenceContractHash: DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
      outcome: exhausted
        ? "exhausted"
        : outcome.reason === "freshness_evidence_unavailable"
          ? "unavailable"
          : "incomplete",
      predecessorCandidateId: input.predecessorCandidateId,
      attempt: attempts,
    },
  });
  return record;
}

/** The states of a candidate whose checks passed. */
const VERIFIED_STATES: ReadonlySet<DocumentFreshnessCandidateV1["state"]> = new Set([
  "verified",
  "verified_pending_cross_check",
  "suggested",
  "applied",
  "partially_applied",
]);

type GenerationRequest = Parameters<typeof generateFreshnessCandidate>[0];
type FinishedGeneration = Exclude<
  Awaited<ReturnType<typeof generateFreshnessCandidate>>,
  { status: "evidence_deferred" }
>;

/**
 * ADR-0721: generates a finding's candidate, reading each further evidence page in the same cycle
 * while the recovery has a cursor, so a finding costs one observation of every finding instead of
 * one per page. Null when this cycle stops: the evidence is exhausted or unavailable, the paging
 * bound passed, the run was cancelled, or the document changed under the generation.
 */
async function generateWithEvidencePaging(input: {
  context: FreshnessGenerationContext;
  workKey: string;
  entry: PrioritizedDocumentFreshnessFinding;
  prior: EvidenceRecovery | undefined;
  recovery: NonNullable<FreshnessCycleState["evidenceRecovery"]>;
  now: Date;
  request: Omit<GenerationRequest, "evidenceCursor">;
}): Promise<FinishedGeneration | null> {
  const startedAt = input.context.now().getTime();
  let cursor = input.prior;
  for (;;) {
    let outcome: Awaited<ReturnType<typeof generateFreshnessCandidate>>;
    try {
      outcome = await generateFreshnessCandidate({
        ...input.request,
        ...(cursor?.nextCursor == null ? {} : { evidenceCursor: cursor.nextCursor }),
      });
    } catch (error) {
      if (error instanceof DocumentFreshnessOperationError) return null;
      throw error;
    }
    if (outcome.status !== "evidence_deferred") return outcome;
    cursor = await recordEvidenceDeferral({
      storage: input.context.storage,
      workKey: input.workKey,
      entry: input.entry,
      prior: cursor,
      outcome,
      predecessorCandidateId: input.request.predecessorCandidateId ?? null,
      now: input.now,
    });
    input.recovery[input.workKey] = cursor;
    if (
      cursor.nextCursor === null ||
      input.context.signal.aborted ||
      input.context.now().getTime() - startedAt >= EVIDENCE_PAGING_MILLISECONDS
    )
      return null;
  }
}

/**
 * Asks about the admitted findings in order. A finding that asked nothing gives its slot to the
 * next `standby` finding (ADR-1070), so a document whose evidence is not there holds up no other.
 */
export async function processFreshnessFindings(input: {
  context: FreshnessGenerationContext;
  admitted: PrioritizedDocumentFreshnessFinding[];
  /** Findings only the per-cycle count left out, in order. */
  standby?: readonly PrioritizedDocumentFreshnessFinding[];
  /** The question to ask in place of one whose evidence was just given up (ADR-1134). */
  narrower?: ReturnType<typeof narrowerFreshnessQuestions>["after"];
  candidates: DocumentFreshnessCandidateV1[];
  contents: Map<string, Buffer>;
  ownershipOf(path: string): DocumentFreshnessOwnership;
  policy: DocumentFreshnessPolicy;
  state: FreshnessCycleState;
  now: Date;
  autoApply: boolean;
}) {
  const { context, candidates, contents, ownershipOf, policy, state, now, autoApply } = input;
  const slots = freshnessSlots({
    admitted: input.admitted,
    standby: input.standby ?? [],
    now: context.now,
    signal: context.signal,
  });
  let candidateCount = 0;
  let verifiedCount = 0;
  let appliedCount = 0;
  let tokensObserved = 0;
  let disagreements = 0;
  let skippedForBudget = 0;
  let deferred: string | null = null;
  const recovery: NonNullable<FreshnessCycleState["evidenceRecovery"]> = {
    ...state.evidenceRecovery,
  };
  for (let entry = slots.next(); entry !== undefined; entry = slots.next()) {
    const workKey = freshnessRecoveryKey(entry, policy);
    const priorRecovery = state.evidenceRecovery?.[workKey];
    if (priorRecovery !== undefined && evidenceRecoveryExhausted(priorRecovery)) {
      recovery[workKey] = priorRecovery;
      slots.passOn();
      continue;
    }
    const attempt = candidates.filter(
      (candidate) => candidate.findingDigest === entry.finding.findingDigest,
    ).length;
    const regeneration = freshnessRegenerationEvidence(candidates, entry.finding.findingDigest);
    const predecessor = candidates.find(
      (candidate) =>
        candidate.documentPath === entry.finding.documentPath &&
        candidate.state === "superseded" &&
        candidate.rejection?.reasonCode === "candidate_invalid",
    );
    const digest = entry.finding.findingDigest;
    const pageAnswers = state.pageAnswers?.[digest];
    const spend = freshnessSpendRecord(context.storage.paths.repositoryRoot, state, digest);
    const outcome = await generateWithEvidencePaging({
      context,
      workKey,
      entry,
      prior: priorRecovery,
      recovery,
      now,
      request: {
        context,
        entry,
        content: contents.get(entry.finding.documentPath)!,
        documentOwnership: ownershipOf(entry.finding.documentPath),
        attempt,
        policy,
        autoApply,
        // ADR-0754: admission reserved one candidate budget for each finding still to come.
        tokensAvailable: freshnessTurnTokens({
          available:
            policy.maximumTokensPerDay -
            state.budget.tokensUsed -
            slots.remaining() * policy.maximumTokensPerCandidate,
          maximumTokensPerCandidate: policy.maximumTokensPerCandidate,
          othersWait: slots.othersWait(),
        }),
        ...(predecessor === undefined ? {} : { predecessorCandidateId: predecessor.candidateId }),
        ...(regeneration === undefined ? {} : { regeneration }),
        ...(pageAnswers === undefined ? {} : { pageAnswers }),
        recordSpend: spend.record,
      },
    });
    if (outcome === null) {
      const spent = spend.settle();
      tokensObserved += spent;
      const evidence = recovery[workKey];
      const smaller =
        evidence?.nextCursor === null ? await input.narrower?.(entry, recovery) : undefined;
      if (smaller != null) {
        slots.goOnWith(smaller);
        continue;
      }
      // Evidence with a cursor goes on in the next cycle, and one failed read is tried once more.
      if (evidence !== undefined && evidenceRecoveryExhausted(evidence))
        recordFreshnessTurn(state, entry.finding.documentPath, now);
      if (spent === 0 && evidence?.nextCursor == null) slots.passOn();
      continue;
    }
    // ADR-0587: a call abandoned for an upgrade is charged; it may have spent tokens.
    const spent = spend.settle(outcome.tokensObserved);
    tokensObserved += spent;
    // ADR-0791, ADR-0972: the pages answered so far wait for the cycle that asks the rest.
    if ("carried" in outcome && outcome.carried !== undefined)
      state.pageAnswers = { ...state.pageAnswers, [digest]: outcome.carried };
    if (outcome.status === "deferred") {
      deferred = outcome.reason;
      break;
    }
    if (outcome.status === "skipped_for_budget") {
      skippedForBudget += 1;
      if (spent > 0) recordFreshnessTurn(state, entry.finding.documentPath, now);
      else slots.passOn();
      continue;
    }
    if (state.pageAnswers?.[digest] !== undefined) {
      const { [digest]: _settled, ...rest } = state.pageAnswers;
      state.pageAnswers = rest;
    }
    delete recovery[workKey];
    recordFreshnessTurn(state, entry.finding.documentPath, now);
    candidateCount += 1;
    state.budget.attempts += 1;
    if (VERIFIED_STATES.has(outcome.candidate.state)) {
      verifiedCount += 1;
      state.budget.verified += 1;
    }
    if (outcome.candidate.state === "applied" || outcome.candidate.state === "partially_applied")
      appliedCount += 1;
    // A disagreement or an undetermined answer regenerates once, so the stage runs again.
    if (
      freshnessRegenerationEvidence([outcome.candidate], entry.finding.findingDigest) !== undefined
    )
      disagreements += 1;
  }
  return {
    candidateCount,
    verifiedCount,
    appliedCount,
    tokensObserved,
    disagreements,
    skippedForBudget,
    deferred,
    recovery,
    /** Questions given up in this cycle; the next one may ask a smaller one (ADR-1125). */
    givenUp: evidenceGivenUpSince(state.evidenceRecovery, recovery),
    standbyTaken: slots.standbyTaken(),
    taken: slots.taken(),
  };
}
