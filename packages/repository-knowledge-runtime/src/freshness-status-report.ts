import { inOneOrder } from "@lervo/name-order-contract";
import {
  documentFreshnessHeld,
  documentFreshnessPolicy,
  documentFreshnessSummaryStatus,
  documentsUnjudgedForTheirNames,
  type DocumentsUnjudgedForTheirNames,
  loadRepositoryKnowledgePolicy,
  type DocumentFreshnessDebt,
  type DocumentFreshnessHold,
  type DocumentFreshnessSummary,
  type DocumentFreshnessSummaryStatus,
} from "@lervo/repository-knowledge";

import { evidenceRecoveryCounts } from "./freshness-evidence-recovery.js";
import { freshnessFixPlaces, type FreshnessFixPlaces } from "./freshness-fix-places.js";
import {
  listFreshnessCandidates,
  listFreshnessHolds,
  readFreshnessCycleState,
  type FreshnessCycleState,
} from "./freshness-state-store.js";
import {
  readOvertakenProposalReview,
  type OvertakenProposalReviewRead,
} from "./knowledge-proposal-review-record.js";
import { knowledgeStoreViewInspection } from "./knowledge-store-view-inspection.js";
import { knowledgeStoreViewLocation } from "./knowledge-store-view-location.js";
import {
  readKnowledgeStoreViewRecoveries,
  type KnowledgeStoreViewRecoveriesRead,
} from "./knowledge-store-view-recovery.js";
import { documentCheckStatus, type DocumentCheckStatus } from "./maintenance-steps-status.js";

const MAXIMUM_LISTED = 64;
/** How long an applied edit stays in the counts and notices that say what Lervo did. */
export const APPLIED_NOTICE_MILLISECONDS = 24 * 3_600_000;

export interface DocumentFreshnessStatusReport {
  schemaVersion: 1;
  kind: "document_freshness.status";
  enabled: boolean;
  /** Additive: when a turn last checked the documents, and since when that check waits. */
  check?: DocumentCheckStatus;
  /**
   * Additive (ADR-0716): writes that stopped part-way in the knowledge store view. Absent when the
   * stage runs in no view.
   */
  viewRecoveries?: KnowledgeStoreViewRecoveriesRead;
  /**
   * Additive (ADR-1181): where the fixes applied in the store view stand, and how the last review
   * of overtaken proposals went. Absent when the stage runs in no view.
   */
  fixes?: FreshnessFixPlaces;
  proposalReview?: OvertakenProposalReviewRead;
  /** Additive (ADR-0716): the suspicion queue's health from the last observed cycle. */
  suspicionQueue?: FreshnessCycleState["suspicionQueue"];
  /** Additive (ADR-1066): the removed code name check's health from the last observed cycle. */
  codeNames?: FreshnessCycleState["codeNames"];
  /** Additive (ADR-1152): what the last cycle could not learn from history of absent paths. */
  pathHistory?: FreshnessCycleState["pathHistory"];
  /** Additive (ADR-1070): documents never judged for their names, or why they are unknown. */
  unjudgedNames?: DocumentsUnjudgedForTheirNames;
  /** Additive (ADR-0716): the summary set with margins; null when the web cannot be read. */
  summarySet?: DocumentFreshnessSummaryStatus | null;
  counts: { byState: Record<string, number>; byPriority: Record<string, number> };
  oldestOpen: { candidateId: string; documentPath: string; ageSeconds: number } | null;
  budget: {
    day: string;
    tokensUsed: number;
    maximumTokensPerDay: number;
    attempts: number;
    verified: number;
  };
  holds: Array<Pick<DocumentFreshnessHold, "documentPath" | "reason" | "until">>;
  recentApplies: Array<{ candidateId: string; documentPath: string; timeToFreshSeconds: number }>;
  summary: DocumentFreshnessSummary;
  lastCycleAt: string | null;
  technicalRecovery?: {
    pending: number;
    exhausted: number;
    reasonCounts: Record<string, number>;
    /** Additive (ADR-1070): recoveries by what kept their evidence from being whole. */
    gapCounts: Record<string, number>;
    /** Additive (ADR-1125): questions whose evidence was not whole, so a part of each is asked. */
    narrowed?: number;
  };
  /** Additive (ADR-1134): kept answers that judged a changed folder, or a large file (ADR-1218), by a list. */
  listedFolderAnswers?: number;
  /** Additive (ADR-0561): findings Lervo holds as its own debt, oldest first. */
  debt?: Array<
    Pick<DocumentFreshnessDebt, "documentPath" | "reason" | "since" | "attempts" | "retryAt">
  >;
  /** Additive (ADR-0561): the active zero-success generation hold, or null. */
  zeroSuccessHold?: { since: string; until: string } | null;
}

function tally(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

/**
 * Read-only status for `lervo knowledge freshness status`; it never writes or calls a provider.
 * Candidates, holds, and the cycle record are read where the stage writes them: the view under
 * store authority (`freshness-write-route.ts`), else the checkout.
 */
export async function inspectDocumentFreshnessStatus(
  root: string,
  now: Date,
): Promise<DocumentFreshnessStatusReport> {
  const knowledgePolicy = await loadRepositoryKnowledgePolicy(root);
  const policy = documentFreshnessPolicy(knowledgePolicy);
  const { checkoutRoot, stateRoot: state } = await knowledgeStoreViewInspection(root);
  const [candidates, holds, cycle] = await Promise.all([
    listFreshnessCandidates(state),
    listFreshnessHolds(state),
    readFreshnessCycleState(state),
  ]);
  const open = candidates
    .filter(documentFreshnessHeld)
    .sort((left, right) => inOneOrder(left.detectedAt, right.detectedAt));
  const applied = candidates
    .filter((candidate) => candidate.approval !== null && candidate.state !== "superseded")
    .sort((left, right) => inOneOrder(right.approval!.approvedAt, left.approval!.approvedAt))
    .slice(0, 10);
  return {
    schemaVersion: 1,
    kind: "document_freshness.status",
    enabled: policy.enabled,
    // The resident keeps its turns in the main checkout, for every linked worktree too.
    check: await documentCheckStatus(checkoutRoot),
    ...(state === checkoutRoot
      ? {}
      : {
          viewRecoveries: await readKnowledgeStoreViewRecoveries(
            knowledgeStoreViewLocation(checkoutRoot),
          ),
          fixes: await freshnessFixPlaces(checkoutRoot, candidates),
          proposalReview: await readOvertakenProposalReview(
            knowledgeStoreViewLocation(checkoutRoot),
          ),
        }),
    ...(cycle.suspicionQueue === undefined ? {} : { suspicionQueue: cycle.suspicionQueue }),
    ...(cycle.codeNames === undefined ? {} : { codeNames: cycle.codeNames }),
    ...(cycle.pathHistory === undefined ? {} : { pathHistory: cycle.pathHistory }),
    unjudgedNames: await documentsUnjudgedForTheirNames(root, knowledgePolicy),
    summarySet: await documentFreshnessSummaryStatus(root),
    technicalRecovery: {
      ...evidenceRecoveryCounts(Object.values(cycle.evidenceRecovery ?? {})),
      reasonCounts: tally(Object.values(cycle.evidenceRecovery ?? {}).map((item) => item.reason)),
      gapCounts: tally(
        Object.values(cycle.evidenceRecovery ?? {}).flatMap((item) => [
          ...new Set((item.gaps ?? []).map((gap) => gap.reason)),
        ]),
      ),
    },
    listedFolderAnswers: candidates.filter(
      (candidate) =>
        candidate.state === "verified" &&
        candidate.assessmentReceiptHash !== undefined &&
        candidate.dependencyWitness?.listed !== undefined,
    ).length,
    counts: {
      byState: tally(candidates.map((candidate) => candidate.state)),
      byPriority: tally(candidates.map((candidate) => candidate.priorityClass)),
    },
    oldestOpen:
      open[0] === undefined
        ? null
        : {
            candidateId: open[0].candidateId,
            documentPath: open[0].documentPath,
            ageSeconds: Math.max(
              0,
              Math.round((now.getTime() - Date.parse(open[0].detectedAt)) / 1_000),
            ),
          },
    budget: {
      day: cycle.budget.day,
      tokensUsed: cycle.budget.tokensUsed,
      maximumTokensPerDay: policy.maximumTokensPerDay,
      attempts: cycle.budget.attempts,
      verified: cycle.budget.verified,
    },
    holds: holds
      .filter((hold) => Date.parse(hold.until) > now.getTime())
      .map((hold) => ({ documentPath: hold.documentPath, reason: hold.reason, until: hold.until })),
    recentApplies: applied.map((candidate) => ({
      candidateId: candidate.candidateId,
      documentPath: candidate.documentPath,
      timeToFreshSeconds: Math.max(
        0,
        Math.round(
          (Date.parse(candidate.approval!.approvedAt) - Date.parse(candidate.detectedAt)) / 1_000,
        ),
      ),
    })),
    summary: await documentFreshnessSummary(state, now),
    lastCycleAt: cycle.lastCycleAt,
    debt: (cycle.debt ?? []).slice(0, MAXIMUM_LISTED).map((entry) => ({
      documentPath: entry.documentPath,
      reason: entry.reason,
      since: entry.since,
      attempts: entry.attempts,
      retryAt: entry.retryAt,
    })),
    zeroSuccessHold: activeZeroSuccessHold(cycle, now),
  };
}

/** The hold that keeps new generation back after a day of attempts that verified nothing. */
export function activeZeroSuccessHold(
  cycle: Awaited<ReturnType<typeof readFreshnessCycleState>>,
  now: Date,
): { since: string; until: string } | null {
  const hold = cycle.zeroSuccessHold;
  return hold === undefined || hold === null || Date.parse(hold.until) <= now.getTime()
    ? null
    : { since: hold.since, until: hold.until };
}

/** Owner surfaces' counts from the rebuildable state; cheap enough for the prompt path. */
export async function documentFreshnessSummary(
  root: string,
  now: Date,
): Promise<DocumentFreshnessSummary> {
  const [cycle, candidates] = await Promise.all([
    readFreshnessCycleState(root),
    listFreshnessCandidates(root),
  ]);
  return {
    ...cycle.summary,
    awaitingReviewCount: candidates.filter(documentFreshnessHeld).length,
    appliedRecentPaths: candidates
      .filter(
        (candidate) =>
          (candidate.state === "applied" || candidate.state === "partially_applied") &&
          candidate.acknowledgedAt === null &&
          candidate.approval !== null &&
          now.getTime() - Date.parse(candidate.approval.approvedAt) < APPLIED_NOTICE_MILLISECONDS,
      )
      .map((candidate) => candidate.documentPath)
      .slice(0, 8),
  };
}
