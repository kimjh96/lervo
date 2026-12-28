// One Lervo handler group in a provider's settings for one hook event: a group whose only handler
// runs Lervo's terminal hook with a handler flag, such as `--knowledge` before a tool call or
// `--observe` after one. Every other group is the user's and stays.
import { applyEdits, modify, parse } from "jsonc-parser";

import { FORMAT } from "./terminal-integration-contract.js";
import { isObject } from "./terminal-integration-files.js";

export interface LervoHandlerGroup {
  readonly event: "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "PostToolBatch";
  /** Whether a handler's command runs this Lervo handler, through any launcher. */
  readonly isLervoCommand: (command: unknown) => boolean;
  readonly command: string;
  /** The tools whose calls run the handler; absent for an event that is of no one tool. */
  readonly matcher?: string;
  readonly timeoutSeconds: number;
}

function expectedGroup(group: LervoHandlerGroup) {
  return {
    ...(group.matcher === undefined ? {} : { matcher: group.matcher }),
    hooks: [{ type: "command", command: group.command, timeout: group.timeoutSeconds }],
  };
}

/**
 * The settings `output` with Lervo's one group for the handler. An earlier Lervo group is
 * replaced; a group that runs the handler beside a handler of the user's is a blocker, since Lervo
 * cannot replace it without touching the user's handler.
 */
export function mergeLervoHandlerGroup(
  output: string,
  group: LervoHandlerGroup,
): { content: string } | { blocker: "invalid_hook_shape" | "conflicting_lervo_hook" } {
  const root = parse(output, [], { allowTrailingComma: true, disallowComments: false }) as unknown;
  const hooks = isObject(root) && isObject(root.hooks) ? root.hooks : {};
  const groups = hooks[group.event] ?? [];
  if (!Array.isArray(groups) || !groups.every(isObject)) return { blocker: "invalid_hook_shape" };
  const lervo: number[] = [];
  for (const [index, existing] of groups.entries()) {
    if (!Array.isArray(existing.hooks) || !existing.hooks.every(isObject))
      return { blocker: "invalid_hook_shape" };
    const handlers = existing.hooks.filter((entry) => group.isLervoCommand(entry.command)).length;
    if (handlers === 0) continue;
    if (handlers !== existing.hooks.length) return { blocker: "conflicting_lervo_hook" };
    lervo.push(index);
  }
  const expected = expectedGroup(group);
  const only = lervo.length === 1 ? groups[lervo[0]!] : undefined;
  if (only !== undefined && JSON.stringify(only) === JSON.stringify(expected))
    return { content: output };
  let content = output;
  for (const index of lervo.toReversed())
    content = applyEdits(
      content,
      modify(content, ["hooks", group.event, index], undefined, { formattingOptions: FORMAT }),
    );
  content = applyEdits(
    content,
    modify(content, ["hooks", group.event, -1], expected, {
      formattingOptions: FORMAT,
      isArrayInsertion: true,
    }),
  );
  return { content };
}
