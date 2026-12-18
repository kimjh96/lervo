// What an agent reads of a wait it handed Lervo (ADR-0730): the answer to `lervo work wait`, the
// line `lervo work list` shows while it holds, and why the call that ends it came.
import type { WorkWait } from "@lervo/repository-knowledge";

import { answerJson } from "./work-command-text.js";
import type { HandedWait } from "./work-wait.js";

/** A program as one readable line, quoted only where a word needs it. */
export function programLine(program: readonly string[]): string {
  return program
    .map((word) => (/^[\w./:=@%+-]+$/u.test(word) ? word : JSON.stringify(word)))
    .join(" ");
}

export function waitAnswer(
  handed: HandedWait,
  program: readonly string[],
  json: boolean,
  warnings: readonly string[],
): string {
  const { itemId, on, since, until, output, commit } = handed;
  if (json)
    return answerJson(
      { action: "wait", wait: { itemId, on, since, until, output, commit } },
      warnings,
    );
  const what =
    on === "run"
      ? `Lervo runs \`${programLine(program)}\` apart from your session for ${itemId}, until ${until} at the latest. Its output goes to ${output}.`
      : on === "landed"
        ? `Lervo waits for ${itemId} until the default branch holds ${commit}, as of the last fetch, until ${until} at the latest.`
        : `Lervo waits until ${until} for ${itemId}.`;
  return `${what}\nYour next turn starts when it ends. End this turn now; nothing of yours needs to keep running.\n`;
}

/** The answer to `lervo work wait --for`: the record now waits for another (ADR-0737). */
export function recordWaitAnswer(
  itemId: string,
  forItemId: string,
  json: boolean,
  warnings: readonly string[],
): string {
  if (json)
    return answerJson({ action: "wait", wait: { itemId, on: "record", forItemId } }, warnings);
  return `${itemId} waits for ${forItemId}. Your next turn on it starts when ${forItemId} ends. End this turn now.\n`;
}

/** The line `lervo work list` shows for a record whose handed wait holds. */
export function handedWaitHint(
  wait: Pick<WorkWait, "until" | "commit"> & { readonly on: string | null },
): string {
  if (wait.on === "run")
    return `waits for the program you handed Lervo, until ${wait.until} at the latest`;
  if (wait.on === "landed")
    return `waits for the default branch to hold ${wait.commit}, until ${wait.until} at the latest`;
  return `waits until ${wait.until}, as you handed Lervo`;
}

/** Why the call that ended a handed wait came; `output` is where a run wait's program wrote. */
export function handedWaitWhy(wait: WorkWait, output: string | null): string | null {
  const read = output === null ? "" : ` Its output is in ${output}.`;
  const how =
    wait.exit === null
      ? ""
      : wait.exit.signal !== null
        ? ` (signal ${wait.exit.signal})`
        : ` (exit code ${wait.exit.exitCode})`;
  if (wait.ended === "met" && wait.on === "time")
    return "The time you handed Lervo has come. Go on with your work.";
  if (wait.ended === "met" && wait.on === "landed")
    return `The default branch holds ${wait.commit} now. Go on with your work.`;
  if (wait.ended === "timeout" && wait.on === "landed")
    return `The default branch did not hold ${wait.commit} within the time Lervo waits, as of the last fetch. Check where it is, then go on, ask, or hand it over.`;
  if (wait.ended === "lost" && wait.on === "landed")
    return `Lervo could not see whether the default branch holds ${wait.commit}: Git gave no answer, as when it cannot read that commit or neither main ref is there. Fetch, or check its name, then go on, ask, or hand it over.`;
  if (wait.ended === "met")
    return `The program you handed Lervo has ended${how}.${read} Read what it says, and go on.`;
  if (wait.ended === "timeout")
    return `The program you handed Lervo did not end within the time you gave, so Lervo ended it${how}.${read} Go on, ask, or hand it over.`;
  if (wait.ended === "lost")
    return `Lervo could not see how the program you handed it ended: its runner is gone.${read} Check what it did before you go on.`;
  return null;
}
