import {
  listDurableInstructionCandidates,
  parseInstructionCaptureAssessment,
  stableId,
  type DurableInstructionCatalogInspection,
} from "@lervo/repository-knowledge";
import { holdSettledRule, pruneHeldOwnerRules } from "./instruction-capture-held-rule.js";
import { settleInstructionCapture } from "./instruction-capture-settlement.js";
import { inspectStoreAwareInstructionCatalog } from "./instruction-store-planning.js";
import {
  exchangeMembers,
  exchangeRequest,
  groupOwnerRecordExchanges,
} from "./instruction-capture-exchange.js";
import { readWorkLedger } from "./work-record-store.js";
import { capturePlanItemsFromAssessment, openPlanItemsForCapture } from "./plan-ledger-capture.js";
import { closePlanItemsFromAssessment } from "./plan-ledger-closure.js";
import { preparePracticeCapture, completePracticeCapture } from "./practice-capture.js";
import { releaseUnattemptedPracticeBudget } from "./practice-budget.js";

import {
  assessInstructionCapture,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import {
  appendInstructionCaptureEvent,
  INSTRUCTION_CAPTURE_EVENT_SCHEMA_VERSION,
} from "./instruction-capture-events.js";
import {
  pruneInstructionCaptureQueue,
  renewQueuedInstructionCapture,
  recordInstructionCaptureAttempt,
  removeQueuedInstructionCapture,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import { listAssessableInstructionCaptures } from "./instruction-capture-assessable.js";
import { heldCaptureReviewDue, reviewHeldCaptures } from "./instruction-capture-held-review.js";
import {
  captureBudgetAvailable,
  currentCaptureBudget,
  MAXIMUM_ASSESSMENTS_PER_CYCLE,
  readInstructionCaptureState,
  writeInstructionCaptureState,
  type InstructionCaptureState,
} from "./instruction-capture-state.js";

const MAXIMUM_ATTEMPTS = 3;

export type InstructionCaptureCycleResult =
  | { status: "idle" | "unavailable" }
  | {
      status: "completed";
      cycleId: string;
      assessedCount: number;
      instructionCandidateCount: number;
      decisionCount: number;
      /** ADR-0707: held items this cycle's review closed. */
      heldClosedCount: number;
      deferred: string | null;
    };

interface CycleCounts {
  assessedCount: number;
  instructionCandidateCount: number;
  decisionCount: number;
  ignoredCount: number;
  personalPreferenceCount: number;
  coveredCount: number;
  failedCount: number;
  expiredCount: number;
  skippedForBudget: number;
  usageObserved: number;
}

const MAXIMUM_PENDING_OWNER_RULES = 16;

/**
 * Rules stored but not applied yet, so a second phrasing of the same rule is judged `covered`
 * instead of becoming a duplicate candidate. Normalized text only, never turns.
 */
async function pendingOwnerRules(
  root: string,
): Promise<Array<{ title: string; statement: string }>> {
  const candidates = await listDurableInstructionCandidates(root).catch(() => []);
  return candidates
    .map((candidate) => ({
      title: candidate.instruction.title ?? candidate.ruleId,
      statement: candidate.instruction.statement ?? "",
    }))
    .slice(0, MAXIMUM_PENDING_OWNER_RULES);
}

/**
 * The queued turns to assess: the owner's words only. A cycle skips a turn assessed before, but never
 * a submitted rule: submitting it again is on purpose.
 */
async function assessableCaptures(
  storage: InstructionCaptureContext["storage"],
  now: Date,
): Promise<QueuedInstructionCapture[]> {
  const root = storage.paths.repositoryRoot;
  await pruneHeldOwnerRules(root, now);
  const listed = await listAssessableInstructionCaptures(root);
  // ADR-0702: one record's messages wait for each other; waiting never lets one expire. A batch's
  // earlier messages are renewed too: its last may wait for budget, and they settle with it.
  const { queue, waiting } = groupOwnerRecordExchanges(readWorkLedger(storage), listed, now);
  const held = [...waiting, ...queue.flatMap((capture) => exchangeMembers(capture))];
  for (const capture of held) await renewQueuedInstructionCapture(root, capture, now);
  return queue;
}

/**
 * Removes a settled turn. An agent's rule that the owner's words, read alone, do not state, such as
 * an approval of what the agent proposed, is held first: not stored, and never dropped without a word.
 */
async function removeSettledCapture(
  root: string,
  capture: QueuedInstructionCapture,
  outcome: string | null,
  now: Date,
): Promise<void> {
  const reasonId =
    outcome === "rejected"
      ? "cross_check_disagreed"
      : outcome === "ignored" || outcome === "personal_preference"
        ? "owner_words_state_no_rule"
        : null;
  if (reasonId !== null && capture.retained === true)
    return holdSettledRule(root, capture, reasonId, now);
  await removeQueuedInstructionCapture(root, capture.captureId);
  // The exchange settled as one: its earlier messages need no assessment of their own.
  for (const member of exchangeMembers(capture))
    await removeQueuedInstructionCapture(root, member.captureId);
}

/**
 * The tokens of one assessment that count against the rule-capture budget. ADR-0563 S2: practice,
 * plan context, and plan items are not owner-rule assessment work, so their bytes are kept out.
 */
function ruleCaptureTokens(
  call: { value: unknown; usage: { totalTokens: number } | null },
  practice: { data: unknown } | null,
  openPlanItems: readonly unknown[],
): number {
  const addedPracticeTokens =
    practice === null || call.usage === null
      ? 0
      : Math.min(
          call.usage.totalTokens,
          Buffer.byteLength(JSON.stringify(practice.data)) +
            Buffer.byteLength(
              JSON.stringify((call.value as { practice?: unknown } | null)?.practice ?? null),
            ),
        );
  // ADR-0563 S2: plan context and items, like practice, are not owner-rule assessment work, so
  // their bytes are kept out of the rule-capture budget.
  const returned = call.value as { planItems?: unknown; closedPlanItems?: unknown } | null;
  const listBytes = (value: unknown) =>
    Array.isArray(value) && value.length > 0 ? Buffer.byteLength(JSON.stringify(value)) : 0;
  const planBytes =
    (openPlanItems.length === 0 ? 0 : Buffer.byteLength(JSON.stringify(openPlanItems))) +
    listBytes(returned?.planItems) +
    listBytes(returned?.closedPlanItems);
  const addedPlanTokens =
    call.usage === null
      ? 0
      : Math.min(Math.max(0, call.usage.totalTokens - addedPracticeTokens), planBytes);
  return (call.usage?.totalTokens ?? 0) - addedPracticeTokens - addedPlanTokens;
}

/** Counts one settled turn by its outcome. */
function countSettled(counts: CycleCounts, outcome: string): void {
  counts.assessedCount += 1;
  if (outcome === "instruction_candidate") counts.instructionCandidateCount += 1;
  else if (outcome === "held") counts.decisionCount += 1;
  else if (outcome === "personal_preference") counts.personalPreferenceCount += 1;
  else if (outcome === "covered") counts.coveredCount += 1;
  else if (outcome === "ignored") counts.ignoredCount += 1;
}

/** One attention record, not silent holding, when this host may not spend on assessment. */
function authorityBlocked(
  state: InstructionCaptureState,
  deferred: string | null,
  remaining: number,
  now: Date,
): { since: string; queuedCount: number } | null {
  return deferred === "knowledge_authority_unavailable" && remaining > 0
    ? { since: state.authorityBlocked?.since ?? now.toISOString(), queuedCount: remaining }
    : null;
}

/**
 * ADR-0707: one review of held items when the budget has room, counted as one assessment. A review
 * that cannot run defers the cycle as an assessment would.
 */
async function reviewHeldWithinBudget(
  context: InstructionCaptureContext,
  state: InstructionCaptureState,
  now: Date,
  prepared: DurableInstructionCatalogInspection | null,
): Promise<{ deferred: string | null; closedCount: number }> {
  if (!captureBudgetAvailable(state.budget)) return { deferred: null, closedCount: 0 };
  const catalog =
    prepared ?? (await inspectStoreAwareInstructionCatalog(context.storage.paths.repositoryRoot));
  const review = await reviewHeldCaptures({ context, catalog, state, now });
  if (review.status === "deferred") return { deferred: review.reason, closedCount: 0 };
  if (review.status === "idle") return { deferred: null, closedCount: 0 };
  state.budget.assessmentsThisHour += 1;
  state.budget.assessmentsToday += 1;
  state.budget.tokensToday += review.tokens;
  return { deferred: null, closedCount: review.status === "reviewed" ? review.closedCount : 0 };
}

/**
 * The ADR-0467 capture stage of the knowledge resident. It drains the transient owner-turn queue
 * under the hourly, daily, and per-cycle budget, assesses each turn semantically through the
 * governed provider path, and turns the result into a cross-checked rule candidate that the
 * resident applies (ADR-0561), a held item that is Lervo's own debt, or nothing. Queue text is
 * deleted as soon as a turn is settled.
 */
export async function runInstructionCaptureCycle(
  context: InstructionCaptureContext,
): Promise<InstructionCaptureCycleResult> {
  const storage = context.storage;
  const root = storage.paths.repositoryRoot;
  if ((storage.writableEventSchemaVersion ?? 1) < INSTRUCTION_CAPTURE_EVENT_SCHEMA_VERSION)
    return { status: "unavailable" };
  const now = context.now();
  const counts: CycleCounts = {
    assessedCount: 0,
    instructionCandidateCount: 0,
    decisionCount: 0,
    ignoredCount: 0,
    personalPreferenceCount: 0,
    coveredCount: 0,
    failedCount: 0,
    expiredCount: await pruneInstructionCaptureQueue(root, now),
    skippedForBudget: 0,
    usageObserved: 0,
  };
  const queue = await assessableCaptures(storage, now);
  const state = await readInstructionCaptureState(root);
  const idle = queue.length === 0 && counts.expiredCount === 0;
  if (idle && !(await heldCaptureReviewDue(root, state, now))) return { status: "idle" };
  state.budget = currentCaptureBudget(state, now);
  const assessed = new Set(state.assessed.map((entry) => entry.captureId));
  let catalog: DurableInstructionCatalogInspection | null = null;
  let deferred: string | null = null;
  let attempted = 0;
  for (const capture of queue) {
    if (assessed.has(capture.captureId) && capture.retained !== true) {
      await removeQueuedInstructionCapture(root, capture.captureId);
      continue;
    }
    if (capture.nextAttemptAt !== undefined && Date.parse(capture.nextAttemptAt) > now.getTime())
      continue;
    if (attempted >= MAXIMUM_ASSESSMENTS_PER_CYCLE || !captureBudgetAvailable(state.budget)) {
      counts.skippedForBudget += 1;
      // A budget only delays a turn; it never lets the turn expire unassessed.
      await renewQueuedInstructionCapture(root, capture, now);
      continue;
    }
    if (deferred !== null) break;
    catalog ??= await inspectStoreAwareInstructionCatalog(root);
    attempted += 1;
    const practice = await preparePracticeCapture(context, capture).catch(() => null);
    const openPlanItems = openPlanItemsForCapture(context.storage);
    const call = await assessInstructionCapture({
      context,
      captureId: capture.captureId,
      ...(practice?.validateDisclosure === undefined
        ? {}
        : { validatePrecedingWork: practice.validateDisclosure }),
      request: {
        ...(practice === null ? {} : { precedingWork: practice.data }),
        surface: capture.source,
        ownerTurn: capture.ownerTurn,
        precedingAgentTurn: capture.precedingAgentTurn,
        ...exchangeRequest(capture),
        priorCrossCheckDisagreement: capture.crossCheckDisagreement ?? null,
        openPlanItems,
        semanticCatalog: {
          ...catalog.semanticCatalog,
          pendingOwnerRules: await pendingOwnerRules(root),
        },
      },
      catalogEntries: catalog.semanticCatalog.canonicalInstructions.entries,
      sourceRevision: catalog.sourceSnapshotId,
    });
    if (call.status === "deferred") {
      if (practice !== null && call.attempted !== true)
        await releaseUnattemptedPracticeBudget(practice.reservation).catch(() => {});
      deferred = call.reason;
      break;
    }
    state.budget.assessmentsThisHour += 1;
    state.budget.assessmentsToday += 1;
    let outcome: Awaited<ReturnType<typeof settleInstructionCapture>> | null = null;
    if (call.status === "assessed") {
      if (practice !== null)
        await completePracticeCapture(context, practice, call.value, call.usage).catch(() => {});
      const tokens = ruleCaptureTokens(call, practice, openPlanItems);
      state.budget.tokensToday += tokens;
      counts.usageObserved += tokens;
      try {
        outcome = await settleInstructionCapture({
          context: { ...context, provider: call.provider },
          capture,
          assessment: parseInstructionCaptureAssessment(call.value),
          catalog,
          state,
          now,
        });
      } catch (error) {
        // The same rule is already stored under another capture of the same words.
        if ((error as { code?: unknown }).code === "knowledge_plan_stale") outcome = "covered";
        // An invalid assessment or a refused candidate is a failed attempt, never a guess.
        else if (!(error instanceof TypeError) && (error as { code?: unknown }).code === undefined)
          throw error;
      }
    }
    if (typeof outcome === "object" && outcome !== null) {
      // The cross-check could not run now; the turn stays queued for a later cycle.
      deferred = outcome.deferred;
      break;
    }
    // ADR-0563 S2: a turn's plan items are written once, from the attempt that settled it. A
    // regenerated, retried, or deferred attempt writes none, so repeats never add paraphrases.
    if (
      call.status === "assessed" &&
      outcome !== null &&
      typeof outcome !== "object" &&
      outcome !== "regenerate" &&
      outcome !== "retry"
    ) {
      capturePlanItemsFromAssessment({
        storage: context.storage,
        response: call.value,
        provider: call.provider,
        shown: openPlanItems,
        now,
      });
      await closePlanItemsFromAssessment({
        storage: context.storage,
        repositoryRoot: root,
        response: call.value,
        shown: openPlanItems,
        exchange: [capture.ownerTurn, capture.precedingAgentTurn],
        now,
      }).catch(() => undefined);
    }
    // ADR-0561: the first cross-check disagreement regenerates the turn in a later cycle.
    if (outcome === "regenerate") continue;
    if (outcome === null || outcome === "retry") {
      const next = await recordInstructionCaptureAttempt(root, capture, now);
      // A retained owner rule is never dropped; it waits for its backoff instead.
      if (next.retained === true || next.attempts < MAXIMUM_ATTEMPTS) continue;
      counts.failedCount += 1;
    } else countSettled(counts, outcome);
    state.assessed.push({ captureId: capture.captureId, at: now.toISOString() });
    await removeSettledCapture(root, capture, outcome, now);
  }
  // ADR-0707: held items are reviewed after the owner's words, with what the budget leaves.
  const review =
    deferred === null && attempted < MAXIMUM_ASSESSMENTS_PER_CYCLE
      ? await reviewHeldWithinBudget(context, state, now, catalog)
      : { deferred: null, closedCount: 0 };
  deferred ??= review.deferred;
  state.lastCycleAt = now.toISOString();
  state.authorityBlocked = authorityBlocked(
    state,
    deferred,
    queue.length - counts.assessedCount - counts.failedCount,
    now,
  );
  await writeInstructionCaptureState(root, state, now);
  const cycleId = stableId("kccy", {
    at: now.toISOString(),
    queue: queue.map((capture) => capture.captureId),
  });
  if (counts.assessedCount + counts.failedCount + counts.expiredCount > 0)
    appendInstructionCaptureEvent({
      storage,
      type: "knowledge.instruction_capture.cycle.completed",
      correlationId: cycleId,
      occurredAt: now.toISOString(),
      payload: { cycleId, ...counts, occurredAt: now.toISOString() },
    });
  return {
    status: "completed",
    cycleId,
    assessedCount: counts.assessedCount,
    instructionCandidateCount: counts.instructionCandidateCount,
    decisionCount: counts.decisionCount,
    heldClosedCount: review.closedCount,
    deferred,
  };
}
