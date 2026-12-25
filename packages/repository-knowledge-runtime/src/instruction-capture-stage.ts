import { parseInstructionCaptureAssessment, stableId } from "@lervo/repository-knowledge";
import { holdSettledRule, pruneHeldOwnerRules } from "./instruction-capture-held-rule.js";
import { settleInstructionCapture } from "./instruction-capture-settlement.js";
import { cycleInstructionCatalog } from "./instruction-capture-inputs.js";
import {
  assessOrTakeKeptCapture,
  dropCaptureAssessment,
  keepCaptureAssessment,
  pruneKeptCaptureAssessments,
} from "./instruction-capture-kept-assessment.js";
import { exchangeMembers, groupOwnerRecordExchanges } from "./instruction-capture-exchange.js";
import { writeCaptureExchangeWait } from "./instruction-capture-exchange-wait.js";
import { readWorkLedger } from "./work-record-store.js";
import { capturePlanItemsFromAssessment, openPlanItemsForCapture } from "./plan-ledger-capture.js";
import { closePlanItemsFromAssessment } from "./plan-ledger-closure.js";
import { completePracticeCapture } from "./practice-capture.js";
import { releaseUnattemptedPracticeBudget } from "./practice-budget.js";

import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import {
  appendInstructionCaptureEvent,
  INSTRUCTION_CAPTURE_EVENT_SCHEMA_VERSION,
} from "./instruction-capture-events.js";
import {
  listQueuedInstructionCaptures,
  pruneInstructionCaptureQueue,
  renewQueuedInstructionCapture,
  recordInstructionCaptureAttempt,
  removeQueuedInstructionCapture,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import { listAssessableInstructionCaptures } from "./instruction-capture-assessable.js";
import { keptRuleWorkDue, reviewKeptRules } from "./instruction-capture-kept-rules.js";
import {
  authorityBlocked,
  captureBudgetAvailable,
  currentCaptureBudget,
  isCoveredRuleUnknown,
  MAXIMUM_ASSESSMENTS_PER_CYCLE,
  type InstructionCaptureState,
} from "./instruction-capture-state.js";
import { markRestatementHeld, restatementHoldReason } from "./instruction-capture-restatement.js";
import { readCycleState, writeCycleState } from "./instruction-capture-state-edits.js";

const MAXIMUM_ATTEMPTS = 3;

export type InstructionCaptureCycleResult =
  | { status: "idle" | "unavailable" }
  | {
      status: "completed";
      cycleId: string;
      assessedCount: number;
      instructionCandidateCount: number;
      decisionCount: number;
      /** ADR-0710: held items this cycle's review closed. */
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
  const { queue, waiting, releaseAt, waitingRecords } = groupOwnerRecordExchanges(
    readWorkLedger(storage),
    listed,
    now,
  );
  // ADR-0727: the fence wakes for work records only while a record holds messages.
  await writeCaptureExchangeWait(root, releaseAt, waitingRecords);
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
        : restatementHoldReason(outcome);
  // ADR-0809: a restatement that was not stored leaves its reason on the rule it restates.
  if (outcome !== null) await markRestatementHeld(root, capture, { outcome, reasonId });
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

function countAssessment(budget: { assessmentsThisHour: number; assessmentsToday: number }): void {
  budget.assessmentsThisHour += 1;
  budget.assessmentsToday += 1;
}

type SettledOutcome = Exclude<
  Awaited<ReturnType<typeof settleInstructionCapture>>,
  { deferred: string }
>;

/** A turn whose rule another one from the same words states is covered by it (ADR-0975). */
function outcomeName(outcome: SettledOutcome): string {
  return typeof outcome === "object" ? "covered" : outcome;
}

/** What the state keeps of one settled turn, or of one whose attempts are spent. */
function assessedEntry(
  captureId: string,
  outcome: SettledOutcome | null,
  now: Date,
): InstructionCaptureState["assessed"][number] {
  return {
    captureId,
    at: now.toISOString(),
    ...(isCoveredRuleUnknown(outcome) ? { coveredUnknown: outcome } : {}),
    ...(typeof outcome === "object" && outcome !== null ? { statedBy: outcome.statedBy } : {}),
  };
}

/** Counts one settled turn by its outcome. */
function countSettled(counts: CycleCounts, outcome: string): void {
  counts.assessedCount += 1;
  if (outcome === "instruction_candidate") counts.instructionCandidateCount += 1;
  else if (outcome === "held") counts.decisionCount += 1;
  else if (outcome === "personal_preference") counts.personalPreferenceCount += 1;
  else if (outcome === "covered" || isCoveredRuleUnknown(outcome)) counts.coveredCount += 1;
  else if (outcome === "ignored") counts.ignoredCount += 1;
}

/** Settles one assessed turn; null is a failed attempt, never a guess. */
async function settleAssessedTurn({
  response,
  ...input
}: Omit<Parameters<typeof settleInstructionCapture>[0], "assessment"> & {
  response: unknown;
}): Promise<Awaited<ReturnType<typeof settleInstructionCapture>> | null> {
  try {
    return await settleInstructionCapture({
      ...input,
      assessment: parseInstructionCaptureAssessment(response),
    });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    // The same rule is already stored under another capture of the same words.
    if (code === "knowledge_plan_stale") return "covered";
    // An invalid assessment or a refused candidate fails the attempt; anything else is a defect.
    if (!(error instanceof TypeError) && code === undefined) throw error;
    return null;
  }
}

/**
 * ADR-0563 S2: a turn's plan items are written once, from the attempt that settled it. A
 * regenerated, retried, or deferred attempt writes none, so repeats never add paraphrases.
 */
async function writeSettledPlanItems(
  context: InstructionCaptureContext,
  capture: QueuedInstructionCapture,
  call: { value: unknown; provider: "codex" | "claude" },
  shown: ReturnType<typeof openPlanItemsForCapture>,
  now: Date,
): Promise<void> {
  capturePlanItemsFromAssessment({
    storage: context.storage,
    response: call.value,
    provider: call.provider,
    shown,
    now,
  });
  await closePlanItemsFromAssessment({
    storage: context.storage,
    repositoryRoot: context.storage.paths.repositoryRoot,
    response: call.value,
    shown,
    exchange: [capture.ownerTurn, capture.precedingAgentTurn],
    now,
  }).catch(() => undefined);
}

/**
 * Renews the queued owner turns when the store cannot take this release's capture events yet, and
 * says whether it could not. They are renewed as a budget's are, so a resident held on an older
 * store until its upgrade does not let them expire unassessed (Bora's note on #1090).
 */
async function renewQueueIfStoreOutdated(context: InstructionCaptureContext): Promise<boolean> {
  const storage = context.storage;
  if ((storage.writableEventSchemaVersion ?? 1) >= INSTRUCTION_CAPTURE_EVENT_SCHEMA_VERSION)
    return false;
  const now = context.now();
  for (const capture of await listQueuedInstructionCaptures(storage.paths.repositoryRoot))
    await renewQueuedInstructionCapture(storage.paths.repositoryRoot, capture, now);
  return true;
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
  if (await renewQueueIfStoreOutdated(context)) return { status: "unavailable" };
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
  await pruneKeptCaptureAssessments(root);
  const { state, base } = await readCycleState(root);
  const idle = queue.length === 0 && counts.expiredCount === 0;
  if (idle && !(await keptRuleWorkDue(root, state, now))) return { status: "idle" };
  state.budget = currentCaptureBudget(state, now);
  const assessed = new Set(state.assessed.map((entry) => entry.captureId));
  const catalog = cycleInstructionCatalog(root);
  let deferred: string | null = null;
  let attempted = 0;
  let stoppedAt: number | null = null;
  for (const [index, capture] of queue.entries()) {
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
    attempted += 1;
    // Inputs are read only once the call may run; a deferred turn reads nothing (pli_97862789).
    const turn = await assessOrTakeKeptCapture(context, capture, catalog);
    const { call } = turn;
    const practice = turn.inputs?.practice ?? null;
    if (call.status === "deferred") {
      if (practice !== null && call.attempted !== true)
        await releaseUnattemptedPracticeBudget(practice.reservation).catch(() => {});
      deferred = call.reason;
      stoppedAt = index;
      break;
    }
    // ADR-0755: a kept assessment was counted when it was made.
    if (!turn.kept) countAssessment(state.budget);
    let outcome: Awaited<ReturnType<typeof settleAssessedTurn>> = null;
    // An assessed call was admitted, so it read its inputs.
    const { openPlanItems = [], catalog: read } = turn.inputs ?? {};
    if (call.status === "assessed" && read !== undefined) {
      if (practice !== null)
        await completePracticeCapture(context, practice, call.value, call.usage).catch(() => {});
      const tokens = ruleCaptureTokens(call, practice, openPlanItems);
      state.budget.tokensToday += tokens;
      counts.usageObserved += tokens;
      outcome = await settleAssessedTurn({
        context: { ...context, provider: call.provider },
        capture,
        response: call.value,
        catalog: read,
        state,
        now,
      });
    }
    if (typeof outcome === "object" && outcome !== null && "deferred" in outcome) {
      // The cross-check could not run now; the turn stays queued for a later cycle with its
      // assessment kept, so that cycle spends its call on the cross-check (ADR-0755).
      if (call.status === "assessed" && !turn.kept)
        await keepCaptureAssessment(root, capture, call, openPlanItems, now);
      deferred = outcome.deferred;
      stoppedAt = index;
      break;
    }
    if (turn.kept) await dropCaptureAssessment(root, capture.captureId);
    if (call.status === "assessed" && outcome !== "regenerate" && outcome !== "retry" && outcome)
      await writeSettledPlanItems(context, capture, call, openPlanItems, now);
    // ADR-0561: the first cross-check disagreement regenerates the turn in a later cycle.
    if (outcome === "regenerate") continue;
    if (outcome === null || outcome === "retry") {
      const next = await recordInstructionCaptureAttempt(root, capture, now);
      // A retained owner rule is never dropped; it waits for its backoff instead.
      if (next.retained === true || next.attempts < MAXIMUM_ATTEMPTS) continue;
      counts.failedCount += 1;
    } else countSettled(counts, outcomeName(outcome));
    state.assessed.push(assessedEntry(capture.captureId, outcome, now));
    const settled = outcome === null ? null : outcomeName(outcome);
    await removeSettledCapture(root, capture, settled, now);
  }
  // A deferral only delays the turn it stopped at and those after it, as a budget does; it never
  // lets them expire unassessed (Bora's note on #1052).
  if (stoppedAt !== null)
    for (const capture of queue.slice(stoppedAt))
      await renewQueuedInstructionCapture(root, capture, now);
  const review =
    deferred === null
      ? await reviewKeptRules(context, state, now, {
          readCatalog: () => catalog.read(),
          heldRoom: attempted < MAXIMUM_ASSESSMENTS_PER_CYCLE,
        })
      : { deferred: null, closedCount: 0 };
  deferred ??= review.deferred;
  state.lastCycleAt = now.toISOString();
  state.authorityBlocked = authorityBlocked(
    state,
    deferred,
    queue.length - counts.assessedCount - counts.failedCount,
    now,
  );
  await writeCycleState(root, base, state, now);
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
