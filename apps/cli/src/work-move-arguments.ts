// What a move of `lervo work` needs of its own line (ADR-0700), checked before a record, the team,
// or the caller is read, so a wrong line gets its usage anywhere (ADR-1032).
import { messageText } from "@lervo/message-catalog";

import { INSTALLED_ACTION } from "./work-installed-item.js";
import {
  ITEM_ID,
  lineOf,
  verdictOf,
  WorkUsageError,
  type ReadAction,
  type WorkAction,
  type WorkValues,
} from "./work-command-arguments.js";
import { checkCommitNamed, checkReceiverNamed } from "./work-named-inputs.js";
import { isNamedOrigin } from "./work-named-origin.js";
import { ORIGIN_FORM_TEXT } from "./work-named-origin-text.js";
import { namedRules } from "./work-rule-point-results.js";
import { checkRunProgram, TESTED_ACTION } from "./work-run-subject.js";
import { checkWaitArguments } from "./work-wait.js";

/** The work a move must name itself, because this turn's work is never meant by default. */
export function namedItem(item: string | undefined): string {
  if (item === undefined) throw new WorkUsageError(messageText("workUsage.itemMissing"));
  return item;
}

function checkAssign(item: string | undefined, values: WorkValues): void {
  checkReceiverNamed(values);
  if (item !== undefined) {
    const extra = (["title", "done-when", "from", "parent", "after", "reviews"] as const).find(
      (name) => values[name] !== undefined,
    );
    if (extra !== undefined)
      throw new WorkUsageError(messageText("workUsage.handOverOption", { option: extra }));
    return;
  }
  lineOf(values.title, "--title");
  lineOf(values["done-when"], "--done-when");
  const named = [values.parent, ...(values.after ?? []), values.reviews];
  if (!named.every((value) => value === undefined || ITEM_ID.test(value)))
    throw new WorkUsageError(messageText("workUsage.linkIds"));
  if (values.from !== undefined && !isNamedOrigin(values.from))
    throw new WorkUsageError(ORIGIN_FORM_TEXT);
}

/** Refuses a move whose line is wrong whatever the records say. */
export function checkMoveArguments(
  action: WorkAction | ReadAction,
  item: string | undefined,
  values: WorkValues,
  program: readonly string[],
  now: Date,
): void {
  if (action === "wait") return checkWaitArguments(values, program, now);
  if (action === "installed") return checkRunProgram(INSTALLED_ACTION, program);
  if (action === "tested") return checkRunProgram(TESTED_ACTION, program);
  if (program.length > 0)
    throw new WorkUsageError(messageText("workUsage.programNotTaken", { action }));
  if (action === "approved" && values.commit === undefined)
    throw new WorkUsageError(messageText("workUsage.approvedWithoutCommit"));
  if (action === "assign") checkAssign(item, values);
  if (action === "return" || action === "drop") namedItem(item);
  if (action === "done") namedRules(values, verdictOf(values));
  if (action === "done" || action === "return") checkCommitNamed(values);
}
