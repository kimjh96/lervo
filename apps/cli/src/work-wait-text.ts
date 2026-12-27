// What an agent reads of a wait it handed Lervo (ADR-0730): the answer to `lervo work wait`, the
// line `lervo work list` shows while it holds, and why the call that ends it came.
import { messageText, type MessageId, type MessageValues } from "@lervo/message-catalog";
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
      ? messageText("workWait.answer.run", {
          program: programLine(program),
          itemId,
          until,
          output: String(output),
        })
      : on === "landed"
        ? messageText("workWait.answer.landed", { itemId, commit: String(commit), until })
        : messageText("workWait.answer.time", { until, itemId });
  return `${what}\n${messageText("workWait.endTurn")}\n`;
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
  return `${messageText("workWait.answer.record", { itemId, forItemId })}\n`;
}

/** The line `lervo work list` shows for a record whose handed wait holds. */
export function handedWaitHint(
  wait: Pick<WorkWait, "until" | "commit"> & { readonly on: string | null },
): string {
  const { until, commit } = wait;
  if (wait.on === "run") return messageText("workWait.hint.run", { until });
  if (wait.on === "landed")
    return messageText("workWait.hint.landed", { commit: String(commit), until });
  return messageText("workWait.hint.time", { until });
}

type EndMessages = Readonly<Partial<Record<NonNullable<WorkWait["ended"]>, MessageId>>>;

/** The message of each end a handed wait can have; any other end has no words of its own. */
const LANDED_ENDS: EndMessages = {
  met: "workWait.ended.landed",
  timeout: "workWait.ended.landedTimeout",
  lost: "workWait.ended.landedLost",
};
const RUN_ENDS: EndMessages = {
  met: "workWait.ended.run",
  timeout: "workWait.ended.runTimeout",
  lost: "workWait.ended.runLost",
};
const TIME_ENDS: EndMessages = { ...RUN_ENDS, met: "workWait.ended.time" };

function exitValues(exit: WorkWait["exit"]): MessageValues {
  if (exit === null) return { exit: "unknown" };
  if (exit.signal !== null) return { exit: "signal", signal: exit.signal };
  return { exit: "code", exitCode: String(exit.exitCode) };
}

/** Why the call that ended a handed wait came; `output` is where a run wait's program wrote. */
export function handedWaitWhy(wait: WorkWait, output: string | null): string | null {
  if (wait.ended === null) return null;
  const ends = wait.on === "landed" ? LANDED_ENDS : wait.on === "time" ? TIME_ENDS : RUN_ENDS;
  const message = ends[wait.ended];
  if (message === undefined) return null;
  return messageText(message, {
    commit: String(wait.commit),
    ...exitValues(wait.exit),
    ...(output === null ? { output: "none" } : { output: "kept", path: output }),
  });
}
