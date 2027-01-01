// ADR-0710: held capture items are reviewed once against the rules in force, so one that says what a
// stored rule already says, or only settles one piece of work's choice (ADR-0702 decision 2), stops
// being Lervo debt with a named reason instead of waiting 30 days to expire.
import { inOneOrder } from "@lervo/name-order-contract";
import {
  catalogRuleTexts,
  coveredByReason,
  durableInstructionCatalogDigest,
  FEATURE_DECISION_NOT_RULE,
  heldCaptureReviewInstruction,
  heldCaptureReviewRequest,
  MAXIMUM_HELD_ITEMS_PER_REVIEW,
  parseHeldCaptureReviewResponse,
  stableId,
  type DurableInstructionCatalogInspection,
  type HeldCaptureReviewItem,
  type HeldCaptureReviewPlan,
  type HeldCaptureReviewResult,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCallOnAdmission,
  type InstructionCaptureAssessmentCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readHeldOwnerRules, recordHeldOwnerRuleReview } from "./instruction-capture-held-rule.js";
import { generatedRuleIdOf, readStoreInstructionPlanning } from "./instruction-store-planning.js";
import {
  captureBudgetAvailable,
  type HeldCapture,
  type InstructionCaptureState,
} from "./instruction-capture-state.js";

export const HELD_CAPTURE_REVIEW_STAGE = "instruction_held_review";
/** A review that could not finish is tried again after this long, so it never spends every cycle. */
const FAILED_REVIEW_RETRY_MILLISECONDS = 3_600_000;
/** An item left open is reviewed again once a day at most, and only when the rules changed. */
const OPEN_REVIEW_AGE_MILLISECONDS = 86_400_000;

export type HeldCaptureReviewOutcome =
  | { status: "idle" }
  | { status: "reviewed"; closedCount: number; tokens: number }
  | { status: "failed"; tokens: number }
  | Extract<InstructionCaptureAssessmentCall, { status: "deferred" }>;

interface Reviewable {
  item: HeldCapture;
  /** Whether it is a held-rule file, or an entry of the capture state's held list. */
  file: boolean;
}

type ReviewedItem = Reviewable & HeldCaptureReviewItem;

/** Whether an item may be reviewed now, before the catalog is known: the cheap first check. */
function dueBeforeCatalog(item: HeldCapture, now: Date): boolean {
  const review = item.reviewed;
  if (review === undefined) return true;
  const since = now.getTime() - Date.parse(review.at);
  return review.verdict === "failed"
    ? since >= FAILED_REVIEW_RETRY_MILLISECONDS
    : since >= OPEN_REVIEW_AGE_MILLISECONDS;
}

/** A failed review is retried; an open item only once the rules it was judged against changed. */
function due(item: HeldCapture, catalogDigest: string, now: Date): boolean {
  return (
    dueBeforeCatalog(item, now) &&
    (item.reviewed?.verdict !== "open" || item.reviewed.catalogDigest !== catalogDigest)
  );
}

async function reviewable(root: string, state: InstructionCaptureState): Promise<Reviewable[]> {
  // A reopened item was brought back on purpose; no review closes it again.
  return [
    ...state.held.map((item) => ({ item, file: false })),
    ...(await readHeldOwnerRules(root)).map((item) => ({ item, file: true })),
  ]
    .filter(({ item }) => item.reopenedAt === undefined)
    .sort((left, right) => inOneOrder(left.item.capturedAt, right.item.capturedAt));
}

/** Whether a cycle with nothing queued still has a held item to review. */
export async function heldCaptureReviewDue(
  root: string,
  state: InstructionCaptureState,
  now: Date,
): Promise<boolean> {
  return (await reviewable(root, state)).some(({ item }) => dueBeforeCatalog(item, now));
}

/**
 * The rules a held item may be covered by: the catalog's sources, less owner rules that are not
 * active, since restating a dormant or retired rule brings it back and is no repetition. Each
 * carries its whole text, as the cross-check reads a replaced rule: past the catalog's text budget
 * (ADR-1068) the classifier sees an old rule by its title line, and a title alone must never close
 * an item as covered.
 */
export async function coveringRules(
  root: string,
  catalog: DurableInstructionCatalogInspection,
): Promise<Array<{ path: string; excerpt: string }>> {
  const store = await readStoreInstructionPlanning(root);
  return catalogRuleTexts(catalog).filter(
    (entry) => !store?.inactiveRuleIds.has(generatedRuleIdOf(entry.path) ?? ""),
  );
}

async function record(
  root: string,
  state: InstructionCaptureState,
  target: Reviewable,
  review: Pick<HeldCapture, "closed" | "reviewed">,
): Promise<void> {
  if (target.file) return recordHeldOwnerRuleReview(root, target.item.captureId, review);
  const index = state.held.findIndex((entry) => entry.captureId === target.item.captureId);
  if (index < 0) return;
  const entry = state.held[index]!;
  if (review.closed === undefined) {
    state.held[index] = { ...entry, reviewed: review.reviewed! };
    return;
  }
  const { reviewed: _reviewed, removeAfter: _removeAfter, ...rest } = entry;
  state.held.splice(index, 1);
  state.closed = [...(state.closed ?? []), { ...rest, closed: review.closed }];
}

/**
 * Reviews up to eight held items in one governed, budgeted call, oldest first. The caller counts the
 * call against the capture budget. A review that cannot run leaves every item held as it was; one
 * that fails or answers out of contract marks them for a retry in an hour, never closes one.
 *
 * The catalog is a whole-repository read, so it is read only once the call is admitted: a review
 * deferred for the foreground or for capacity reads nothing, and the next cycle asks again
 * (pli_d7c085ae).
 */
export async function reviewHeldCaptures(input: {
  context: InstructionCaptureContext;
  readCatalog(): Promise<DurableInstructionCatalogInspection>;
  state: InstructionCaptureState;
  now: Date;
}): Promise<HeldCaptureReviewOutcome> {
  const root = input.context.storage.paths.repositoryRoot;
  const at = input.now.toISOString();
  const items = await reviewable(root, input.state);
  if (!items.some(({ item }) => dueBeforeCatalog(item, input.now))) return { status: "idle" };
  let catalogDigest = "";
  let batch: Reviewable[] = [];
  let plan: HeldCaptureReviewPlan<ReviewedItem> | undefined;
  const call = await runGovernedCaptureCallOnAdmission({
    context: input.context,
    call: { runPrefix: "capturereview", turnEventPrefix: "krev", stage: HELD_CAPTURE_REVIEW_STAGE },
    systemPrompt: heldCaptureReviewInstruction,
    async prepare() {
      const catalog = await input.readCatalog();
      const entries = catalog.semanticCatalog.canonicalInstructions.entries;
      catalogDigest = durableInstructionCatalogDigest(entries);
      // An open item whose rules did not change is judged as it was: its day starts over, so the
      // next cycles do not read the catalog again only to find the same.
      for (const target of items)
        if (dueBeforeCatalog(target.item, input.now) && !due(target.item, catalogDigest, input.now))
          await record(root, input.state, target, {
            reviewed: { at, catalogDigest, verdict: "open" },
          });
      batch = items
        .filter(({ item }) => due(item, catalogDigest, input.now))
        .slice(0, MAXIMUM_HELD_ITEMS_PER_REVIEW);
      if (batch.length === 0) return null;
      const rules = await coveringRules(root, catalog);
      return {
        captureId: stableId("kcap", {
          heldReview: batch.map(({ item }) => item.captureId),
          catalogDigest,
        }),
        catalogEntries: entries,
        sourceRevision: catalog.sourceSnapshotId,
        request: async () => {
          plan = heldCaptureReviewRequest({
            held: batch.map((target) => ({
              ...target,
              title: target.item.title,
              statement: target.item.statement,
            })),
            rules,
          });
          return plan.request;
        },
      };
    },
  });
  if (call === null) return { status: "idle" };
  if (call.status === "deferred") return call;
  const tokens = call.status === "assessed" ? (call.usage?.totalTokens ?? 0) : 0;
  let verdicts: HeldCaptureReviewResult<ReviewedItem> | null = null;
  if (call.status === "assessed" && plan !== undefined)
    try {
      verdicts = parseHeldCaptureReviewResponse(plan, call.value);
    } catch {
      verdicts = null;
    }
  if (verdicts === null) {
    const reviewed = { at, catalogDigest, verdict: "failed" as const };
    for (const target of batch) await record(root, input.state, target, { reviewed });
    return { status: "failed", tokens };
  }
  let closedCount = 0;
  for (const verdict of verdicts) {
    if (verdict.verdict === "open") {
      await record(root, input.state, verdict.item, {
        reviewed: { at, catalogDigest, verdict: "open" },
      });
      continue;
    }
    const reasonId =
      verdict.verdict === "covered"
        ? coveredByReason(verdict.coveredBy)
        : FEATURE_DECISION_NOT_RULE;
    await record(root, input.state, verdict.item, { closed: { at, reasonId } });
    closedCount += 1;
  }
  return { status: "reviewed", closedCount, tokens };
}

/**
 * ADR-0710: one review of held items when the budget has room, counted as one assessment. A review
 * that cannot run defers the cycle as an assessment would.
 */
export async function reviewHeldWithinBudget(
  context: InstructionCaptureContext,
  state: InstructionCaptureState,
  now: Date,
  readCatalog: () => Promise<DurableInstructionCatalogInspection>,
): Promise<{ deferred: string | null; closedCount: number }> {
  if (!captureBudgetAvailable(state.budget)) return { deferred: null, closedCount: 0 };
  const review = await reviewHeldCaptures({ context, readCatalog, state, now });
  if (review.status === "deferred") return { deferred: review.reason, closedCount: 0 };
  if (review.status === "idle") return { deferred: null, closedCount: 0 };
  state.budget.assessmentsThisHour += 1;
  state.budget.assessmentsToday += 1;
  state.budget.tokensToday += review.tokens;
  return { deferred: null, closedCount: review.status === "reviewed" ? review.closedCount : 0 };
}
