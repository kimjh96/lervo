// ADR-0716 section 4: the freshness check at a managed session's `Stop`. The first `Stop` blocks
// once when the turn's own change left living documents suspect, joined to the reconciliation
// block in one message; the second lets the turn end and leaves them `unresolved`. The
// declaration refuses `canonical_sources_current` while the turn has open suspicions.
import { messageText } from "@lervo/message-catalog";
import {
  checkDocumentFreshnessAtTurnEnd,
  documentFreshnessCheckoutDigest,
  documentFreshnessTurnDelta,
  documentFreshnessTurnDeltaUnreadNotice,
  documentFreshnessSuspicionActionable,
  documentFreshnessUncheckedNotice,
  recordDocumentFreshnessUncheckedChange,
  markDocumentUnlinkedTold,
  recordUnlinkedAtSecondStop,
  settleDocumentFreshnessTurnEndUnresolved,
  sha256,
  type DocumentFreshnessConfirmationTurn,
  type DocumentFreshnessTurnDelta,
  type DocumentFreshnessTurnChange,
  type DocumentFreshnessTurnEnd,
  type DocumentUnlinkedLine,
} from "@lervo/repository-knowledge";

import {
  changeIn,
  foundCheckouts,
  type TurnCheckout,
  type UntoldChange,
  workedCheckouts,
} from "./terminal-freshness-turn-change.js";
import { TerminalHookFailure, withinTerminalDeadline } from "./terminal-hook-budget.js";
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
  /** The session as terminal events keep it, by which the checkouts its calls reached are found. */
  terminalSessionDigest: string;
  /** Recorded on the turn-end set; the declaration check records nothing and passes none. */
  sessionDigest: string;
  turnStartedAt: Date;
  now: Date;
  record: boolean;
}

/** What a check reads of the turn in one checkout. */
interface CheckoutTurn {
  root: string;
  stateRoot: string;
  change: DocumentFreshnessTurnChange;
  turnStartedAt: Date;
  sessionDigest: string;
  checkoutDigest: string;
  now: Date;
  deadlineAt?: number;
}

interface CheckedCheckout<Checked> {
  /** The checkout to name in a notice; null for the one the turn ends in. */
  elsewhere: { root: string; role: "began" | "reached" } | null;
  result: Checked | UncheckedTurn;
}

/** `performance.now()` at the two bounds of a turn's check; the declaration's has neither. */
interface TurnCheckBounds {
  /** Where each step stops itself. */
  core?: number;
  /** Where the hook stops waiting for a step that did not. */
  hook?: number;
}

/** Waits for `work` no longer than the hook does; `passed` answers for work it stopped waiting for. */
async function withinHookBound<T>(
  hook: number | undefined,
  work: () => Promise<T>,
  passed: () => Promise<T>,
): Promise<T> {
  if (hook === undefined) return work();
  try {
    return await withinTerminalDeadline(hook, "turn_freshness", work);
  } catch (error) {
    if (error instanceof TerminalHookFailure) return passed();
    throw error;
  }
}

/**
 * The turn's `check` in each checkout it changed; empty when it changed nothing. The checkouts are
 * checked side by side and each comes back with its own result, so one whose Git fails or hangs
 * takes neither the other's time nor its findings.
 */
async function checkTurn<Checked>(
  input: TurnCheckInput,
  check: (turn: CheckoutTurn) => Promise<Checked>,
): Promise<CheckedCheckout<Checked>[]> {
  // The declaration check records nothing and waits for its answer, so only a recording one is bound.
  const startedAt = performance.now();
  const bounds: TurnCheckBounds = input.record
    ? { core: startedAt + TURN_END_CORE_MS, hook: startedAt + TURN_END_FRESHNESS_MS }
    : {};
  const roots = await resolveTerminalRoots(input.workingDirectory).catch(() => null);
  if (roots === null) return [{ elsewhere: null, result: uncheckedTurn("store_unavailable") }];
  const missed = async (...miss: [UntoldChange, "prepared_snapshot" | "hook_bound"]) => [
    { elsewhere: null, result: await unchecked(roots, input, ...miss, null) },
  ];
  const checkouts = await withinHookBound(
    bounds.hook,
    () => workedCheckouts({ ...roots, ...input }, bounds.core),
    () => Promise.resolve(null),
  );
  if (checkouts === null) return missed("deadline_exceeded", "hook_bound");
  if (typeof checkouts === "string") return missed(checkouts, "prepared_snapshot");
  const checked = await Promise.all(
    checkouts.map(async (checkout) => {
      const result = await withinHookBound(
        bounds.hook,
        () => checkCheckout(roots, input, checkout, bounds.core, check),
        // The core stops recording at its own bound, so a late result writes nothing.
        () => unchecked(roots, input, "deadline_exceeded", "hook_bound", checkout),
      );
      const { root, role } = checkout;
      return result === null
        ? []
        : [{ elsewhere: role === "began" || role === "reached" ? { root, role } : null, result }];
    }),
  );
  return checked.flat();
}

/** The turn's check in one checkout; null when the turn changed nothing there. */
async function checkCheckout<Checked>(
  roots: TerminalRoots,
  input: TurnCheckInput,
  checkout: TurnCheckout,
  deadlineAt: number | undefined,
  check: (turn: CheckoutTurn) => Promise<Checked>,
): Promise<Checked | UncheckedTurn | null> {
  const change = await changeIn(checkout, input.turnStartedAt, deadlineAt);
  if (change === null) return null;
  if (typeof change === "string") return unchecked(roots, input, change, "turn_change", checkout);
  return check({
    root: checkout.root,
    stateRoot: roots.evidenceRoot,
    change,
    turnStartedAt: input.turnStartedAt,
    sessionDigest: input.sessionDigest,
    checkoutDigest: documentFreshnessCheckoutDigest(checkout.root),
    now: input.now,
    ...(deadlineAt === undefined ? {} : { deadlineAt }),
  });
}

type UncheckedTurn = Extract<DocumentFreshnessTurnEnd, { status: "unchecked" }>;

/** What a check that could not run answers. */
function uncheckedTurn(reasonCode: UntoldChange): UncheckedTurn {
  return {
    status: "unchecked",
    reasonCode,
    notice: documentFreshnessUncheckedNotice("this turn", reasonCode),
  };
}

/** A turn end that could not run, recorded for the resident when the check records. */
async function unchecked(
  roots: { evidenceRoot: string },
  input: { observationId: string; now: Date; record: boolean },
  reasonCode: UntoldChange,
  failedStep: "prepared_snapshot" | "turn_change" | "hook_bound",
  /** The checkout it could not check, so those of one turn stay apart; null for the turn. */
  checkout: TurnCheckout | null,
): Promise<UncheckedTurn> {
  if (input.record)
    await recordDocumentFreshnessUncheckedChange(roots.evidenceRoot, {
      enforcementPoint: "turn_end",
      changeDigest: sha256(["turn", input.observationId].join("\0")),
      reasonCode,
      occurredAt: input.now.toISOString(),
      failedStep,
      ...(checkout === null
        ? {}
        : { checkoutDigest: documentFreshnessCheckoutDigest(checkout.root) }),
    }).catch(() => undefined);
  return uncheckedTurn(reasonCode);
}

/** The turn a `Stop` ends, as its hook knows it. */
export interface StoppedTurn {
  workingDirectory: string;
  providerSessionId: string;
  terminalSessionDigest: string;
  observationId: string;
  turnStartedAt: Date;
  now: Date;
}

/**
 * The first `Stop`'s freshness block, or null to let the turn end. A check that cannot run is
 * recorded as unchecked for the resident and does not block; the turn's commits are then not
 * recorded as checked, so the resident checks them. `report` hears that the turn could not be asked
 * about older unlinked documents (ADR-1108), which holds no turn.
 */
export async function freshnessBlockAtStop(
  input: StoppedTurn,
  report: (line: string) => void,
): Promise<string | null> {
  const checked = await checkTurn(
    { ...input, sessionDigest: sha256(input.providerSessionId), record: true },
    (turn) => checkDocumentFreshnessAtTurnEnd({ ...turn, workId: null, record: true }),
  );
  for (const { result } of checked)
    if (result.status === "checked" && result.backlogFailure !== null)
      report(`${messageText("unlinked.turnEnd.notAsked", { failure: result.backlogFailure })}\n`);
  const blocks = checked.flatMap(({ elsewhere, result }) => {
    if (result.status === "unchecked" || result.blockReason === null) return [];
    if (elsewhere === null) return [result.blockReason];
    const { root, role } = elsewhere;
    const did = role === "began" ? "began" : "also worked";
    return [
      `In ${root}, where this turn ${did} (confirm there with --root):\n${result.blockReason}`,
    ];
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
 * The second `Stop`, before the settlement: the documents the turn left unlinked after its first one
 * join those that one named (ADR-1088). It holds nothing; a look that cannot run is recorded, and
 * one that cannot be recorded either is the caller's to say.
 */
export async function lookForUnlinkedAtReenteredStop(input: StoppedTurn): Promise<void> {
  await checkTurn(
    { ...input, sessionDigest: sha256(input.providerSessionId), record: true },
    recordUnlinkedAtSecondStop,
  );
}

/**
 * A second `Stop` whose turn's prepared context could not be read, so nothing was looked at. A
 * record that cannot be written is the caller's to say.
 */
export async function recordUnreadTurnAtReenteredStop(input: {
  evidenceRoot: string;
  terminalSessionDigest: string;
  now: Date;
  failure: string;
}): Promise<void> {
  const occurredAt = input.now.toISOString();
  await recordDocumentFreshnessUncheckedChange(input.evidenceRoot, {
    enforcementPoint: "turn_end",
    changeDigest: sha256(["second_stop", input.terminalSessionDigest, occurredAt].join("\0")),
    reasonCode: "store_unavailable",
    occurredAt,
    failedStep: "turn_context",
    failure: input.failure,
  });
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
      deadlineAt: performance.now() + TURN_END_CORE_MS,
    });
  } catch {
    // The resident takes suspicions nobody settled once their grace passes.
  }
}

/**
 * The living documents the turn's change leaves open, for the declaration; nothing is recorded.
 * A checkout that cannot be checked names none, and `unchecked` says why, one line for each.
 */
export async function freshnessOpenAtDeclaration(input: {
  workingDirectory: string;
  terminalSessionDigest: string;
  observationId: string;
  turnStartedAt: Date;
  now: Date;
}): Promise<{ documents: string[]; unchecked: string | null }> {
  const documents: string[] = [];
  const unchecked: string[] = [];
  for (const { elsewhere, result } of await checkTurn(
    { ...input, sessionDigest: "", record: false },
    (turn) => checkDocumentFreshnessAtTurnEnd({ ...turn, workId: null, record: false }),
  ))
    if (result.status === "unchecked")
      unchecked.push(elsewhere === null ? result.notice : `In ${elsewhere.root}: ${result.notice}`);
    else
      documents.push(
        ...result.suspicions
          .filter(documentFreshnessSuspicionActionable)
          // As `confirm` takes it from the checkout the turn is in now.
          .map((item) =>
            elsewhere === null
              ? item.documentPath
              : `${item.documentPath} --root ${elsewhere.root}`,
          ),
      );
  return { documents, unchecked: unchecked.length === 0 ? null : unchecked.join("\n") };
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
}): Promise<DocumentFreshnessConfirmationTurn | UntoldChange | null> {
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
 * suspect and the summary-set change it reported, or one line that says they cannot be read; the
 * queue takes the suspicions after their grace either way. The documents it left unlinked are for
 * {@link markUnlinkedTold} once their line is delivered.
 */
export async function freshnessTurnDelta(input: {
  root: string;
  executionRoot: string;
  providerSessionId: string;
  now: Date;
}): Promise<DocumentFreshnessTurnDelta> {
  return documentFreshnessTurnDelta({
    stateRoot: input.root,
    root: input.executionRoot,
    checkoutRoot: checkoutRootOf(input.executionRoot),
    sessionDigest: sha256(input.providerSessionId),
    now: input.now,
  }).catch((error: unknown) => ({
    summary: null,
    lines: [
      documentFreshnessTurnDeltaUnreadNotice(
        error instanceof Error ? error.message : String(error),
      ),
    ],
    unlinked: null,
  }));
}

/** Keeps a delivered line of unlinked documents from the session's later prompts. */
export function markUnlinkedTold(
  root: string,
  { listed }: DocumentUnlinkedLine,
  at: string,
): Promise<void> {
  return markDocumentUnlinkedTold(root, listed, new Date(at));
}
