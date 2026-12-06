// ADR-0728: the second Lervo `PreToolUse` group in a repository's provider settings. Its only
// handler runs Lervo's terminal hook with `--every-reply` for the tools the knowledge handler does
// not send, and prints only the owner rules placed in `every_reply`, so the answers to those tools
// end with them too. Every other group is the user's and stays.
import { parse, type ParseError } from "jsonc-parser";

import { mergeLervoHandlerGroup } from "./terminal-handler-group.js";
import type { TerminalIntegrationProvider } from "./terminal-integration-contract.js";
import { isObject } from "./terminal-integration-files.js";

/**
 * The tools each provider's every-reply group answers, as its matcher takes them. A tool in
 * neither this list nor the knowledge handler's gets no ending. Codex runs no tool beyond its
 * knowledge handler's, so it has no such group.
 */
export const EVERY_REPLY_HOOK_TOOLS: Readonly<
  Partial<Record<TerminalIntegrationProvider, string>>
> = {
  claude: "Agent|Task|WebFetch|WebSearch|Skill|ToolSearch|TodoWrite|mcp__.*",
};
/**
 * The handler reads the built set and checks it against the store's later events, rebuilding it
 * when stale, within its own 1.5-second bound, so this bound is never reached.
 */
export const EVERY_REPLY_HOOK_TIMEOUT_SECONDS = 10;

/** Whether `command` runs Lervo's terminal hook as the every-reply handler, through any launcher. */
export function isEveryReplyCommand(command: unknown): boolean {
  return (
    typeof command === "string" &&
    /--provider\s+[a-z]+\s+--contract\s+\d+\s+--every-reply(?:\s|$)/u.test(command)
  );
}

/**
 * The settings `output` with Lervo's one every-reply group for `command`. An earlier Lervo group
 * is replaced; a group that runs the handler beside a handler of the user's is a blocker.
 */
export function mergeEveryReplyHandler(
  output: string,
  provider: TerminalIntegrationProvider,
  command: string,
): { content: string } | { blocker: "invalid_hook_shape" | "conflicting_lervo_hook" } {
  const matcher = EVERY_REPLY_HOOK_TOOLS[provider];
  if (matcher === undefined) return { content: output };
  return mergeLervoHandlerGroup(output, {
    event: "PreToolUse",
    isLervoCommand: isEveryReplyCommand,
    command,
    matcher,
    timeoutSeconds: EVERY_REPLY_HOOK_TIMEOUT_SECONDS,
  });
}

/**
 * Whether some settings file runs Lervo's every-reply handler before a tool call, whatever its
 * matcher, so a hosted session adds none of its own and no tool answer ends with the rules twice.
 * As for the other terminal events, a handler counts when it runs `lervo terminal hook`, or the
 * repository's launcher while `launcher` says it is present. A file that does not parse counts as
 * absent, as the provider ignores it.
 */
export function everyReplyHandlerCovered(settings: readonly string[], launcher: boolean): boolean {
  const runs = (command: unknown) =>
    isEveryReplyCommand(command) &&
    (launcher || /\blervo\s+terminal\s+hook\b/u.test(command as string));
  return settings.some((text) => {
    const errors: ParseError[] = [];
    const root: unknown = parse(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 || !isObject(root) || !isObject(root.hooks)) return false;
    const groups = root.hooks.PreToolUse;
    return (
      Array.isArray(groups) &&
      groups.some(
        (group) =>
          isObject(group) &&
          Array.isArray(group.hooks) &&
          group.hooks.some((entry) => isObject(entry) && runs(entry.command)),
      )
    );
  });
}
