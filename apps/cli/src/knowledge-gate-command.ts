// `lervo knowledge gate`: the check Lervo's Git hooks run before a commit or push (ADR-0687,
// delivery, "Lervo Git hooks"). It exits 0 to let the action run and `GATE_HELD_EXIT` to hold it,
// with the pending change on stderr. Any failure lets the action run: the check is recorded as
// `failed_open` where it can be, and otherwise a marker is left for the next Lervo call. A commit
// it lets run also prints the documents the commit makes suspect (ADR-0716), never holding it.
// With `--claim`, the hook that stopped waiting may own the result instead: the gate then finishes
// and records what it decided as a late outcome, and holds nothing (ADR-0855).
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { KnowledgeGateAction } from "./knowledge-action-gate.js";
import { freshnessNoticeAtCommit } from "./knowledge-freshness-gate.js";
import { failedOpenReplayNotice } from "./knowledge-failed-open-marker.js";
import { checkKnowledgeAction, recordFailedOpenCheck } from "./knowledge-gate-check.js";
import { GATE_SECONDS } from "./knowledge-git-hooks.js";
import { checkClaimAt, removeStaleCheckClaims, type CheckClaim } from "./knowledge-late-check.js";
import { heldOwnerRuleDeletion } from "./knowledge-rule-deletion-gate.js";
import type { CliIo } from "./types.js";

/** The exit status that holds the action; every other status lets it run. */
export const GATE_HELD_EXIT = 3;

export const knowledgeGateUsage =
  "  lervo knowledge gate --action <commit|push> [--claim <path>] [--root <path>]  (run by Lervo's Git hooks)";

const ACTIONS = new Set<KnowledgeGateAction>(["commit", "push"]);

/**
 * When, on the gate process's own `performance.now()` clock, its freshness check stops: the hook's
 * two-second watchdog less half a second to record a miss and exit. Process start stands in for
 * the hook's start, so a slow start leaves the check less time, never the watchdog.
 */
export const GATE_WORK_UNTIL_MS = GATE_SECONDS * 1_000 - 500;

/**
 * `until` bounds the freshness check on the `performance.now()` clock; the CLI passes
 * `GATE_WORK_UNTIL_MS`. Without it the check keeps only its own bound from when it starts.
 */
export async function runKnowledgeGate(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
  until?: number,
): Promise<number> {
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
    io.stderr(`${(error as Error).message}\n${knowledgeGateUsage}\n`);
    return 1;
  }
  const action = parsed.values.action as KnowledgeGateAction | undefined;
  if (action === undefined || !ACTIONS.has(action)) {
    io.stderr(`--action is commit or push.\n${knowledgeGateUsage}\n`);
    return 1;
  }
  const claimPath =
    parsed.values.claim === undefined ? undefined : resolve(io.cwd, parsed.values.claim);
  const claim = claimPath === undefined ? undefined : checkClaimAt(claimPath);
  if (claim === null) {
    io.stderr(`--claim names a file whose name is a check ID.\n${knowledgeGateUsage}\n`);
    return 1;
  }
  const workingDirectory = resolve(io.cwd, parsed.values.root ?? ".");
  if (claimPath !== undefined)
    await removeStaleCheckClaims(dirname(claimPath), now).catch((error: unknown) =>
      io.stderr(
        `Lervo could not remove old check claims (knowledge_check_claims_unremoved, ${(error as Error).name}); the next gate tries again.\n`,
      ),
    );
  try {
    if (action === "commit") {
      const deletion = await heldOwnerRuleDeletion(workingDirectory, environment);
      if (deletion !== null) return await holdOrRecordLate(deletion, claim);
    }
    const checked = await checkKnowledgeAction({
      workingDirectory,
      action,
      enforcementPoint: "git_hook",
      environment,
      now,
      ...(claim === undefined ? {} : { claim }),
    });
    if (checked.replayFailure !== null)
      io.stderr(`${failedOpenReplayNotice(checked.replayFailure.error)}\n`);
    if (checked.outcome === "late") return 0;
    if (checked.outcome === "held") {
      io.stderr(`${checked.reason}\n`);
      return GATE_HELD_EXIT;
    }
  } catch {
    // A check the hook gave up on is recorded by the hook's deadline line already.
    if ((await owner(claim)) === "gate")
      await recordFailedOpenCheck(workingDirectory, action, "git_hook", now, {
        cause: "check_failed",
        ...(claim === undefined ? {} : { checkId: claim.id }),
      });
  }
  // ADR-0716: every commit the gate lets run is checked for the documents it makes suspect.
  if (action === "commit") {
    const notice = await freshnessNoticeAtCommit({ workingDirectory, now, until });
    if (notice !== null) io.stderr(`${notice}\n`);
  }
  return 0;

  /** Holds a commit that deletes an owner rule, or, past the hook's wait, records that it ran. */
  async function holdOrRecordLate(
    deletion: string,
    held: CheckClaim | undefined,
  ): Promise<number> {
    if (held === undefined || (await owner(held)) === "gate") {
      io.stderr(`${deletion}\n`);
      return GATE_HELD_EXIT;
    }
    await recordFailedOpenCheck(workingDirectory, "commit", "git_hook", now, {
      cause: "deadline",
      checkId: held.id,
      lateOutcome: "held",
    });
    return 0;
  }
}

/** Who owns a check's result; a gate without a claim always does. A claim that cannot settle is
 * the gate's, so its failure is still recorded. */
async function owner(claim: CheckClaim | undefined): Promise<"gate" | "hook"> {
  if (claim === undefined) return "gate";
  return claim.settle().catch(() => "gate" as const);
}
