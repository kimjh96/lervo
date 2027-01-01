import { writerEventSchemaVersion } from "@lervo/event-contract";
import { expireUsagePause } from "./freshness-usage-pause.js";
import {
  admitDocumentFreshnessFindings,
  documentFreshnessFindingsDigest,
  documentFreshnessOwnershipResolver,
  documentFreshnessPolicy,
  loadRepositoryKnowledgePolicy,
  stableId,
  withProcessCostScope,
  type DocumentFreshnessPolicy,
} from "@lervo/repository-knowledge";

import { FRESHNESS_EVENT_SCHEMA_VERSION } from "./freshness-events.js";
import {
  evidenceRecoveryExhausted,
  evidenceRecoveryPending,
  standingEvidenceRecovery,
} from "./freshness-evidence-recovery.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import {
  recoverFreshnessCandidates,
  supersedeMovedCandidates,
  resumeVerifiedCandidates,
} from "./freshness-candidate-recovery.js";
import { freshnessBudgetDay, freshnessCrossCheckDay } from "./freshness-cross-check-budget.js";
import {
  rearmFreshnessCrossChecks,
  resumePendingFreshnessCrossChecks,
} from "./freshness-cross-check-schedule.js";
import {
  freshnessBackoffDue,
  freshnessAdmissionUnderHold,
  nextFreshnessDebt,
  nextFreshnessZeroSuccessHold,
} from "./freshness-debt-state.js";
import {
  listFreshnessCandidates,
  listFreshnessHolds,
  pruneFreshnessState,
  readFreshnessCycleState,
  writeFreshnessCycleState,
  type FreshnessCycleState,
} from "./freshness-state-store.js";

const MAXIMUM_FIRST_SEEN = 512;

export type DocumentFreshnessCycleResult =
  /** `yielded`: convergence had a stage in flight, so the stage waited for the next cycle. */
  | { status: "disabled" | "unchanged" | "yielded" }
  /** `reason` names what did not read, when the stage knows it. */
  | { status: "unavailable"; reason?: typeof COMMITTED_DOCUMENTS_UNREAD }
  | {
      status: "completed";
      cycleId: string;
      findingCount: number;
      admittedCount: number;
      candidateCount: number;
      verifiedCount: number;
      appliedCount: number;
      deferred: string | null;
      /** A no-change proposal is stored whose review today's budget can pay. */
      reviewDue: boolean;
    };

/** The candidates, for the stage that writes them: one that does not read is moved aside whole. */
const stageCandidates = (root: string) => listFreshnessCandidates(root, "set_aside");

/** The policy with at most the caller's count of candidates in one cycle, and at least one. */
const boundedToCycle = (policy: DocumentFreshnessPolicy, maximum: number | undefined) => ({
  ...policy,
  maximumCandidatesPerCycle: Math.min(
    policy.maximumCandidatesPerCycle,
    Math.max(1, maximum ?? policy.maximumCandidatesPerCycle),
  ),
});

/** Whether the finding's evidence was given up, so it takes no place in the queue. */
function evidenceGivenUp(
  entry: Parameters<typeof freshnessRecoveryKey>[0],
  state: FreshnessCycleState,
  policy: Parameters<typeof freshnessRecoveryKey>[1],
): boolean {
  const recovery = state.evidenceRecovery?.[freshnessRecoveryKey(entry, policy)];
  return recovery !== undefined && evidenceRecoveryExhausted(recovery);
}

interface DocumentFreshnessCycleInput {
  context: FreshnessGenerationContext;
  /** Preparation cannot commit inside a convergence batch. */
  effects?: "prepare" | "apply";
  maximumCandidates?: number;
  /** What this cycle shares with the others of its turn; a cycle that names none stands alone. */
  turn?: ReservedFreshnessTurn;
}

/**
 * The ADR-0463 freshness stage of the knowledge resident. It runs only when its fence changed or a
 * backoff elapsed, admits findings by priority and budget, generates and verifies candidates
 * through the governed provider path, and applies what the independent cross-check agreed. What
 * Lervo cannot resolve it holds as its own debt with backoff (ADR-0561); nothing waits for the owner.
 */
export async function runDocumentFreshnessCycle(
  input: DocumentFreshnessCycleInput,
): Promise<DocumentFreshnessCycleResult> {
  const { context, turn = reservedFreshnessTurn() } = input;
  const storage = context.storage;
  const root = storage.paths.repositoryRoot;
  const policy = documentFreshnessPolicy(await loadRepositoryKnowledgePolicy(root));
  const cyclePolicy = boundedToCycle(policy, input.maximumCandidates);
  if (!policy.enabled) return { status: "disabled" };
  if (writerEventSchemaVersion(storage.writableEventSchemaVersion) < FRESHNESS_EVENT_SCHEMA_VERSION)
    return { status: "unavailable" };
  const now = context.now();
  const day = freshnessBudgetDay(now);
  const state: FreshnessCycleState = await readFreshnessCycleState(root, "set_aside");
  if (state.budget.day !== day) state.budget = { day, tokensUsed: 0, attempts: 0, verified: 0 };
  const holds = await listFreshnessHolds(root, "set_aside");
  let candidates = await stageCandidates(root);
  const key = await withProcessCostScope("fence", () =>
    stageFence(root, { policy, day, holds, candidates }),
  );
  // ADR-0580: a pending no-change assessment reopens the stage only when today's budget can pay
  // for its review. Otherwise every cycle would observe again, append the same cycle event, and
  // wake the resident that just finished; the day in the key reopens the stage with a new budget.
  if (
    key !== null &&
    key === state.observationKey &&
    !reviewDueAmong(candidates, state, policy) &&
    !(
      input.effects !== "prepare" &&
      candidates.some(
        (candidate) => candidate.state === "verified" && candidate.operation === "edit",
      )
    ) &&
    !freshnessBackoffDue(state, candidates, now, policy) &&
    !Object.values(state.evidenceRecovery ?? {}).some(evidenceRecoveryPending)
  )
    return { status: "unchanged" };
  // ADR-0604: an ended pause was due this once; written now, since some exits below write nothing.
  if (expireUsagePause(state, now)) await writeFreshnessCycleState(root, state);
  await pruneFreshnessState(root, now);
  candidates = await withProcessCostScope("candidates", async () =>
    supersedeMovedCandidates(
      context,
      await recoverFreshnessCandidates(context, await stageCandidates(root)),
    ),
  );
  const crossCheckDay = freshnessCrossCheckDay(state.budget, policy, now);
  candidates = await rearmFreshnessCrossChecks(context, candidates, crossCheckDay);
  if (input.effects !== "prepare") await resumeVerifiedCandidates(context, candidates);
  // A cross-check a previous turn left pending runs before new spend; its tokens were reserved
  // inside the candidate budget when the finding was admitted.
  const crossChecks = await withProcessCostScope("cross_checks", () =>
    resumePendingFreshnessCrossChecks({
      context,
      candidates,
      day: crossCheckDay,
      // Each settled spend is written at once, before auto-apply or the next candidate can fail.
      recordSpend: async (tokens) => {
        state.budget.tokensUsed += tokens;
        await writeFreshnessCycleState(root, state);
      },
      autoApply: input.effects !== "prepare",
    }),
  );
  state.budget.verified += crossChecks.verifiedCount;
  // ADR-0754: a no-change asked over pages is reviewed over as many, one budget each; ADR-0791:
  // the pages today's budget cannot pay are reviewed on a later day.
  const pendingAssessment = candidates.find((candidate) =>
    freshnessReviewDue(candidate, state.budget.tokensUsed, policy),
  );
  if (pendingAssessment !== undefined) {
    return reviewPendingAssessment({ context, state, pendingAssessment, crossChecks, policy, now });
  }
  candidates = await stageCandidates(root);
  state.evidenceRecovery = await standingEvidenceRecovery(root, state.evidenceRecovery);
  const { givenUp, passed } = givenUpFreshnessQuestions(state, policy);
  const open = await openFreshnessFindings({ context, now, givenUp, candidates, turn });
  if (open === undefined) return { status: "unavailable" };
  const { observation } = open;
  const ownershipOf = await documentFreshnessOwnershipResolver(root);
  const turns = freshnessTurnsSoFar(state, candidates, day);
  const prioritize = (findings: typeof observation.findings) =>
    withProcessCostScope("prioritize", () =>
      prioritizeCommittedFindings({
        ...{ root, findings, firstSeenBefore: state.firstSeen, policy, now, turns },
      }),
    );
  const prioritized = await prioritize(observation.findings);
  // Nothing is written: the last summary stands, and the next cycle looks again.
  if (prioritized === null) return { status: "unavailable", reason: COMMITTED_DOCUMENTS_UNREAD };
  const { firstSeen, contents, ordered } = prioritized;
  // ADR-0561: the zero-success hold pauses new generation; held cross-checks above still run.
  const admit = (entries: typeof ordered) =>
    freshnessAdmissionUnderHold(
      admitDocumentFreshnessFindings({
        ...{
          ordered: entries,
          candidates: open.answering,
          holds,
          debt: state.debt ?? [],
          policy: cyclePolicy,
          now,
        },
        tokensUsedToday: state.budget.tokensUsed,
      }),
      state,
      now,
    );
  const admission = admit(
    turn.untaken(ordered).filter((entry) => !evidenceGivenUp(entry, state, policy)),
  );
  const narrower = narrowerFreshnessQuestions({
    ...{ observation, policy, now: context.now, signal: context.signal, prioritize, firstSeen },
    admits: (entry) => admit([entry]).admitted.length > 0,
  });
  const findingWork = await withProcessCostScope("findings", () =>
    processFreshnessFindings({
      context,
      admitted: admission.admitted,
      standby: admission.standby,
      narrower: narrower.after,
      candidates,
      contents,
      ownershipOf,
      policy,
      state,
      now,
      autoApply: input.effects !== "prepare",
    }),
  );
  const { candidateCount, recovery, standbyTaken } = findingWork;
  const deferred = findingWork.deferred ?? narrower.deferred();
  turn.ended(findingWork.taken, admission.standby.length > standbyTaken);
  const admittedCount = admission.admitted.length + standbyTaken;
  const verifiedCount = findingWork.verifiedCount + crossChecks.verifiedCount;
  const appliedCount = findingWork.appliedCount + crossChecks.appliedCount;
  const tokensObserved = findingWork.tokensObserved + crossChecks.tokensObserved;
  const asked = narrower.asked(ordered);
  const recoveryKeys = new Set(asked.map((entry) => freshnessRecoveryKey(entry, policy)));
  const replaced = new Set([...passed, ...narrower.passed]);
  const findings = narrower.findings();
  const findingsDigest = documentFreshnessFindingsDigest(findings);
  const finalCandidates = await stageCandidates(root);
  const zeroSuccessHold = nextFreshnessZeroSuccessHold(state, now);
  const debt = nextFreshnessDebt(state, finalCandidates, now, { ...observation, findings });
  const blocked = zeroSuccessHold !== null;
  const cycleId = stableId("kfcy", { key, findingsDigest, at: now.toISOString() });
  const next: FreshnessCycleState = {
    schemaVersion: 1,
    observationKey: null,
    findingsDigest,
    firstSeen: Object.fromEntries(Object.entries(firstSeen).slice(0, MAXIMUM_FIRST_SEEN)),
    budget: state.budget,
    summary: summarize({ findings: asked, candidates: finalCandidates, blocked, debt, now }),
    lastCycleAt: now.toISOString(),
    evidenceRecovery: activeEvidenceRecovery(recovery, recoveryKeys, replaced, MAXIMUM_FIRST_SEEN),
    debt,
    zeroSuccessHold,
    ...observationHealth(observation),
    // ADR-0604: the usage count and pause outlive the cycle that recorded them.
    ...(state.usageUnavailable === undefined ? {} : { usageUnavailable: state.usageUnavailable }),
    ...activePageAnswers(state.pageAnswers, asked),
    ...(state.turns === undefined ? {} : { turns: state.turns }),
  };
  const payload = {
    cycleId,
    findingCount: observation.findings.length,
    admittedCount,
    candidateCount,
    verifiedCount,
    appliedCount,
    skippedForBudget: admission.skippedForBudget - standbyTaken + findingWork.skippedForBudget,
    skippedForHold: admission.skippedForHold,
    usageObserved: tokensObserved,
    occurredAt: now.toISOString(),
  };
  next.lastOutcomeDigest = recordCycleOutcome({
    ...{ storage, state, findingsDigest, payload, deferred, candidateCount, tokensObserved },
  });
  // The fence is recorded after this cycle's own writes, so only a later change runs the stage.
  const idle = nothingLeftToRun({ deferred, admission, crossChecks, findingWork, ...open });
  next.observationKey = idle
    ? await withProcessCostScope("fence", async () =>
        stageFence(root, {
          policy,
          day,
          holds: await listFreshnessHolds(root, "set_aside"),
          candidates: finalCandidates,
        }),
      )
    : null;
  await writeFreshnessCycleState(root, next);
  return {
    status: "completed",
    cycleId,
    findingCount: observation.findings.length,
    admittedCount,
    candidateCount,
    verifiedCount,
    appliedCount,
    deferred,
    reviewDue: reviewDueAmong(finalCandidates, state, policy),
  };
}

import {
  activeEvidenceRecovery,
  activePageAnswers,
  nothingLeftToRun,
  observationHealth,
  stageFence,
  prioritizeCommittedFindings,
  summarize,
} from "./freshness-cycle-observation.js";

import { freshnessRecoveryKey, processFreshnessFindings } from "./freshness-finding-work.js";
import { givenUpFreshnessQuestions } from "./freshness-given-up-questions.js";
import { recordCycleOutcome } from "./freshness-cycle-outcome.js";
import {
  COMMITTED_DOCUMENTS_UNREAD,
  narrowerFreshnessQuestions,
} from "./freshness-narrower-question.js";
import { reservedFreshnessTurn, type ReservedFreshnessTurn } from "./freshness-reserved-turn.js";
import { freshnessTurnsSoFar } from "./freshness-turns.js";
import { freshnessReviewDue } from "./freshness-request-pages.js";
import { reviewDueAmong, reviewPendingAssessment } from "./freshness-pending-review.js";
import { openFreshnessFindings } from "./freshness-stage-observation.js";
