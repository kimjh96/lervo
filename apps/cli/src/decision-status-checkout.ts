// ADR-0990: names the decision records whose code a checkout's commits carry while the records still
// say `proposed`. It runs before a push and a merge, calls no model, and holds no Git action. A
// check that does not finish there is kept, and the turn's Stop makes it again.
import { resolve } from "node:path";

import { decisionsLeftProposed, decisionsLeftProposedText } from "@lervo/repository-knowledge";
import {
  checkoutRange,
  readDecisionLanding,
  type CheckoutRange,
} from "@lervo/repository-knowledge-runtime";

import { decisionStatusText, type DecisionStatusFailure } from "./decision-status-text.js";
import {
  endUnfinishedStatusCheck,
  keepUnfinishedStatusCheck,
  unfinishedStatusChecks,
  type UnfinishedStatusCheck,
} from "./decision-status-unfinished.js";
import { TerminalHookFailure, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { enclosingRepositoryRoot } from "./terminal-repository-root.js";

/** What one push or merge may spend on it. */
const DECISION_STATUS_MS = 500;
/** What keeping an unfinished check may take, its commits included. */
const KEEP_UNFINISHED_MS = 1_000;
/** What each later try may take, at a Stop or in the command. */
const LATER_STATUS_MS = 5_000;
/** How many a checkout keeps. One that can never be made would otherwise stay for every push. */
const UNFINISHED_STATUS_CHECKS_KEPT = 20;

type StatusCheck = { text: string | null; failure: null } | { failure: DecisionStatusFailure };

/** Why a check did not finish: out of time, or what Git or the file system said. */
function statusFailure(error: unknown, limitMs: number, outOfTime: boolean): DecisionStatusFailure {
  if (outOfTime)
    return { code: "decision_status_timeout", reason: decisionStatusText.outOfTime(limitMs) };
  // A failed Git command puts what Git said on the last line of its message.
  const reason = (error instanceof Error ? error.message : String(error)).trim().split("\n").at(-1);
  return { code: "decision_status_unreadable", reason: reason ?? "" };
}

/** Runs `check` within `limitMs` and turns what stops it into a failure with its code. */
async function finishedWithin(
  limitMs: number,
  check: () => Promise<string | null>,
): Promise<StatusCheck> {
  const deadline = performance.now() + limitMs;
  try {
    return {
      text: await withinTerminalDeadline(deadline, "decision_status", check),
      failure: null,
    };
  } catch (error) {
    // The deadline's timer may fire just before the clock reaches it.
    const outOfTime = error instanceof TerminalHookFailure || performance.now() >= deadline;
    return { failure: statusFailure(error, limitMs, outOfTime) };
  }
}

async function rangeText(root: string, range: CheckoutRange, limitMs: number) {
  const { change, records } = await readDecisionLanding(root, range, limitMs);
  return decisionsLeftProposedText(decisionsLeftProposed(records, change));
}

/** Drops the oldest checks past the limit, and returns them so that the caller can say so. */
async function droppedStatusChecks(root: string): Promise<UnfinishedStatusCheck[]> {
  const dropped = (await unfinishedStatusChecks(root)).slice(0, -UNFINISHED_STATUS_CHECKS_KEPT);
  await Promise.all(dropped.map(({ range }) => endUnfinishedStatusCheck(root, range)));
  return dropped;
}

/** Keeps a check the push or the merge goes on without, and says what follows. */
async function keptText(
  root: string,
  range: CheckoutRange | null,
  failure: DecisionStatusFailure,
  now: Date,
): Promise<string> {
  try {
    const dropped = await withinTerminalDeadline(
      performance.now() + KEEP_UNFINISHED_MS,
      "decision_status",
      async () => {
        const named = range ?? (await checkoutRange(root).catch(() => null));
        const check = { at: now.toISOString(), ...failure, range: named, told: false };
        await keepUnfinishedStatusCheck(root, check);
        return droppedStatusChecks(root);
      },
    );
    return decisionStatusText.kept(failure, dropped);
  } catch {
    return decisionStatusText.notKept(failure);
  }
}

async function leftProposedText(directory: string, now: Date): Promise<string | null> {
  // How far the check came, so that what it did not finish can be kept.
  const found: { root: string | null; range: CheckoutRange | null } = { root: null, range: null };
  const checked = await finishedWithin(DECISION_STATUS_MS, async () => {
    const root = await enclosingRepositoryRoot(directory);
    // Outside a Lervo repository nothing is checked.
    if (root === null) return null;
    found.root = root;
    const range = await checkoutRange(root);
    found.range = range;
    const text = await rangeText(root, range, DECISION_STATUS_MS);
    await endUnfinishedStatusCheck(root, range);
    return text;
  });
  if (checked.failure === null) return checked.text;
  // Without a repository found there is no checkout to keep the check in.
  if (found.root === null) return decisionStatusText.unanswered(checked.failure);
  return keptText(found.root, found.range, checked.failure, now);
}

/** The words before a push or a merge, or null when no record was left proposed. */
export async function decisionStatusBeforeAction(input: {
  workingDirectory: string;
  calls: readonly TerminalKnowledgeCall[];
  now: Date;
}): Promise<string | null> {
  const directories = new Set(
    input.calls.flatMap((call) =>
      call.kind === "action" && (call.action === "push" || call.action === "merge")
        ? [resolve(input.workingDirectory, call.directory ?? ".")]
        : [],
    ),
  );
  const texts = await Promise.all(
    [...directories].map((directory) => leftProposedText(directory, input.now)),
  );
  return joined(texts);
}

function joined(texts: readonly (string | null)[]): string | null {
  const said = new Set(texts.filter((text) => text !== null));
  return said.size === 0 ? null : [...said].join("\n");
}

/** Makes one kept check again. A finished one is forgotten; one that fails again stays, told. */
async function checkedAgain(root: string, kept: UnfinishedStatusCheck): Promise<string | null> {
  const checked = await finishedWithin(LATER_STATUS_MS, async () =>
    rangeText(root, kept.range ?? (await checkoutRange(root)), LATER_STATUS_MS),
  );
  if (checked.failure !== null) {
    await keepUnfinishedStatusCheck(root, { ...kept, ...checked.failure, told: true });
    return decisionStatusText.failedAgain(checked.failure, kept.at);
  }
  await endUnfinishedStatusCheck(root, kept.range);
  return checked.text;
}

/**
 * Makes the checks again that pushes and merges in this checkout went on without, and gives what
 * they found, or null. `untold` leaves out those a Stop already said failed again, so one that
 * cannot be made holds one turn once; the command tries every one.
 */
export async function retriedStatusChecks(
  workingDirectory: string,
  which: "untold" | "all",
): Promise<string | null> {
  try {
    const root = await enclosingRepositoryRoot(workingDirectory);
    if (root === null) return null;
    const kept = (await unfinishedStatusChecks(root)).filter(
      ({ told }) => which === "all" || !told,
    );
    return joined(await Promise.all(kept.map((check) => checkedAgain(root, check))));
  } catch (error) {
    return decisionStatusText.unanswered(statusFailure(error, LATER_STATUS_MS, false));
  }
}
