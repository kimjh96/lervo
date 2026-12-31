// Asks CI to try the removable parts of a change (ADR-1090), by the workflow and the turn that repeat
// tests (ADR-1142), since both take the same few runners.
import { packPatch, readChange } from "./repeat-tests-change.mjs";
import { MAXIMUM_TRIAL_MINUTES } from "./repeat-tests-contract.mjs";
import { askRun } from "./repeat-tests-request.mjs";
import {
  leftOutText,
  noPushedCommitText,
  trialAskedText,
  trialBaseNotPushedText,
  trialEndedText,
  trialFailedText,
  trialNotStartedText,
  trialTooLongText,
} from "./repeat-tests-text.mjs";

const KIND = "Try parts";

/** What a run of the trial came to: its report, and 2 when the trial itself ended without one. */
export function readTrial({ base, system, exitCode, report, tail }) {
  if (exitCode !== 0) return { exitCode: 2, text: trialFailedText(exitCode, tail) };
  return { exitCode: 0, text: `${report.trimEnd()}\n${trialEndedText({ base, system })}` };
}

/**
 * Asks for a trial of what the checkout of `git` changed since `since`, a commit, and answers the text
 * and exit code to end with. Everything the run cannot do is refused before it waits for a turn.
 */
export async function askTrial({ git, since, minutes, paths, id, withinMs, log, ...github }) {
  if (minutes > MAXIMUM_TRIAL_MINUTES)
    return { exitCode: 2, text: trialTooLongText(minutes, MAXIMUM_TRIAL_MINUTES) };
  const unpushed = git(["rev-list", "--max-count=1", since, "--not", "--remotes=origin"]);
  if (unpushed.toString("utf8").trim() !== "")
    return { exitCode: 2, text: trialBaseNotPushedText(since) };
  const change = readChange({ git, files: [] });
  if (change === null) return { exitCode: 2, text: noPushedCommitText };
  if (change.left.length > 0) log(leftOutText(change.left));
  const patch = packPatch(change.patch);
  return askRun({
    ...github,
    log,
    withinMs,
    id,
    kind: KIND,
    inputs: {
      base: change.base,
      patch,
      files: "[]",
      times: "0",
      build: "false",
      trial: JSON.stringify({ since, minutes, paths }),
    },
    asked: (waited) => trialAskedText(minutes, waited),
    notStarted: trialNotStartedText,
    read: readTrial,
  });
}
