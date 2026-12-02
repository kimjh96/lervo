// The retired observation handler (ADR-0699). Settings written by CLI 0.80.0 run Lervo's terminal
// hook with `--observe` around shell calls, to record a session's own GitHub calls. Lervo no longer
// records them, so each settings write removes those groups. A session that still runs the handler
// gets an empty answer.
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";

import { FORMAT } from "./terminal-integration-contract.js";
import { isObject } from "./terminal-integration-files.js";

const OBSERVATION_HOOK_EVENTS = ["PreToolUse", "PostToolUse", "PostToolUseFailure"] as const;

/** Whether `command` runs Lervo's terminal hook as the retired observation handler. */
function isObservationCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--observe(?:\s|$)/u.test(command)
  );
}

/** `groups` without Lervo's observation handlers, and without a group they leave empty. */
function withoutObservation(groups: readonly unknown[]): unknown[] {
  return groups.flatMap((group) => {
    if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
    const kept = group.hooks.filter(
      (entry) => !(isObject(entry) && isObservationCommand(entry.command)),
    );
    if (kept.length === group.hooks.length) return [group];
    return kept.length === 0 ? [] : [{ ...group, hooks: kept }];
  });
}

/** Removes the groups at `indexes`, keeping the comments around the others, or null if it cannot. */
function withoutGroups(content: string, event: string, indexes: readonly number[]): string | null {
  let next = content;
  for (const index of indexes.toReversed())
    next = applyEdits(
      next,
      modify(next, ["hooks", event, index], undefined, { formattingOptions: FORMAT }),
    );
  // The edit library breaks the text when the last element of a list without spaces goes.
  const errors: ParseError[] = [];
  parse(next, errors, { allowTrailingComma: true });
  return errors.length === 0 ? next : null;
}

/**
 * The settings `output` without Lervo's observation groups. A handler of the user's in the same
 * group stays, as does every other group; an event left with no group goes too. Text that does not
 * read is left as it is.
 */
export function removeObservationHandler(output: string): string {
  let content = output;
  for (const event of OBSERVATION_HOOK_EVENTS) {
    const errors: ParseError[] = [];
    const root = parse(content, errors, { allowTrailingComma: true }) as unknown;
    const groups = isObject(root) && isObject(root.hooks) ? root.hooks[event] : undefined;
    if (errors.length > 0 || !Array.isArray(groups)) continue;
    const kept = withoutObservation(groups);
    const gone = groups.flatMap((group, index) => (kept.includes(group) ? [] : [index]));
    if (gone.length === 0) continue;
    // Whole groups go one by one; a group shared with the user, or a list the edit broke, is
    // written again without Lervo's handlers.
    const whole = gone.length === groups.length - kept.length && kept.length > 0;
    const edited = whole ? withoutGroups(content, event, gone) : null;
    const value = kept.length === 0 ? undefined : kept;
    content =
      edited ??
      applyEdits(content, modify(content, ["hooks", event], value, { formattingOptions: FORMAT }));
  }
  return content;
}
