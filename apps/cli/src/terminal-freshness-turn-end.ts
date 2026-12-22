// ADR-0716 section 4: the freshness check at a managed session's `Stop`. The first `Stop` blocks
// once when the turn's own change left living documents suspect, joined to the reconciliation
// block in one message; the second lets the turn end and leaves them `unresolved`. The
// declaration refuses `canonical_sources_current` while the turn has open suspicions.
import {
  checkDocumentFreshnessAtTurnEnd,
  documentFreshnessCheckoutDigest,
  documentFreshnessTurnDelta,
  documentFreshnessSuspicionActionable,
  documentFreshnessUncheckedNotice,
  recordDocumentFreshnessUncheckedChange,
  settleDocumentFreshnessTurnEndUnresolved,
  sha256,
  type DocumentFreshnessConfirmationTurn,
  type DocumentFreshnessTurnEnd,
} from "@lervo/repository-knowledge";

import { changeIn, foundCheckouts, type TurnCheckout } from "./terminal-freshness-turn-change.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { repositoryCheckouts } from "./terminal-turn-checkouts.js";

/** The turn end's own bound inside the `Stop` hook's budget. */
const TURN_END_FRESHNESS_MS = 3_000;

/**
 * The recording turn end's own bound, from reading the turn's change to the last write; the hook's
 * deadline above it is the backstop. Each step stops at it, so abandoned work ends within one step.
 */
const TURN_END_CORE_MS = 2_500;

type TerminalRoots = Awaited<ReturnType<typeof resolveTerminalRoots>>;

interface TurnCheckInput {
  workingDirectory: string;
  /** The prepared turn whose snapshot says which bytes were there before the turn. */
  observationId: string;
  /** Recorded on the turn-end set; the declaration check records nothing and passes none. */
  sessionDigest: string;
  turnStartedAt: Date;
  now: Date;
  record: boolean;
}

interface CheckedCheckout {
  /** The checkout to name in a notice; null for the one the turn ends in. */
  left: string | null;
  result: DocumentFreshnessTurnEnd;
}

/** The turn's check in each checkout it changed; empty when it changed nothing. */
async function checkTurn(input: TurnCheckInput): Promise<CheckedCheckout[]> {
  // The declaration check records nothing and waits for its answer, so only a recording one is bound.
  const deadlineAt = input.record ? performance.now() + TURN_END_CORE_MS : undefined;
  let roots: TerminalRoots;
  try {
    roots = await resolveTerminalRoots(input.workingDirectory);
  } catch {
    return [];
  }
  const checkouts = await foundCheckouts(roots.executionRoot, input.observationId, deadlineAt);
  if (typeof checkouts === "string")
    return [
      { left: null, result: await unchecked(roots, input, checkouts, "prepared_snapshot", null) },
    ];
  const checked: CheckedCheckout[] = [];
  for (const checkout of checkouts) {
    const change = await changeIn(checkout, input.turnStartedAt, deadlineAt);
    if (change === null) continue;
    const result =
      typeof change === "string"
        ? await unchecked(roots, input, change, "turn_change", checkout)
        : await checkDocumentFreshnessAtTurnEnd({
            root: checkout.root,
            stateRoot: roots.evidenceRoot,
            change,
            turnStartedAt: input.turnStartedAt,
            sessionDigest: input.sessionDigest,
            checkoutDigest: documentFreshnessCheckoutDigest(checkout.root),
            workId: null,
            now: input.now,
            record: input.record,
            ...(deadlineAt === undefined ? {} : { deadlineAt }),
          });
    checked.push({ left: checkout.left ? checkout.root : null, result });
  }
  return checked;
}

/** A turn end that could not run, recorded for the resident when the check records. */
async function unchecked(
  roots: { evidenceRoot: string },
  input: { observationId: string; now: Date; record: boolean },
  reasonCode: "store_unavailable" | "deadline_exceeded",
  failedStep: "prepared_snapshot" | "turn_change" | "hook_bound",
  /** The checkout it could not read, so the two of a moved turn stay apart; null for the turn. */
  checkout: TurnCheckout | null,
): Promise<DocumentFreshnessTurnEnd> {
  if (input.record)
    await recordDocumentFreshnessUncheckedChange(roots.evidenceRoot, {
      enforcementPoint: "turn_end",
      changeDigest: sha256(
        ["turn", input.observationId, ...(checkout?.left ? [checkout.root] : [])].join("\0"),
      ),
      reasonCode,
      occurredAt: input.now.toISOString(),
      failedStep,
    }).catch(() => undefined);
  return {
    status: "unchecked",
    reasonCode,
    notice: documentFreshnessUncheckedNotice("this turn", reasonCode),
  };
}

/**
 * The first `Stop`'s freshness block, or null to let the turn end. A check that cannot run is
 * recorded as unchecked for the resident and does not block; the turn's commits are then not
 * recorded as checked, so the resident checks them.
 */
export async function freshnessBlockAtStop(input: {
  workingDirectory: string;
  providerSessionId: string;
  observationId: string;
  turnStartedAt: Date;
  now: Date;
}): Promise<string | null> {
  const record = { ...input, sessionDigest: sha256(input.providerSessionId), record: true };
  const checked = await withinTerminalDeadline(
    performance.now() + TURN_END_FRESHNESS_MS,
    "turn_freshness",
    () => checkTurn(record),
  ).catch(async () => {
    // The core stops recording at its own bound, so a late result writes nothing.
    const roots = await resolveTerminalRoots(input.workingDirectory).catch(() => null);
    if (roots !== null) await unchecked(roots, record, "deadline_exceeded", "hook_bound", null);
    return [];
  });
  const blocks = checked.flatMap(({ left, result }) => {
    if (result.status === "unchecked" || result.blockReason === null) return [];
    return left === null
      ? [result.blockReason]
      : [`In ${left}, where this turn began (confirm there with --root):\n${result.blockReason}`];
  });
  return blocks.length === 0 ? null : blocks.join("\n");
}

/** Finds the repository's checkout a set was recorded in; null when it is gone. */
function checkoutRootOf(executionRoot: string): (checkoutDigest: string) => Promise<string | null> {
  return async (checkoutDigest) => {
    if (checkoutDigest === documentFreshnessCheckoutDigest(executionRoot)) return executionRoot;
    const roots = await repositoryCheckouts(executionRoot, undefined).catch(() => []);
    return roots.find((root) => documentFreshnessCheckoutDigest(root) === checkoutDigest) ?? null;
  };
}

/**
 * The second `Stop`: the session's open suspicions become `unresolved`, except documents the agent
 * changed after the first `Stop`, which become `updated`.
 */
export async function settleFreshnessAtReenteredStop(input: {
  workingDirectory: string;
  providerSessionId: string;
  now: Date;
}): Promise<void> {
  try {
    const roots = await resolveTerminalRoots(input.workingDirectory);
    await settleDocumentFreshnessTurnEndUnresolved({
      stateRoot: roots.evidenceRoot,
      root: roots.executionRoot,
      checkoutRoot: checkoutRootOf(roots.executionRoot),
      sessionDigest: sha256(input.providerSessionId),
      workId: null,
      now: input.now,
    });
  } catch {
    // The resident takes suspicions nobody settled once their grace passes.
  }
}

/**
 * The living documents the turn's change leaves open, for the declaration; nothing is recorded.
 * A check that cannot run names none, and the reason says why.
 */
export async function freshnessOpenAtDeclaration(input: {
  workingDirectory: string;
  observationId: string;
  turnStartedAt: Date;
  now: Date;
}): Promise<{ documents: string[]; unchecked: string | null }> {
  const checked = await checkTurn({ ...input, sessionDigest: "", record: false }).catch(() => []);
  const open = { documents: [] as string[], unchecked: null as string | null };
  for (const { left, result } of checked)
    if (result.status === "unchecked") open.unchecked ??= result.notice;
    else
      open.documents.push(
        ...result.suspicions
          .filter(documentFreshnessSuspicionActionable)
          // As `confirm` takes it from the checkout the turn is in now.
          .map((item) =>
            left === null ? item.documentPath : `${item.documentPath} --root ${left}`,
          ),
      );
  return open;
}

/**
 * ADR-0716 section 4: the open turn a confirmation answers, so a suspicion the declaration found
 * before any `Stop` recorded it can be confirmed. Null when the turn changed nothing; a change that
 * cannot be told comes back as its reason, never as no suspicion. Only the checkout the confirmation
 * names is read: the other one of a moved turn has its own documents.
 */
export async function freshnessConfirmationTurn(input: {
  workingDirectory: string;
  observationId: string;
  turnStartedAt: Date;
}): Promise<DocumentFreshnessConfirmationTurn | "store_unavailable" | "deadline_exceeded" | null> {
  const roots = await resolveTerminalRoots(input.workingDirectory).catch(() => null);
  if (roots === null) return "store_unavailable";
  const checkouts = await foundCheckouts(roots.executionRoot, input.observationId, undefined);
  if (typeof checkouts === "string") return checkouts;
  const checkout = checkouts.find(({ root }) => root === roots.executionRoot)!;
  const change = await changeIn(checkout, input.turnStartedAt, undefined);
  if (change === null || typeof change === "string") return change;
  return {
    change,
    turnStartedAt: input.turnStartedAt,
    checkoutDigest: documentFreshnessCheckoutDigest(roots.executionRoot),
  };
}

/**
 * ADR-0716 section 6: the next turn's delta lines for documents the session's earlier turn left
 * suspect and the summary-set change it reported; none when they cannot be read, since the queue
 * takes the suspicions after their grace anyway.
 */
export async function freshnessTurnDeltaLines(input: {
  root: string;
  executionRoot: string;
  providerSessionId: string;
  now: Date;
}): Promise<string[]> {
  return documentFreshnessTurnDelta({
    stateRoot: input.root,
    root: input.executionRoot,
    checkoutRoot: checkoutRootOf(input.executionRoot),
    sessionDigest: sha256(input.providerSessionId),
    now: input.now,
  }).catch(() => []);
}
