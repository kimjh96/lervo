// `lervo knowledge gate`: the check Lervo's Git hooks run before a commit or push (ADR-0687,
// delivery, "Lervo Git hooks"). It exits 0 to let the action run and `GATE_HELD_EXIT` to hold it,
// with the pending change on stderr. Any failure lets the action run: the check is recorded as
// `failed_open` where it can be, and otherwise a marker is left for the next Lervo call. A commit
// it lets run also prints the documents the commit makes suspect (ADR-0716), never holding it.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import type { KnowledgeGateAction } from "./knowledge-action-gate.js";
import { freshnessNoticeAtCommit } from "./knowledge-freshness-gate.js";
import { failedOpenReplayNotice } from "./knowledge-failed-open-marker.js";
import { checkKnowledgeAction, recordFailedOpenCheck } from "./knowledge-gate-check.js";
import { GATE_SECONDS } from "./knowledge-git-hooks.js";
import { heldOwnerRuleDeletion } from "./knowledge-rule-deletion-gate.js";
import type { CliIo } from "./types.js";

/** The exit status that holds the action; every other status lets it run. */
export const GATE_HELD_EXIT = 3;

export const knowledgeGateUsage =
  "  lervo knowledge gate --action <commit|push> [--root <path>]  (run by Lervo's Git hooks)";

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
      options: { action: { type: "string" }, root: { type: "string" } },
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
  const workingDirectory = resolve(io.cwd, parsed.values.root ?? ".");
  try {
    if (action === "commit") {
      const deletion = await heldOwnerRuleDeletion(workingDirectory, environment);
      if (deletion !== null) {
        io.stderr(`${deletion}\n`);
        return GATE_HELD_EXIT;
      }
    }
    const checked = await checkKnowledgeAction({
      workingDirectory,
      action,
      enforcementPoint: "git_hook",
      environment,
      now,
    });
    if (checked.replayFailure !== null)
      io.stderr(`${failedOpenReplayNotice(checked.replayFailure.error)}\n`);
    if (checked.outcome === "held") {
      io.stderr(`${checked.reason}\n`);
      return GATE_HELD_EXIT;
    }
  } catch {
    await recordFailedOpenCheck(workingDirectory, action, "git_hook", now);
  }
  // ADR-0716: every commit the gate lets run is checked for the documents it makes suspect.
  if (action === "commit") {
    const notice = await freshnessNoticeAtCommit({ workingDirectory, now, until });
    if (notice !== null) io.stderr(`${notice}\n`);
  }
  return 0;
}
