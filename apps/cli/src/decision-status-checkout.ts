// ADR-0995: names the decision records whose code a checkout's commits carry while the records still
// say `proposed`. It runs before a push and a merge, calls no model, and holds no Git action. A
// check that does not finish there is kept, and the turn's Stop makes it again.
import { resolve } from "node:path";

import { decisionsLeftProposed, decisionsLeftProposedText } from "@lervo/repository-knowledge";
import {
  checkoutRange,
  checkoutRangeBefore,
  defaultBranchHeads,
  readDecisionLanding,
  type CheckoutRange,
} from "@lervo/repository-knowledge-runtime";

import { decisionNamesFile } from "./decision-names-file.js";
import { decisionStatusText, type DecisionStatusFailure } from "./decision-status-text.js";
import {
  dropUnreadableStatusCheck,
  endUnfinishedStatusCheck,
  keepUnfinishedStatusCheck,
  unfinishedStatusChecks,
  type UnfinishedStatusCheck,
  type UnreadableStatusCheck,
} from "./decision-status-unfinished.js";
import { TerminalHookFailure, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { enclosingRepositoryRoot } from "./terminal-repository-root.js";
import { branchPushesSince, type BranchPushes, type PushedHead } from "./work-pushed-marker.js";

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

async function rangeText(root: string, range: CheckoutRange, limitMs: number, recordsAt?: string) {
  const { change, records, namesUnkept } = await readDecisionLanding(root, range, limitMs, {
    recordsAt,
    names: decisionNamesFile(root),
  });
  return joined([
    decisionsLeftProposedText(decisionsLeftProposed(records, change)),
    namesUnkept === null ? null : decisionStatusText.namesUnkept(namesUnkept),
  ]);
}

/** Drops the oldest checks past the limit, and returns them so that the caller can say so. */
async function droppedStatusChecks(root: string): Promise<UnfinishedStatusCheck[]> {
  const dropped = (await unfinishedStatusChecks(root)).checks.slice(
    0,
    -UNFINISHED_STATUS_CHECKS_KEPT,
  );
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

/** A check to make after its push or merge: the commits it is about, and since when. */
type LaterStatusCheck = Pick<UnfinishedStatusCheck, "at" | "range">;

/**
 * Makes one check later, with the records as `recordsAt` holds them. A finished one is kept no more;
 * one that fails is kept, told.
 */
async function checkedLater(
  root: string,
  later: LaterStatusCheck,
  recordsAt?: string,
): Promise<string | null> {
  const checked = await finishedWithin(LATER_STATUS_MS, async () =>
    rangeText(
      root,
      later.range ?? (await checkoutRangeBefore(root, new Date(later.at))),
      LATER_STATUS_MS,
      recordsAt,
    ),
  );
  if (checked.failure !== null) {
    await keepUnfinishedStatusCheck(root, { ...later, ...checked.failure, told: true });
    return decisionStatusText.failedAgain(checked.failure, later.at);
  }
  await endUnfinishedStatusCheck(root, later.range);
  return checked.text;
}

/** Says once that a kept file holds no check, and removes it so that no later turn is held for it. */
async function droppedUnreadable(unreadable: UnreadableStatusCheck): Promise<string> {
  await dropUnreadableStatusCheck(unreadable);
  return decisionStatusText.unreadable(unreadable);
}

/** One check's words, or why it could not be made, so that no other check is lost with it. */
const orFailure = (check: Promise<string | null>) =>
  check.catch((error: unknown) =>
    decisionStatusText.unanswered(statusFailure(error, LATER_STATUS_MS, false)),
  );

/**
 * Makes every check again that pushes and merges in this checkout went on without, and gives what
 * they found, or null.
 */
export async function retriedStatusChecks(workingDirectory: string): Promise<string | null> {
  return laterStatusChecks(workingDirectory, async (root) => {
    const { checks, unreadable } = await unfinishedStatusChecks(root);
    return [
      ...unreadable.map((file) => droppedUnreadable(file)),
      ...checks.map((check) => checkedLater(root, check)),
    ];
  });
}

/** Checks a branch head that a push at `at` sent, against the default branch before that push. */
async function pushedHeadText(root: string, { commit, at }: PushedHead, recordsAt?: string) {
  const range = await checkoutRangeBefore(root, new Date(at), commit);
  return checkedLater(root, { at, range }, recordsAt);
}

/**
 * Checks the heads a branch had before its newest one, where the default branch took them: what
 * they brought is no longer in what the newest one adds. A record the newest one settles is settled.
 */
async function landedHeadsText(root: string, { newest, earlier }: BranchPushes) {
  const landed = new Set(
    await defaultBranchHeads(
      root,
      earlier.map(({ commit }) => commit),
    ),
  );
  const heads = earlier.filter(({ commit }) => landed.has(commit));
  const texts = heads.map((head) => orFailure(pushedHeadText(root, head, newest.commit)));
  return joined(await Promise.all(texts));
}

/**
 * What a turn's first `Stop` says: the kept checks no `Stop` has tried yet, so one that cannot be
 * made holds one turn once, and the branch heads this turn pushed. Those are checked as the
 * `pre-push` hook named them, since a command that commits and then pushes was read before its
 * commit was there, and a push may name another branch than the checkout's.
 */
export async function decisionStatusAtStop(
  workingDirectory: string,
  turnStartedAt: Date | null,
): Promise<string | null> {
  return laterStatusChecks(workingDirectory, async (root) => {
    const { checks, unreadable } = await unfinishedStatusChecks(root);
    const branches = turnStartedAt === null ? [] : await branchPushesSince(root, turnStartedAt);
    const unkept = ({ commit }: PushedHead) => !checks.some(({ range }) => range?.head === commit);
    return [
      ...unreadable.map((file) => droppedUnreadable(file)),
      ...checks.filter(({ told }) => !told).map((check) => checkedLater(root, check)),
      ...branches.flatMap(({ newest, earlier }) => [
        ...(unkept(newest) ? [pushedHeadText(root, newest)] : []),
        landedHeadsText(root, { newest, earlier: earlier.filter(unkept) }),
      ]),
    ];
  });
}

async function laterStatusChecks(
  workingDirectory: string,
  started: (root: string) => Promise<Promise<string | null>[]>,
): Promise<string | null> {
  try {
    const root = await enclosingRepositoryRoot(workingDirectory);
    if (root === null) return null;
    return joined(await Promise.all((await started(root)).map(orFailure)));
  } catch (error) {
    return decisionStatusText.unanswered(statusFailure(error, LATER_STATUS_MS, false));
  }
}
