// `lervo knowledge gate`: the check Lervo's Git hooks run before a commit or push (ADR-0687,
// delivery, "Lervo Git hooks"). It exits 0 to let the action run and `GATE_HELD_EXIT` to hold it,
// with the pending change on stderr. An AI session whose launch records do not read is held too, with
// a code, since no check can finish for it, and so is one whose check failed in a Lervo project. Any
// other failure lets the action run. A check that failed is recorded as `failed_open` where it can
// be, and otherwise a marker is left for the next Lervo call.
// A commit it lets run also prints the documents the commit makes suspect (ADR-0716), never holding it.
// With `--claim`, the gate publishes its decision in the claim link as soon as it decides, so the
// hook acts on it at its two-second deadline whatever the gate still records; the hook that
// stopped waiting first owns the result instead, and the gate then finishes and records what it
// decided as a late outcome, holding nothing (ADR-0855). The hook shows only what the gate wrote
// before it acted, so a notice printed after the deadline, such as the documents a commit makes
// suspect, reaches Git only when it is in time; the store keeps those documents' suspicion set.
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import { messageText } from "@lervo/message-catalog";
import { repositorySnapshotGitHead } from "@lervo/orchestrator";
import { withGitAnswersWithin } from "@lervo/project-storage";
import type { KnowledgeActionCheckFailure } from "@lervo/repository-knowledge-runtime";

import { aiSession } from "./ai-session.js";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { CommitPathsLateError } from "./commit-paths-failure.js";
import type { KnowledgeGateAction } from "./knowledge-action-gate.js";
import { requestDecisionComparisons } from "./decision-comparison-checkout.js";
import { freshnessNoticeAtCommit, type CommitPathScope } from "./knowledge-freshness-gate.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import { gateMarkerReplayNotice } from "./knowledge-gate-marker-replay.js";
import { keptCheckNotice } from "./knowledge-unrecorded-check.js";
import {
  checkKnowledgeAction,
  recordFailedOpenCheck,
  unrecordedCheckNotice,
} from "./knowledge-gate-check.js";
import { timedClaim, type KnowledgeGateTimes } from "./knowledge-gate-times.js";
import { GATE_SECONDS } from "./knowledge-git-hooks.js";
import {
  checkClaimAt,
  removeStaleCheckClaims,
  type CheckClaim,
  type CheckDecision,
} from "./knowledge-late-check.js";
import { heldOwnerRuleDeletion } from "./knowledge-rule-deletion-gate.js";
import {
  millisecondsUntil,
  readStagedChanges,
  type StagedChange,
} from "./knowledge-staged-changes.js";
import { HOOK_GIT_ANSWER_LIMIT_MS } from "./terminal-hook-budget.js";
import { enclosingRepositoryRoot } from "./terminal-repository-root.js";
import { resolveTerminalRoots, type TerminalRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

/** The exit status that holds the action; every other status lets it run. */
export const GATE_HELD_EXIT = 3;

export const knowledgeGateUsage =
  "  lervo knowledge gate --action <commit|push> [--claim <path>] [--root <path>]  (run by Lervo's Git hooks)";

/** `--claim` names a file whose name is no check ID; the usage is the next step. */
const claimMisuse = () =>
  new CommandUsageError("--claim names a file whose name is a check ID.", {
    code: "knowledge_gate_claim_invalid",
  });

const ACTIONS = new Set<KnowledgeGateAction>(["commit", "push"]);

/**
 * When, on the gate process's own `performance.now()` clock, its freshness check stops: the hook's
 * two-second watchdog less half a second to record a miss and exit. Process start stands in for
 * the hook's start, so a slow start leaves the check less time, never the watchdog.
 */
export const GATE_WORK_UNTIL_MS = GATE_SECONDS * 1_000 - 500;

/**
 * How long the rule check may wait for Git before it is ended as hung. Far past the hook's wait,
 * never near it: a Git that is only slow must still answer, because the late result is the one
 * record that names a rule change that ran (ADR-0855).
 */
const RULE_CHECK_GIT_HANG_MS = 30_000;

interface GateArguments {
  readonly action: KnowledgeGateAction;
  readonly claim?: string | undefined;
  readonly root?: string | undefined;
}

/** What the hook asked for, or null once the misuse is on stderr. */
function gateArguments(args: string[], io: CliIo): GateArguments | null {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        action: { type: "string" },
        claim: { type: "string" },
        root: { type: "string" },
      },
    });
  } catch (error) {
    writeCommandError(io, error, { usage: knowledgeGateUsage });
    return null;
  }
  const action = parsed.values.action as KnowledgeGateAction | undefined;
  if (action === undefined || !ACTIONS.has(action)) {
    writeCommandError(io, new CommandUsageError("--action is commit or push."), {
      usage: knowledgeGateUsage,
    });
    return null;
  }
  return { action, claim: parsed.values.claim, root: parsed.values.root };
}

/** The hook's claim, named in the gate's times, or null once the misuse is on stderr. */
function askedClaim(
  claimPath: string,
  action: KnowledgeGateAction,
  io: CliIo,
  times: KnowledgeGateTimes | undefined,
): CheckClaim | null {
  // A held reason is written before the claim names `held`, so the hook that reads it can show it.
  const asked = checkClaimAt(claimPath, (reason) => io.stderr(`${reason}\n`));
  if (asked === null) {
    writeCommandError(io, claimMisuse(), { usage: knowledgeGateUsage });
    return null;
  }
  times?.check(asked.id, action);
  return timedClaim(asked, times);
}

/** Decides whether the commit or push may run, with a Git hook's time to ask Git in. */
export function runKnowledgeGate(...asked: Parameters<typeof decideAtGate>): Promise<number> {
  return withGitAnswersWithin(HOOK_GIT_ANSWER_LIMIT_MS, () => decideAtGate(...asked));
}

/**
 * `until` bounds the freshness check on the `performance.now()` clock; the CLI passes
 * `GATE_WORK_UNTIL_MS`. Without it the check keeps only its own bound from when it starts. `times`
 * marks when the gate reaches each stage.
 */
async function decideAtGate(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
  until?: number,
  times?: KnowledgeGateTimes,
): Promise<number> {
  const called = gateArguments(args, io);
  if (called === null) return 1;
  const { action } = called;
  const claimPath = called.claim === undefined ? undefined : resolve(io.cwd, called.claim);
  const claim = claimPath === undefined ? undefined : askedClaim(claimPath, action, io, times);
  if (claim === null) return 1;
  const workingDirectory = resolve(io.cwd, called.root ?? ".");
  if (claimPath !== undefined)
    await removeStaleCheckClaims(dirname(claimPath), now).catch((error: unknown) =>
      io.stderr(
        `Lervo could not remove old check claims (knowledge_check_claims_unremoved, ${(error as Error).name}); the next gate tries again.\n`,
      ),
    );
  const gate: UncheckedGate = { workingDirectory, action, now, io, times };
  // The document check's list, started beside the first work that waits on Git. A list nobody
  // awaits, such as that of a commit the rule check holds, fails no check. This Git ends with the
  // document check's limit: a list that comes later is of no use to it.
  const gitUntil = until ?? performance.now() + GATE_WORK_UNTIL_MS;
  const staged =
    action === "commit"
      ? readStagedChanges(workingDirectory, environment, millisecondsUntil(gitUntil))
      : undefined;
  staged?.catch(() => undefined);
  // Where the commit starts, which a miss names so the turn end can make up for it. Read now, since
  // a gate past the hook's wait would find HEAD on the commit it is to check.
  const start = action === "commit" ? commitStart(workingDirectory, gitUntil, claim) : undefined;
  let roots: TerminalRoots | undefined;
  // ADR-0716: every commit that runs is checked once for the documents it makes suspect, also one
  // whose decision came late: past the hook's wait the check records its own miss.
  let documentsChecked = false;
  const checkDocuments = async (): Promise<void> => {
    if (action !== "commit" || documentsChecked) return;
    documentsChecked = true;
    // Both checks read the one list; each keeps its own limit on the wait.
    const listPaths = async (_root: string, _scope: CommitPathScope, timeoutMs: number) =>
      stagedPathsWithin(staged!, timeoutMs);
    const notice = await freshnessNoticeAtCommit({
      workingDirectory,
      now,
      until,
      roots,
      listPaths,
      startRevision: async (timeoutMs) => (await within(start!, timeoutMs)) ?? undefined,
    });
    if (notice !== null) io.stderr(`${notice}\n`);
    // ADR-0930: the commit's decision records are compared with older ones by the resident.
    const unasked = await requestDecisionComparisons({
      workingDirectory,
      scope: "staged",
      now,
      until,
      listPaths,
    });
    if (unasked !== null) io.stderr(`${unasked}\n`);
  };
  try {
    // Started beside the rule check and awaited after it: a rule change is held also where the
    // roots cannot be resolved.
    const resolving = resolveTerminalRoots(workingDirectory);
    resolving.catch(() => undefined);
    if (action === "commit") {
      const deletion = await heldOwnerRuleDeletion(
        workingDirectory,
        environment,
        performance.now() + RULE_CHECK_GIT_HANG_MS,
      );
      times?.reached("rule_change_checked");
      if (deletion !== null) return await holdOrRecordLate(deletion, claim);
    }
    roots = await resolving;
    times?.reached("roots_resolved");
    const checked = await checkKnowledgeAction({
      workingDirectory,
      roots,
      action,
      enforcementPoint: "git_hook",
      environment,
      now,
      ...(claim === undefined ? {} : { claim }),
      beforeRecord: checkDocuments,
      times,
    });
    if (checked.recorded || checked.kept !== null) times?.reached("recorded");
    // A gate with a claim showed the reason as it settled; the notices about earlier records follow.
    if (claim === undefined && checked.reason !== null) io.stderr(`${checked.reason}\n`);
    if (checked.replayFailure !== null)
      io.stderr(`${gateMarkerReplayNotice(checked.replayFailure)}\n`);
    if (checked.kept !== null) io.stderr(`${keptCheckNotice(checked.kept.error)}\n`);
    if (checked.outcome === "late") return 0;
    if (checked.outcome === "held" || checked.outcome === "refused") return GATE_HELD_EXIT;
  } catch (error) {
    // A decision the hook may already have acted on stands. Its record is kept for the next call
    // unless the checkout's marker could not be written either; then it has no trace.
    const published = claim?.published() ?? null;
    if (published !== null) {
      io.stderr(`${unrecordedCheckNotice(failedOpenReplayKind(error))}\n`);
      if (published === "held") return GATE_HELD_EXIT;
    } else {
      const refused = await refusedUnchecked(gate, claim, environment, error);
      // Before the record, which waits for the store's writer.
      if (!refused) await checkDocuments();
      // Whoever owns the result, the check finished without deciding; under the hook's check ID
      // a reader counts it as failed, not as never finished.
      await recordUnchecked(gate, {
        cause: "check_failed",
        ...(claim === undefined ? {} : { checkId: claim.id }),
      });
      if (refused) return GATE_HELD_EXIT;
    }
  }
  await checkDocuments();
  return 0;

  /** Holds a commit that deletes an owner rule, or, past the hook's wait, records that it ran. */
  async function holdOrRecordLate(deletion: string, held: CheckClaim | undefined): Promise<number> {
    if (held === undefined) {
      io.stderr(`${deletion}\n`);
      return GATE_HELD_EXIT;
    }
    if ((await owner(held, { outcome: "held", reason: deletion })) === "gate")
      return GATE_HELD_EXIT;
    await checkDocuments();
    await recordUnchecked(gate, { cause: "deadline", checkId: held.id, lateOutcome: "held" });
    return 0;
  }
}

/** What one gate's record of an action that ran unchecked names, and where the gate speaks. */
interface UncheckedGate {
  readonly workingDirectory: string;
  readonly action: KnowledgeGateAction;
  readonly now: Date;
  readonly io: CliIo;
  readonly times: KnowledgeGateTimes | undefined;
}

/** Records that the action ran unchecked, or says that nothing could keep that record. */
async function recordUnchecked(
  { workingDirectory, action, now, io, times }: UncheckedGate,
  failure: KnowledgeActionCheckFailure,
): Promise<void> {
  const unrecorded = await recordFailedOpenCheck(
    workingDirectory,
    action,
    "git_hook",
    now,
    failure,
  );
  if (unrecorded === null) times?.reached("recorded");
  else io.stderr(`${unrecordedCheckNotice(unrecorded)}\n`);
}

/** The staged paths, or a failure once `timeoutMs` passes, so the check records why it stopped. */
async function stagedPathsWithin(
  staged: Promise<readonly StagedChange[]>,
  timeoutMs: number,
): Promise<string[]> {
  const changes = await within(staged, timeoutMs);
  if (changes === null) throw new CommitPathsLateError();
  return changes.map(({ path }) => path);
}

/** What `reading` answers, or null once `timeoutMs` passes; with 0, only what it answered before. */
async function within<T>(reading: Promise<T>, timeoutMs: number): Promise<T | null> {
  const settled = new AbortController();
  try {
    return await Promise.race([
      reading,
      delay(timeoutMs, null, { signal: settled.signal }).catch(() => null),
    ]);
  } finally {
    settled.abort();
  }
}

/**
 * The commit HEAD is on before this commit is made, or null when that is not known: a miss without
 * a start is kept, while a wrong one could clear a miss nobody made up for. A hook with a claim
 * takes it before it lets the commit run undecided, so HEAD read while the claim was open is the
 * start however slow the host is; without a claim, only a read done by `until` counts.
 */
async function commitStart(
  workingDirectory: string,
  until: number,
  claim: CheckClaim | undefined,
): Promise<string | null> {
  try {
    const head = await repositorySnapshotGitHead(workingDirectory, until);
    const before = claim === undefined ? performance.now() <= until : await claim.open();
    return before ? (head ?? null) : null;
  } catch {
    return null;
  }
}

/**
 * Who owns a check's result; a gate without a claim always does. A claim that cannot settle is the
 * gate's, so its result is still recorded. A check that failed lets a person's action run: `allowed`.
 */
async function owner(
  claim: CheckClaim | undefined,
  decision: CheckDecision = { outcome: "allowed" },
): Promise<"gate" | "hook"> {
  if (claim === undefined) return "gate";
  return claim.settle(decision).catch(() => "gate" as const);
}

/**
 * What a check that failed does: refuses an AI session's action with the code, since no check will
 * finish for it. A person's runs: the check holds only an AI session, so its answer is known
 * without the rules that did not read. Any action in a checkout without a Lervo project, such as a
 * branch from before it, runs too: no rule is kept there to check against. Both are told why. Past
 * the hook's wait the action has run, and nothing is refused. The record keeps only the cause, so
 * the error's name is told here or nowhere.
 */
async function refusedUnchecked(
  { workingDirectory, action, io }: UncheckedGate,
  claim: CheckClaim | undefined,
  environment: NodeJS.ProcessEnv,
  failure: unknown,
): Promise<boolean> {
  const error = failedOpenReplayKind(failure);
  const inProject = (await enclosingRepositoryRoot(workingDirectory)) !== null;
  if (inProject && aiSession(environment)) {
    const reason = messageText("knowledgeGate.checkFailed.refused", { action, error });
    if (claim === undefined) io.stderr(`${reason}\n`);
    return (await owner(claim, { outcome: "held", reason })) === "gate";
  }
  // Said before the claim settles, because the hook shows what the gate wrote by then.
  const answer = inProject
    ? "knowledgeGate.checkFailed.person"
    : "knowledgeGate.checkFailed.noProject";
  io.stderr(`${messageText(answer, { action, error })}\n`);
  await owner(claim);
  return false;
}
